/**
 * Real media jobs for an editor in the page (web or desktop panel), through the
 * gateway's media service (apps/tantra-gateway/src/media.ts):
 * - before each job, the project snapshot goes to the gateway (the engine reads
 *   source assets and the frame rate from it);
 * - a finished job's assets are fetched and registered with the editor
 *   (`registerAsset`) before the job is reported as succeeded, as the job contract
 *   asks ("succeeded only once its outputs are registered project assets");
 *   `fileUrl` gives the address the editor imports each file from;
 * - clean-up and transcription read a clip of the project: with `readSource`, its
 *   file is uploaded first (`POST .../assets/:assetId/source`); without it (or when the
 *   page cannot read that clip) they go to `fallback` (the simulator), as do kinds
 *   the gateway does not run.
 * Jobs are followed by polling (2 s), not the event stream: the editor's project
 * id can change while the panel is open.
 */
import {
  AssetSchema,
  TantraErrorSchema,
  tantraError,
  type Asset,
  type JobId,
  type MediaJobEvent,
  type MediaJobKind,
  type MediaJobRequest,
  type MediaJobStatus,
  type ProjectSnapshot,
} from "@kalantra/tantra-contracts";
import { PortError, type MediaToolsPort } from "@kalantra/tantra-core";
import { HttpMediaTools } from "./http-media-tools";

export interface GatewayMediaOptions {
  baseUrl: string;
  /** The editor's current project. */
  getSnapshot(): Promise<ProjectSnapshot>;
  /** Registers a finished job's asset with the editor (KalantraEditor.registerAsset). */
  registerAsset(asset: Asset): void;
  /** Job kinds the gateway runs. Default: image.generate, music.generate, video.generate. */
  kinds?: readonly MediaJobKind[];
  /** Runs the other kinds (e.g. the simulator). Without it they fail with TOOL_UNAVAILABLE. */
  fallback?: MediaToolsPort;
  /**
   * The file of a project asset, for clean-up and transcription (the desktop panel
   * reads it from the editor). Undefined when it cannot be read: the job then goes
   * to `fallback`.
   */
  readSource?(assetId: string): Promise<{ data: Blob; name?: string } | undefined>;
  /** Time limit for a source upload. Default 10 minutes. */
  uploadTimeoutMs?: number;
  fetch?: typeof fetch;
  headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);
  pollIntervalMs?: number;
  requestTimeoutMs?: number;
}

export const GATEWAY_MEDIA_KINDS: readonly MediaJobKind[] = [
  "image.generate",
  "music.generate",
  "video.generate",
];

/** Jobs that read a clip of the project, uploaded first with `readSource`. */
export const SOURCE_MEDIA_KINDS: readonly MediaJobKind[] = ["audio.cleanup", "speech.transcribe"];

export class GatewayMedia implements MediaToolsPort {
  private readonly base: string;
  private readonly fetchImpl: typeof fetch;
  private readonly http: HttpMediaTools;
  private readonly kinds: ReadonlySet<MediaJobKind>;
  /** Project of each job sent to the gateway (asset routes are per project). */
  private readonly projectOf = new Map<JobId, string>();
  /** Jobs whose assets are registered (or being registered). */
  private readonly settled = new Map<JobId, Promise<void>>();
  /** Where each registered asset's file is, by asset id. */
  private readonly files = new Map<string, string>();

  constructor(private readonly options: GatewayMediaOptions) {
    this.base = options.baseUrl.replace(/\/$/, "");
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.kinds = new Set(options.kinds ?? GATEWAY_MEDIA_KINDS);
    this.http = new HttpMediaTools({
      baseUrl: this.base,
      projectId: "",
      events: false,
      fetch: this.fetchImpl,
      ...(options.headers ? { headers: options.headers } : {}),
      ...(options.pollIntervalMs !== undefined ? { pollIntervalMs: options.pollIntervalMs } : {}),
      ...(options.requestTimeoutMs !== undefined ? { requestTimeoutMs: options.requestTimeoutMs } : {}),
    });
  }

  /** The gateway address of a registered asset's file, if a gateway job made it. */
  fileUrl(assetId: string): string | undefined {
    return this.files.get(assetId);
  }

