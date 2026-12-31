/**
 * Signing in to Kalantra Studio, the backend (backend-ts, docs/tantra/BACKEND_PLAN.md step 4).
 *
 * - `signIn` uses the backend's `POST /api/v1/auth/login`; the session token is kept in the
 *   given store so the panel stays signed in across restarts: the web app's localStorage, or on
 *   the desktop the editor, which keeps it in the OS credential store and signs in for the whole
 *   app (desktop-bridge.ts, `installDesktopStudio`).
 * - `headers()` gives `authorization: Bearer <token>` and refreshes the token
 *   (`POST /api/v1/auth/refresh`) shortly before it runs out. Send it only to the backend:
 *   `ownsUrl` says whether a service URL is on the backend.
 * - `linkProject` uses the backend project saved in the editor's project file (the engine's
 *   `kalantra.studio.link`), when this account may still open it; otherwise it finds the one
 *   whose `project_meta.kalantra_project` holds the editor's project id, or creates it, and the
 *   panel saves it in the project file (`kalantra.studio.setLink`). So the same project file
 *   on two computers is one backend project.
 */

export interface BackendUser {
  id: string;
  name: string;
  email: string;
}

export type BackendState =
  { status: "signed-out"; error?: string } | { status: "busy" } | { status: "signed-in"; user: BackendUser };

/** Where the session is kept between visits. */
export interface TokenStore {
  get(): string | null;
  set(value: string): void;
  remove(): void;
}

export interface BackendSessionOptions {
  baseUrl: string;
  fetch?: typeof fetch;
  store?: TokenStore;
  /** Recorded with the session on the backend. Default "kalantra-panel". */
  device?: string;
  now?: () => number;
  /** Refresh the token when less than this is left. Default 10 minutes. */
  refreshBeforeMs?: number;
}

interface Stored {
  token: string;
  sessionId: string;
  expiresAt: string;
  user: BackendUser;
}

interface TokenAnswer {
  access_token: string;
  session_id: string;
  expires_at: string;
}

/** The editor's project id kept on the linked backend project. */
export const LINK_KEY = "kalantra_project";

/** Tells the backend which project a model or voice call is for (its budget and consent checks). */
export const PROJECT_HEADER = "x-kalantra-project-id";

/** Headers that mark a request as Tantra's, for the backend's own permission check (T-12). */
export function tantraHeaders(context: {
  mode: string;
  actionClass?: string;
  approved?: boolean;
}): Record<string, string> {
  return {
    "x-tantra-mode": context.mode,
    ...(context.actionClass ? { "x-tantra-action": context.actionClass } : {}),
    ...(context.approved ? { "x-tantra-approved": "1" } : {}),
  };
}

/** What the backend runs, from its /health. */
export interface BackendServices {
  /** The AI model (/v1/tantra/model). */
  model: boolean;
  /** Real media jobs (the media engine). */
  media: boolean;
  /** Speech-to-text and voice replies (/v1/voice/*). */
  voice: boolean;
}

/** A project's AI rules on the backend (owner only). */
export interface Governance {
  /** Whether the signed-in user owns the project: only the owner changes its AI rules. */
  owner: boolean;
  localOnly: boolean;
  cloudConsent: boolean;
  budgetUsd: number;
  spentUsd: number;
}

const memoryStore = (): TokenStore => {
  let value: string | null = null;
  return {
    get: () => value,
    set: (v) => void (value = v),
    remove: () => void (value = null),
  };
};

export class BackendSession {
  readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly store: TokenStore;
  private readonly device: string;
  private readonly now: () => number;
  private readonly refreshBeforeMs: number;
  private stored: Stored | undefined;
  private current: BackendState = { status: "signed-out" };
  private readonly listeners = new Set<(state: BackendState) => void>();
  private refreshing: Promise<void> | undefined;

