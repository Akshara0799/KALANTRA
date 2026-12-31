/**
 * Tantra in the Kalantra web app: a session over the real editor
 * (KalantraEditor on window.kalantra), the demo model by default, or the
 * model gateway with `?tantraModel=gateway` in the page URL. Media jobs run on
 * the gateway when it has the media service on (`/health` says `media`; asked
 * with `?tantraModel=gateway` or `?tantraMedia=gateway`): images and music become
 * real files in the bin. Otherwise, and for clean-up and transcription, they are
 * simulated (media.ts) with placeholder files.
 *
 * Built with VITE_TANTRA_BACKEND_URL, the panel offers sign-in to Kalantra Studio (backend.ts).
 * Signed in, the open project is linked to a backend project and Tantra uses its id; the history
 * is kept on the backend once it serves Tantra's storage, in this app otherwise. Whatever the
 * backend runs (its /health: the AI model, media jobs, voice) then goes through it, with the
 * session and the project id (`X-Kalantra-Project-Id`) so its budget and consent checks apply;
 * the rest stays as above. The session token goes only to the backend.
 */
import { useEffect, useMemo, useState } from "react";
import type { AutonomyMode, StudioCall, VoiceStatus } from "@kalantra/tantra-contracts";
import { runAppAction } from "./app-actions";
import {
  TantraSession,
  createHttpStorage,
  createIndexedDbStorage,
  type ModelPort,
  type StoragePort,
  type StudioCallContext,
} from "@kalantra/tantra-core";
import {
  KALANTRA_EDITOR_TOOLS,
  KalantraEditor,
  kalantraProjectId,
  pageTransport,
  type KProjectInspect,
} from "@kalantra/tantra-editor-kalantra";
import { GatewayMedia } from "@kalantra/tantra-media-client";
import { MediaSim } from "@kalantra/tantra-media-sim";
import { HttpModelClient } from "@kalantra/tantra-model-client";
import {
  ALPHA_TOOL_SET,
  EDITOR_REACH_TOOLS,
  STUDIO_TOOLS,
  VIDEO_TOOLS,
  catalogCommand,
  commandHints,
  createToolRegistry,
} from "@kalantra/tantra-tools";
import { TantraPanel } from "@kalantra/tantra-ui";
import {
  DEFAULT_VOICE_SETTINGS,
  createVoiceController,
  fetchVoiceStatus,
  type VoiceSettings,
} from "@kalantra/tantra-voice";
import { createDemoModel } from "../../tantra-playground/src/demo-model";
import { BackendAccount } from "./BackendAccount";
import { BackendSession, tantraHeaders, type BackendState } from "./backend";
import {
  installDesktopStudio,
  installSnapshotSender,
  installWebSnapshotSender,
  installWebStudio,
} from "./desktop-bridge";
import { CloudConsent } from "./CloudConsent";
import { MEDIA_TOOLS, VIDEO_TOOL, importFromGateway, importPlaceholder } from "./media";

const GATEWAY_URL = import.meta.env.VITE_TANTRA_GATEWAY_URL ?? "http://localhost:8787";
const GATEWAY_TOKEN = import.meta.env.VITE_TANTRA_GATEWAY_TOKEN;
const params = new URLSearchParams(location.search);
const useGateway = params.get("tantraModel") === "gateway";
const askMediaGateway = useGateway || params.get("tantraMedia") === "gateway";
const gatewayHeaders: Record<string, string> = GATEWAY_TOKEN
  ? { authorization: `Bearer ${GATEWAY_TOKEN}` }
  : {};

/** In the desktop editor's web view (ADR 0012), which can hand over project clips. */
const desktopHost = "ipc" in globalThis;

const SESSION_KEY = "tantra.backend.session";
// On the desktop the app signs in for the whole editor and keeps the session; the panel uses it.
const desktopStudio = installDesktopStudio();
const BACKEND_URL = desktopStudio?.url ?? import.meta.env.VITE_TANTRA_BACKEND_URL;
const backend = BACKEND_URL
  ? new BackendSession({
      baseUrl: BACKEND_URL,
      device: desktopHost ? "kalantra-desktop" : "kalantra-web",
      store: desktopStudio?.store ?? {
        get: () => localStorage.getItem(SESSION_KEY),
        set: (value) => localStorage.setItem(SESSION_KEY, value),
        remove: () => localStorage.removeItem(SESSION_KEY),
      },
    })
  : undefined;