  async submit(request: MediaJobRequest): Promise<MediaJobStatus> {
    const sourceId =
      SOURCE_MEDIA_KINDS.includes(request.kind) && "assetId" in request.params
        ? request.params.assetId
        : undefined;
    const source = sourceId !== undefined ? await this.options.readSource?.(sourceId) : undefined;
    if (!this.kinds.has(request.kind) && !source) {
      if (this.options.fallback) return this.options.fallback.submit(request);
      throw new PortError(
        tantraError("TOOL_UNAVAILABLE", `The media service cannot run ${request.kind} yet.`),
      );
    }
    const project = `/v1/projects/${encodeURIComponent(request.projectId)}`;
    const snapshot = await this.options.getSnapshot();
    await this.request("POST", `${project}/snapshot`, snapshot);
    if (source && sourceId !== undefined)
      await this.upload(`${project}/assets/${encodeURIComponent(sourceId)}/source`, source);
    const status = await this.http.submit(request);
    this.projectOf.set(status.jobId, request.projectId);
    return this.settle(status);
  }

  async get(jobId: JobId): Promise<MediaJobStatus> {
    if (!this.projectOf.has(jobId) && this.options.fallback) return this.options.fallback.get(jobId);
    return this.settle(await this.http.get(jobId));
  }

  cancel(jobId: JobId): Promise<MediaJobStatus> {
    if (!this.projectOf.has(jobId) && this.options.fallback) return this.options.fallback.cancel(jobId);
    return this.http.cancel(jobId);
  }

  subscribe(listener: (event: MediaJobEvent) => void): () => void {
    const offHttp = this.http.subscribe((event) => {
      void this.settle(event.status).then(
        (status) => listener({ ...event, status }),
        // Registration failed: report the job as failed rather than as done without its media.
        (error: unknown) =>
          listener({
            ...event,
            status: {
              ...event.status,
              state: "failed",
              error: error instanceof PortError ? error.error : tantraError("JOB_FAILED", String(error)),
            },
          }),
      );
    });
    const offFallback = this.options.fallback?.subscribe(listener);
    return () => {
      offHttp();
      offFallback?.();
    };
  }

  /** A succeeded job's assets are registered before anyone hears it succeeded. */
  private async settle(status: MediaJobStatus): Promise<MediaJobStatus> {
    if (status.state !== "succeeded") return status;
    const projectId = this.projectOf.get(status.jobId);
    if (!projectId) return status;
    let done = this.settled.get(status.jobId);
    if (!done) {
      done = this.register(projectId, status.result?.assetIds ?? []);
      this.settled.set(status.jobId, done);
      done.catch(() => this.settled.delete(status.jobId)); // a later poll tries again
    }
    await done;
    return status;
  }

  private async register(projectId: string, assetIds: readonly string[]): Promise<void> {
    for (const assetId of assetIds) {
      const path = `/v1/projects/${encodeURIComponent(projectId)}/assets/${encodeURIComponent(assetId)}`;
      const parsed = AssetSchema.safeParse(await this.request("GET", path));
      if (!parsed.success)
        throw new PortError(
          tantraError("JOB_FAILED", `The media service sent an unreadable asset ${assetId}.`),
        );
      this.files.set(parsed.data.id, `${this.base}${path}/file`);
      this.options.registerAsset(parsed.data);
    }
  }

  /** Sends a clip's file to the gateway, as it is (no JSON). */
  private async upload(path: string, source: { data: Blob; name?: string }): Promise<void> {
    await this.request("POST", path, undefined, {
      body: source.data,
      headers: {
        "content-type": source.data.type || "application/octet-stream",
        ...(source.name ? { "x-file-name": encodeURIComponent(source.name) } : {}),
      },
      timeoutMs: this.options.uploadTimeoutMs ?? 600_000,
    });
  }

  private async request(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    raw?: { body: Blob; headers: Record<string, string>; timeoutMs: number },
  ): Promise<unknown> {
    const headers =
      typeof this.options.headers === "function" ? await this.options.headers() : this.options.headers;
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      raw?.timeoutMs ?? this.options.requestTimeoutMs ?? 15_000,
    );
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.base}${path}`, {
        method,
        headers: {
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...raw?.headers,
          ...headers,
        },
        ...(raw ? { body: raw.body } : body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: controller.signal,
      });
    } catch (error) {
      throw new PortError(
        tantraError(
          "TOOL_UNAVAILABLE",
          `The media service did not answer: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
    } finally {
      clearTimeout(timer);
    }
    const data: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const error = TantraErrorSchema.safeParse((data as { error?: unknown } | undefined)?.error);
      throw new PortError(
        error.success
          ? error.data
          : tantraError("TOOL_UNAVAILABLE", `The media service answered HTTP ${response.status}.`),
      );
    }
    return data;
  }
}