  constructor(options: BackendSessionOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, "");
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.store = options.store ?? memoryStore();
    this.device = options.device ?? "kalantra-panel";
    this.now = options.now ?? Date.now;
    this.refreshBeforeMs = options.refreshBeforeMs ?? 10 * 60_000;
  }

  get state(): BackendState {
    return this.current;
  }

  subscribe(listener: (state: BackendState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Whether `url` is on the backend, so the session token may be sent to it. */
  ownsUrl(url: string): boolean {
    try {
      return new URL(url).origin === new URL(this.baseUrl).origin;
    } catch {
      return false;
    }
  }

  /**
   * The store's session was changed elsewhere (the desktop app signed in or out): follow it,
   * signed out when the store is empty.
   */
  async reload(): Promise<void> {
    if (!this.store.get()) {
      this.stored = undefined;
      this.set({ status: "signed-out" });
      return;
    }
    await this.restore();
  }

  /** Picks up a session kept from an earlier visit, if the backend still accepts it. */
  async restore(): Promise<void> {
    const raw = this.store.get();
    if (!raw) return;
    let saved: Stored;
    try {
      saved = JSON.parse(raw) as Stored;
    } catch {
      this.store.remove();
      return;
    }
    this.stored = saved;
    this.set({ status: "busy" });
    try {
      await this.refreshIfDue();
      if (!this.stored) return;
      const response = await this.request("/api/v1/auth/me", {}, true);
      if (!response.ok) throw new Error(await errorText(response));
      const me = (await response.json()) as BackendUser;
      this.keep({ ...this.stored, user: pickUser(me) });
      this.set({ status: "signed-in", user: this.stored.user });
    } catch (error) {
      this.forget(`Signed out: ${message(error)}`);
    }
  }

  async signIn(email: string, password: string): Promise<void> {
    this.set({ status: "busy" });
    try {
      const response = await this.request("/api/v1/auth/login", {
        method: "POST",
        body: JSON.stringify({ email, password, device: this.device }),
      });
      if (!response.ok) throw new Error(await errorText(response));
      const answer = (await response.json()) as TokenAnswer & { user: BackendUser };
      this.keep({
        token: answer.access_token,
        sessionId: answer.session_id,
        expiresAt: answer.expires_at,
        user: pickUser(answer.user),
      });
      this.set({ status: "signed-in", user: pickUser(answer.user) });
    } catch (error) {
      this.forget(message(error));
    }
  }

  async register(name: string, email: string, password: string): Promise<void> {
    this.set({ status: "busy" });
    try {
      const response = await this.request("/api/v1/auth/register", {
        method: "POST",
        body: JSON.stringify({ name, email, password, device: this.device }),
      });
      if (!response.ok) throw new Error(await errorText(response));
      const answer = (await response.json()) as TokenAnswer & { user: BackendUser };
      this.keep({
        token: answer.access_token,
        sessionId: answer.session_id,
        expiresAt: answer.expires_at,
        user: pickUser(answer.user),
      });
      this.set({ status: "signed-in", user: pickUser(answer.user) });
    } catch (error) {
      this.forget(message(error));
    }
  }

  /** Ends the session on the backend (best effort) and here. */
  async signOut(): Promise<void> {
    const saved = this.stored;
    if (saved) {
      await this.request(
        `/api/v1/auth/sessions/${encodeURIComponent(saved.sessionId)}/revoke`,
        { method: "POST" },
        true,
      ).catch(() => undefined);
    }
    this.forget();
  }

  /** The session header for backend requests, refreshed first when due; empty when signed out. */
  async headers(): Promise<Record<string, string>> {
    await this.refreshIfDue().catch(() => undefined);
    return this.currentHeaders();
  }

  /** The session header as it is now, without refreshing. */
  currentHeaders(): Record<string, string> {
    return this.stored ? { authorization: `Bearer ${this.stored.token}` } : {};
  }

  /** The backend project linked to this editor project, created on first use. Resolves with its id. */
  async linkProject(editorProjectId: string, name: string, saved?: string): Promise<string> {
    // The link saved in the project file (F2), when this account may still open it.
    if (saved) {
      const kept = await this.request(`/api/v1/projects/${encodeURIComponent(saved)}`, {}, true);
      if (kept.ok) return saved;
    }
    const list = await this.request("/api/v1/projects", {}, true);
    if (!list.ok) throw new Error(await errorText(list));
    const projects = (await list.json()) as Array<{ id: string; project_meta?: Record<string, unknown> }>;
    const linked = projects.find((p) => p.project_meta?.[LINK_KEY] === editorProjectId);
    if (linked) return linked.id;
    const created = await this.request(
      "/api/v1/projects",
      {
        method: "POST",
        body: JSON.stringify({
          name: name.slice(0, 120) || "Untitled",
          project_meta: { [LINK_KEY]: editorProjectId },
        }),
      },
      true,
    );
    if (!created.ok) throw new Error(await errorText(created));
    return ((await created.json()) as { id: string }).id;
  }

  /** Whether the backend serves Tantra's history storage for this project (plan step 3). */
  async hasStorage(projectId: string): Promise<boolean> {
    const response = await this.request(
      `/v1/projects/${encodeURIComponent(projectId)}/tantra/values/conversation`,
      {},
      true,
    ).catch(() => undefined);
    return response?.ok === true;
  }

  /** What the backend runs. All false when it cannot be reached. */
  async services(): Promise<BackendServices> {
    const health = (await this.request("/health")
      .then((r) => (r.ok ? r.json() : undefined))
      .catch(() => undefined)) as
      { media?: boolean; model?: boolean; voice?: { stt?: boolean; tts?: boolean } } | undefined;
    return {
      model: health?.model === true,
      media: health?.media === true,
      voice: health?.voice?.stt === true || health?.voice?.tts === true,
    };
  }

  /** Headers for a backend call about one project: the session and the project id. */
  async projectHeaders(projectId: string): Promise<Record<string, string>> {
    return { ...(await this.headers()), [PROJECT_HEADER]: projectId };
  }

  /** The same, as they are now (for clients that read their headers once). */
  currentProjectHeaders(projectId: string): Record<string, string> {
    return { ...this.currentHeaders(), [PROJECT_HEADER]: projectId };
  }

  /** The project's AI rules, or undefined when the user has no access to the project. Collaborators read them too. */
  async governance(projectId: string): Promise<Governance | undefined> {
    const response = await this.request(
      `/api/v1/projects/${encodeURIComponent(projectId)}/governance`,
      {},
      true,
    );
    if (response.status === 404) return undefined;
    if (!response.ok) throw new Error(await errorText(response));
    return toGovernance(await response.json());
  }

  /** Records the owner's consent to cloud AI for the project (the backend refuses cloud calls without it). */
  async allowCloudAi(projectId: string): Promise<Governance> {
    const response = await this.request(
      `/api/v1/projects/${encodeURIComponent(projectId)}/governance`,
      { method: "PATCH", body: JSON.stringify({ cloud_consent_granted: true }) },
      true,
    );
    if (!response.ok) throw new Error(await errorText(response));
    return toGovernance(await response.json());
  }

  /**
   * A Tantra studio tool's request (StudioPort): `{project}` is the linked backend project.
   * Rejects with Kalantra Studio's reason when it refuses.
   */
  async studioCall(
    call: { method: string; path: string; body?: unknown },
    projectId: string,
    context?: { mode: string; actionClass: string; approved: boolean },
  ): Promise<unknown> {
    await this.headers();
    const response = await this.request(
      call.path.split("{project}").join(encodeURIComponent(projectId)),
      {
        method: call.method,
        ...(call.body !== undefined ? { body: JSON.stringify(call.body) } : {}),
        // Tantra's own request: the backend checks it against the owner's cap (T-12).
        ...(context ? { headers: tantraHeaders(context) } : {}),
      },
      true,
    );
    if (!response.ok) {
      const error = new Error(await errorText(response));
      // A refusal the user's role or the owner's cap decides: not something a new plan fixes.
      throw response.status === 403 ? Object.assign(error, { code: "PERMISSION_DENIED" }) : error;
    }
    if (response.status === 204) return {};
    return response.json().catch(() => ({}));
  }

  private async refreshIfDue(): Promise<void> {
    const saved = this.stored;
    if (!saved) return;
    const left = Date.parse(saved.expiresAt) - this.now();
    if (!(left < this.refreshBeforeMs)) return;
    if (left <= 0) {
      this.forget("Your session ran out. Sign in again.");
      return;
    }
    this.refreshing ??= (async () => {
      try {
        const response = await this.request("/api/v1/auth/refresh", { method: "POST" }, true);
        if (!response.ok) throw new Error(await errorText(response));
        const answer = (await response.json()) as TokenAnswer;
        if (this.stored === saved) {
          this.keep({
            ...saved,
            token: answer.access_token,
            sessionId: answer.session_id,
            expiresAt: answer.expires_at,
          });
        }
      } catch (error) {
        if (this.stored === saved) this.forget(`Signed out: ${message(error)}`);
        throw error;
      } finally {
        this.refreshing = undefined;
      }
    })();
    await this.refreshing;
  }

  private request(path: string, init: RequestInit = {}, signed = false): Promise<Response> {
    return this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...(init.headers as Record<string, string> | undefined),
        ...(signed ? this.currentHeaders() : {}),
      },
      signal: AbortSignal.timeout(10_000),
    });
  }

  private keep(saved: Stored): void {
    this.stored = saved;
    this.store.set(JSON.stringify(saved));
  }

  private forget(error?: string): void {
    this.stored = undefined;
    this.store.remove();
    this.set(error ? { status: "signed-out", error } : { status: "signed-out" });
  }

  private set(state: BackendState): void {
    this.current = state;
    for (const listener of this.listeners) listener(state);
  }
}

function toGovernance(g: Record<string, unknown>): Governance {
  return {
    // Backends before collaborators could read the rules answered only owners and sent no role.
    owner: g.role === undefined || g.role === "owner",
    localOnly: g.local_only_ai === true || g.local_only_project === true,
    cloudConsent: g.cloud_consent_granted === true,
    budgetUsd: Number(g.monthly_budget_usd ?? 0),
    spentUsd: Number(g.monthly_spent_usd ?? 0),
  };
}

const pickUser = (u: BackendUser): BackendUser => ({
  id: String(u.id),
  name: String(u.name),
  email: String(u.email),
});

const message = (error: unknown): string =>
  error instanceof Error && error.name === "TimeoutError"
    ? "Kalantra Studio did not answer in time."
    : error instanceof TypeError
      ? "Could not reach Kalantra Studio."
      : error instanceof Error
        ? error.message
        : String(error);

async function errorText(response: Response): Promise<string> {
  const body = (await response.json().catch(() => undefined)) as { error?: { message?: string } } | undefined;
  return body?.error?.message ?? `Kalantra Studio answered HTTP ${response.status}.`;
}