void backend?.restore();
desktopStudio?.store.onReplaced(() => void backend?.reload());
// The web app's pages (kalantra-web, studio.rs) use the same Kalantra Studio: they find its
// address here, keep the same stored session, and announce their sign-ins with an event.
if (!desktopHost && BACKEND_URL) installWebStudio(BACKEND_URL, () => void backend?.reload());

/** Where one service (the AI model, media jobs or voice) runs, with the headers it needs. */
interface Endpoint {
  url: string;
  headers: () => Record<string, string> | Promise<Record<string, string>>;
  /** For clients that read their headers once (voice). */
  headersNow: () => Record<string, string>;
  label: string;
  /** On Kalantra Studio, which says in its /health what it runs. */
  studio: boolean;
}

/** Undefined: the demo model, simulated media, the browser's voice. */
interface Services {
  model?: Endpoint;
  media?: Endpoint;
  voice?: Endpoint;
}

const gatewayEndpoint: Endpoint = {
  url: GATEWAY_URL,
  headers: () => gatewayHeaders,
  headersNow: () => gatewayHeaders,
  label: `gateway (${GATEWAY_URL})`,
  studio: false,
};

/** Without Kalantra Studio: the gateway when the page URL asks for it (media also when its /health says so). */
const LOCAL_SERVICES: Services = {
  ...(useGateway ? { model: gatewayEndpoint, voice: gatewayEndpoint } : {}),
  ...(askMediaGateway ? { media: gatewayEndpoint } : {}),
};

/** Tantra's autonomy mode as it is now (sent with its requests; the session keeps it in step). */
const tantraMode: { current: AutonomyMode } = { current: "copilot" };

/** Signed in and linked: what Kalantra Studio runs goes through it, for this project. */
async function studioServices(session: BackendSession, projectId: string): Promise<Services> {
  const runs = await session.services();
  // Tantra's media jobs say they are Tantra's and its mode, for the backend's own check (T-12).
  const jobs: Endpoint = {
    url: session.baseUrl,
    headers: async () => ({
      ...(await session.projectHeaders(projectId)),
      ...tantraHeaders({ mode: tantraMode.current }),
    }),
    headersNow: () => ({
      ...session.currentProjectHeaders(projectId),
      ...tantraHeaders({ mode: tantraMode.current }),
    }),
    label: "Kalantra Studio",
    studio: true,
  };
  const studio: Endpoint = {
    url: session.baseUrl,
    headers: () => session.projectHeaders(projectId),
    headersNow: () => session.currentProjectHeaders(projectId),
    label: "Kalantra Studio",
    studio: true,
  };
  return {
    ...LOCAL_SERVICES,
    ...(runs.model ? { model: studio } : {}),
    ...(runs.media ? { media: jobs } : {}),
    ...(runs.voice ? { voice: studio } : {}),
  };
}

/** The file of a project clip, from the desktop editor (only clips of the open project). */
async function readClip(item: number | undefined): Promise<{ data: Blob } | undefined> {
  if (item === undefined) return undefined;
  const response = await fetch(`/media/${item}`).catch(() => undefined);
  return response?.ok ? { data: await response.blob() } : undefined;
}

/** Whether the gateway runs real media jobs (its /health says so). */
async function gatewayHasMedia(): Promise<boolean> {
  const health = (await fetch(`${GATEWAY_URL}/health`)
    .then((r) => r.json())
    .catch(() => undefined)) as { media?: boolean } | undefined;
  return health?.media === true;
}

const browserStorage = createIndexedDbStorage({ dbName: "tantra-kalantra" });

/** Where Tantra keeps the history, and under which project id. */
interface Place {
  projectId: string;
  storage: StoragePort;
  services: Services;
  /** The linked backend project, when signed in. */
  linked?: string;
  /** For the account strip. */
  detail?: string;
}

/** Signed in: the backend project linked to the open editor project, and its history place. */
async function linkedPlace(session: BackendSession): Promise<Place | { error: string }> {
  try {
    const project = (await page.kalantra!.execute("project.inspect", {})) as KProjectInspect;
    // The link saved in the project file, then kept there for the next time (and the next computer).
    const editor = page.kalantra!;
    const saved = (
      (await editor.execute("kalantra.studio.link", { backend: session.baseUrl }).catch(() => undefined)) as
        { projectId?: string | null } | undefined
    )?.projectId;
    const projectId = await session.linkProject(kalantraProjectId(project), project.name, saved ?? undefined);
    if (projectId !== saved) {
      await editor
        .execute("kalantra.studio.setLink", { backend: session.baseUrl, projectId })
        .catch(() => undefined);
    }
    const services = await studioServices(session, projectId);
    if (await session.hasStorage(projectId)) {
      return {
        projectId,
        linked: projectId,
        services,
        storage: createHttpStorage({ baseUrl: session.baseUrl, projectId, headers: () => session.headers() }),
        detail: `Project "${project.name}" linked. Tantra's history is kept on Kalantra Studio.`,
      };
    }
    return {
      projectId,
      linked: projectId,
      services,
      storage: browserStorage,
      detail: `Project "${project.name}" linked. Kalantra Studio does not keep Tantra's history yet: it stays in this app.`,
    };
  } catch (error) {
    return {
      error: `Could not link this project: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

interface KalantraPage {
  kalantra?: { execute(command: string, params?: unknown): Promise<unknown> };
  kalantraLoad?: { readyMs?: number; error?: unknown; fatal?: unknown };
}
const page = globalThis as KalantraPage;

/** Resolves once the editor has started and has a sequence open. */
async function editorReady(onStatus: (text: string) => void): Promise<void> {
  for (;;) {
    const load = page.kalantraLoad;
    if (load?.error || load?.fatal) throw new Error("Kalantra did not start.");
    if (load?.readyMs && page.kalantra) {
      const project = (await page.kalantra.execute("project.inspect", {}).catch(() => undefined)) as
        { activeSequence?: number | null } | undefined;
      if (project?.activeSequence !== null && project?.activeSequence !== undefined) return;
      onStatus("Open or create a sequence to use Tantra.");
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

const VOICE_SETTINGS_KEY = "tantra.voice.settings";

function loadVoiceSettings(): VoiceSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(VOICE_SETTINGS_KEY) ?? "{}") as Partial<VoiceSettings>;
    return { ...DEFAULT_VOICE_SETTINGS, ...saved };
  } catch {
    return DEFAULT_VOICE_SETTINGS;
  }
}

/** The voice engines in use, for the header (ADR 0011). */
function voiceLabel(status: VoiceStatus | undefined): string {
  const heard = status?.transcription
    ? `${status.transcription.provider} speech-to-text`
    : "browser listening";
  const spoken = status?.speech ? `${status.speech.provider} voice` : "browser voice";
  return `Voice: ${heard}, ${spoken}`;
}

function createModel(model: Endpoint | undefined): ModelPort {
  if (!model) return createDemoModel();
  return new HttpModelClient({ baseUrl: model.url, headers: model.headers });
}

export function App() {
  const [session, setSession] = useState<TantraSession | undefined>();
  const [status, setStatus] = useState("Waiting for Kalantra to start…");
  const [realMedia, setRealMedia] = useState(false);
  const [voiceStatus, setVoiceStatus] = useState<VoiceStatus | undefined>();
  const [account, setAccount] = useState<BackendState | undefined>(backend?.state);
  const [placeDetail, setPlaceDetail] = useState<string | undefined>();
  const [services, setServices] = useState<Services>(LOCAL_SERVICES);
  const [linked, setLinked] = useState<string | undefined>();
  useEffect(() => backend?.subscribe(setAccount), []);
  // The session is rebuilt when the signed-in user changes (sign-in, sign-out), after a kept
  // session has been checked once.
  const userId = account?.status === "signed-in" ? account.user.id : undefined;
  const [ready, setReady] = useState(account?.status !== "busy");
  useEffect(() => {
    if (account?.status !== "busy") setReady(true);
  }, [account]);

  // Voice (ADR 0011): the same session, spoken to. The gateway's speech services when it has
  // them, the browser's otherwise; replies to spoken requests are read aloud.
  const voice = useMemo(
    () =>
      session &&
      createVoiceController({
        session,
        gatewayUrl: services.voice?.url ?? GATEWAY_URL,
        // The voice services read their headers once: the current session, renewed with the controller.
        headers: services.voice?.headersNow() ?? gatewayHeaders,
        ...(voiceStatus ? { status: voiceStatus } : {}),
        settings: loadVoiceSettings(),
      }),
    [session, voiceStatus, services],
  );
  useEffect(() => {
    if (!voice) return;
    const off = voice.subscribe((state) =>
      localStorage.setItem(VOICE_SETTINGS_KEY, JSON.stringify(state.settings)),
    );
    return () => {
      off();
      voice.dispose();
    };
  }, [voice]);
  useEffect(() => {
    const at = services.voice;
    setVoiceStatus(undefined);
    if (!at) return; // the demo model runs without a gateway: browser voice only
    let alive = true;
    const check = () =>
      void Promise.resolve(at.headers())
        .then((headers) => fetchVoiceStatus(at.url, { headers }))
        .then((s) => {
          // Only replace the controller when what the gateway offers changed.
          if (alive) setVoiceStatus((old) => (JSON.stringify(old) === JSON.stringify(s) ? old : s));
        });
    check();
    const timer = setInterval(check, 15_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [services]);

  useEffect(() => {
    if (!ready) return;
    let alive = true;
    let created: TantraSession | undefined;
    setSession(undefined);
    setPlaceDetail(undefined);
    setLinked(undefined);
    void (async () => {
      await editorReady((text) => alive && setStatus(text));
      let place: Place = { projectId: "kalantra-web", storage: browserStorage, services: LOCAL_SERVICES };
      if (backend && userId) {
        const linked = await linkedPlace(backend);
        if ("error" in linked) {
          if (alive) setPlaceDetail(linked.error);
        } else {
          place = linked;
          if (alive) setPlaceDetail(linked.detail);
        }
      }
      if (alive) {
        setServices(place.services);
        setLinked(place.linked);
      }
      const at = place.services;
      let gateway: GatewayMedia | undefined;
      // Real media also brings video generation (costly: offered only then). Kalantra Studio said
      // so in its /health; a separate gateway is asked.
      const hasMedia = !!at.media && (at.media.studio || (await gatewayHasMedia()));
      // Signed in and linked: Kalantra Studio actions (review links, team, AI policy) are tools too.
      const linkedProject = place.linked;
      const studioTools = backend && linkedProject ? STUDIO_TOOLS : [];
      const transport = pageTransport();
      const editor = new KalantraEditor({
        transport,
        ...(place.projectId !== "kalantra-web" ? { projectId: place.projectId } : {}),
        tools: [
          ...KALANTRA_EDITOR_TOOLS,
          ...MEDIA_TOOLS,
          ...(hasMedia ? [VIDEO_TOOL] : []),
          // The whole editor: every catalogued engine command, pages and tabs (PRODUCTION_V1 T-02, T-03).
          ...EDITOR_REACH_TOOLS.map((t) => t.name),
          ...studioTools.map((t) => t.name),
        ],
        queryAllowed: (command) => catalogCommand(command)?.actionClass === "read",
        importGeneratedAsset: (asset) => {
          const url = gateway?.fileUrl(asset.id);
          return url && at.media
            ? Promise.resolve(at.media.headers()).then((headers) => importFromGateway(asset, url, headers))
            : importPlaceholder(asset);
        },
      });
      const simulated = new MediaSim({
        registerAsset: (asset) => editor.registerAsset(asset),
        getSnapshot: () => editor.getSnapshot(),
        latencyMs: 1500,
      });
      if (hasMedia && at.media) {
        gateway = new GatewayMedia({
          baseUrl: at.media.url,
          headers: at.media.headers,
          getSnapshot: () => editor.getSnapshot(),
          registerAsset: (asset) => editor.registerAsset(asset),
          fallback: simulated,
          // Desktop: the app hands over the file of a project clip (/media/<item>, tantra_panel.rs),
          // so clean-up and transcription run on it. The web app keeps media in the page: simulated.
          ...(desktopHost ? { readSource: (assetId: string) => readClip(editor.itemOf(assetId)) } : {}),
        });
      }
      // The Generative page's jobs (desktop and web): the app asks for the project snapshot
      // before each one.
      if (at.media) {
        const studio = at.media;
        const sendSnapshot = async (projectId: string) => {
          const response = await fetch(
            `${studio.url}/v1/projects/${encodeURIComponent(projectId)}/snapshot`,
            {
              method: "POST",
              headers: { "content-type": "application/json", ...(await studio.headers()) },
              body: JSON.stringify(await editor.getSnapshot()),
            },
          );
          if (!response.ok) throw new Error(`Kalantra Studio refused the project (${response.status})`);
        };
        if (desktopHost) installSnapshotSender(sendSnapshot);
        else installWebSnapshotSender(sendSnapshot);
      }
      if (alive) setRealMedia(gateway !== undefined);
      const media = gateway ?? simulated;
      const s = new TantraSession({
        editor,
        model: createModel(at.model),
        media,
        registry: createToolRegistry([
          ...ALPHA_TOOL_SET,
          ...(hasMedia ? VIDEO_TOOLS : []),
          ...EDITOR_REACH_TOOLS,
          ...studioTools,
        ]),
        mode: "copilot",
        // The planner is told which editor commands may fit, and questions may read the editor.
        commandHints: (request: string) => commandHints(request),
        questionsUsePlanner: true,
        storage: place.storage,
        projectId: place.projectId,
        ...(backend && linkedProject
          ? {
              studio: {
                // File moves run in the app (its own Studio connection); the rest are backend requests.
                call: (call: StudioCall, context?: StudioCallContext) =>
                  call.method === "APP"
                    ? runAppAction(
                        (command, params) => transport.execute(command, params),
                        call.path,
                        call.body,
                      )
                    : backend.studioCall(call, linkedProject, context),
              },
            }
          : {}),
      });
      await s.restore();
      // The project owner's cap on Tantra (Settings, AI policy): the backend refuses Tantra's
      // requests beyond it (T-12), so the panel never runs above it either.
      const cap =
        backend && linkedProject
          ? await backend
              .studioCall({ method: "GET", path: "/api/v1/projects/{project}/governance" }, linkedProject)
              .then((g) => (g as { tantra_max_mode?: AutonomyMode }).tantra_max_mode)
              .catch(() => undefined)
          : undefined;
      const RANK: Record<AutonomyMode, number> = { assistant: 0, copilot: 1, autopilot: 2 };
      const keepInCap = (state: { mode: AutonomyMode }) => {
        tantraMode.current = state.mode;
        if (cap && RANK[state.mode] > RANK[cap]) s.setMode(cap);
      };
      if (alive && cap && cap !== "autopilot") {
        setPlaceDetail((d) => `${d ?? ""} The project's owner limits Tantra to ${cap} mode here.`.trim());
      }
      s.subscribe(keepInCap);
      keepInCap(s.getState());
      if (alive) setSession((created = s));
      else s.dispose();
    })().catch(
      (error: unknown) => alive && setStatus(String(error instanceof Error ? error.message : error)),
    );
    return () => {
      alive = false;
      created?.dispose();
    };
  }, [userId, ready]);

  // Clips Tantra points at are selected in the editor's timeline.
  const highlight = (clipIds: string[]) =>
    void page.kalantra
      ?.execute("timeline.select", { clips: clipIds.map(Number), linked: false })
      .catch(() => undefined);

  // One line in a short desktop tab (styles.css), the whole of it on hover.
  const servicesText = [
    services.model
      ? `AI model via ${services.model.label}`
      : "Demo model: scripted, fixed phrasings only (not AI)",
    realMedia
      ? desktopHost
        ? "Media: by the media engine; clean-up and transcription of clips without a file are simulated"
        : "Media: images and music by the media engine; clean-up and transcription simulated"
      : "Media: simulated jobs, placeholder files",
    voiceLabel(voiceStatus),
  ].join(" · ");
  return (
    <>
      {backend && account && (
        <BackendAccount backend={backend} state={account} {...(placeDetail ? { detail: placeDetail } : {})} />
      )}
      {backend && userId && linked && <CloudConsent backend={backend} projectId={linked} session={session} />}
      <div
        className="tantra-services border-b border-[var(--tantra-border)] px-3 py-1.5 text-xs text-[var(--tantra-muted)]"
        title={servicesText}
      >
        {servicesText}
      </div>
      <div className="tantra-body min-h-0 flex-1">
        {session ? (
          <TantraPanel session={session} onHighlightClips={highlight} {...(voice ? { voice } : {})} />
        ) : (
          <p className="p-4 text-sm text-[var(--tantra-muted)]">{status}</p>
        )}
      </div>
    </>
  );
}
