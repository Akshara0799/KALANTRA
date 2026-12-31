/**
 * MediaToolsPort over HTTP: Tantra's client for Person 2's job service
 * (docs/tantra/INTEGRATION.md section 3.2). Works in the browser and in Node 22.
 *
 * Endpoints (proposal; apps/tantra-gateway/src/jobs.ts is the reference server):
 *   POST /v1/jobs                              MediaJobRequest -> MediaJobStatus
 *   GET  /v1/jobs/:jobId                       -> MediaJobStatus
 *   POST /v1/jobs/:jobId/cancel                -> MediaJobStatus
 *   GET  /v1/projects/:projectId/jobs/events   SSE, `job.updated` MediaJobEvent
 * Errors: non-2xx with body { error: TantraError }.
 *
 * Events: while anyone is subscribed, the client follows the SSE stream and also
 * polls the jobs it submitted that are not finished yet. Polling covers a dropped
 * or blocked stream (proxies), so the executor never waits on a lost event.
 * Duplicate updates from both paths are delivered once. Every request has a
 * timeout, polls never overlap, and a dropped stream is re-opened with backoff
 * (audit REL-06).
 */
import {
  MediaJobEventSchema,
  MediaJobStatusSchema,
  TantraErrorSchema,
  isTerminalJobState,
  tantraError,
  type JobId,
  type MediaJobEvent,
  type MediaJobRequest,
  type MediaJobStatus,
} from "@kalantra/tantra-contracts";
import { PortError, type MediaToolsPort } from "@kalantra/tantra-core";

export interface HttpMediaToolsOptions {
  baseUrl: string;
  /** The open project; events are followed per project. */
  projectId: string;
  fetch?: typeof fetch;
  /** Extra headers, e.g. the user's session; a function is called for every request. */
  headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);
  /** Poll interval for unfinished jobs while someone listens. Default 2000 ms. */
  pollIntervalMs?: number;
  /** Follow the SSE event stream. Default true; polling alone also works. */
  events?: boolean;
  /** Time limit for each request (submit, get, cancel). Default 15000 ms. */
  requestTimeoutMs?: number;
  /** First wait before re-opening a dropped event stream; doubles up to 30 s. Default 1000 ms. */
  reconnectDelayMs?: number;
}

/** Distinct job updates remembered for de-duplication. */
const SEEN_LIMIT = 500;

const statusKey = (s: MediaJobStatus) => `${s.state}|${s.progress ?? ""}|${s.updatedAt}`;

export class HttpMediaTools implements MediaToolsPort {
  private readonly base: string;
  private readonly fetchImpl: typeof fetch;
  private readonly listeners = new Set<(event: MediaJobEvent) => void>();
  /** Unfinished jobs submitted through this client, polled while someone listens. */
  private readonly open = new Set<JobId>();
  /** Last delivered status per job, to drop duplicates. */
  private readonly lastSeen = new Map<JobId, string>();
  private poller: ReturnType<typeof setTimeout> | undefined;
  private stream: AbortController | undefined;
  /** Bumped on every start and stop: loops from an earlier start end. */
  private generation = 0;

  constructor(private readonly options: HttpMediaToolsOptions) {
    this.base = options.baseUrl.replace(/\/$/, "");
    this.fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  async submit(request: MediaJobRequest): Promise<MediaJobStatus> {
    let status: MediaJobStatus;
    try {
      status = await this.call("POST", "/v1/jobs", request);
    } catch (error) {
      // The job may exist even though the answer never came. Submitting again with
      // the same idempotency key is safe by contract: it returns that job (and its
      // id, so it can be followed or cancelled) instead of starting a second one
      // (audit v2 N-21). One retry only; a second timeout is reported.
      if (!(error instanceof PortError) || error.error.details?.["timedOut"] !== true) throw error;
      status = await this.call("POST", "/v1/jobs", request);
    }
    if (!isTerminalJobState(status.state)) this.open.add(status.jobId);
    this.deliver(status);
    return status;
  }

  async get(jobId: JobId): Promise<MediaJobStatus> {
    const status = await this.call("GET", `/v1/jobs/${encodeURIComponent(jobId)}`);
    this.deliver(status);
    return status;
  }

  async cancel(jobId: JobId): Promise<MediaJobStatus> {
    const status = await this.call("POST", `/v1/jobs/${encodeURIComponent(jobId)}/cancel`);
    this.deliver(status);
    return status;
  }

  subscribe(listener: (event: MediaJobEvent) => void): () => void {
    this.listeners.add(listener);
    if (this.listeners.size === 1) this.start();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.stop();
    };
  }

  /** Stops the event stream and polling (e.g. when the project closes). */
  close(): void {
    this.listeners.clear();
    this.stop();
  }

  // ------------------------------------------------------------ internals

  private async extraHeaders(): Promise<Record<string, string>> {
    const headers = this.options.headers;
    return typeof headers === "function" ? await headers() : (headers ?? {});
  }

  private async call(method: "GET" | "POST", path: string, body?: unknown): Promise<MediaJobStatus> {
    let response: Response;
    const timeoutMs = this.options.requestTimeoutMs ?? 15_000;
    try {
      const extra = await this.extraHeaders();
      response = await this.fetchImpl(`${this.base}${path}`, {
        method,
        headers: {
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...extra,
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const timedOut = error instanceof Error && error.name === "TimeoutError";
      throw new PortError({
        ...tantraError(
          "TOOL_UNAVAILABLE",
          timedOut
            ? `The job service did not answer within ${timeoutMs / 1000} s.`
            : "Could not reach the job service.",
        ),
        retryable: true,
        ...(timedOut ? { details: { timedOut: true } } : {}),
      });
    }
    const json: unknown = await response.json().catch(() => undefined);
    if (!response.ok) {
      const error = TantraErrorSchema.safeParse((json as { error?: unknown } | undefined)?.error);
      throw new PortError(
        error.success
          ? error.data
          : {
              ...tantraError("JOB_FAILED", `The job service returned HTTP ${response.status}.`),
              retryable: response.status >= 500 || response.status === 429,
            },
      );
    }
    const status = MediaJobStatusSchema.safeParse(json);
    if (!status.success) {
      throw new PortError(
        tantraError("JOB_FAILED", "The job service sent a status that does not match the contract."),
      );
    }
    return status.data;
  }

  /** Hands a status to listeners once per distinct update. */
  private deliver(status: MediaJobStatus): void {
    const key = statusKey(status);
    if (this.lastSeen.get(status.jobId) === key) return;
    this.lastSeen.delete(status.jobId);
    this.lastSeen.set(status.jobId, key);
    // Oldest first: forget the jobs updated longest ago.
    for (const old of this.lastSeen.keys()) {
      if (this.lastSeen.size <= SEEN_LIMIT) break;
      this.lastSeen.delete(old);
    }
    if (isTerminalJobState(status.state)) this.open.delete(status.jobId);
    const event: MediaJobEvent = { type: "job.updated", status };
    for (const listener of [...this.listeners]) listener(event);
  }

  private start(): void {
    const generation = ++this.generation;
    this.schedulePoll(generation);
    if (this.options.events !== false) void this.followWithRetry(generation);
  }

  private stop(): void {
    this.generation++;
    if (this.poller) clearTimeout(this.poller);
    this.poller = undefined;
    this.stream?.abort();
    this.stream = undefined;
  }

  /** The next poll is scheduled when this one ends, so a slow service never gets overlapping polls. */
  private schedulePoll(generation: number): void {
    if (generation !== this.generation) return;
    this.poller = setTimeout(() => {
      void this.poll(generation).finally(() => this.schedulePoll(generation));
    }, this.options.pollIntervalMs ?? 2_000);
  }

  private async poll(generation: number): Promise<void> {
    for (const jobId of [...this.open]) {
      if (generation !== this.generation) return;
      await this.get(jobId).catch(() => undefined);
    }
  }

  /** Re-opens the stream after it drops, waiting longer each time it fails quickly. */
  private async followWithRetry(generation: number): Promise<void> {
    const first = this.options.reconnectDelayMs ?? 1_000;
    let delay = first;
    while (generation === this.generation) {
      const delivered = await this.follow();
      if (generation !== this.generation) return;
      delay = delivered ? first : Math.min(delay * 2, 30_000);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }

  /**
   * Follows the project's SSE stream until it ends or is stopped; polling covers
   * any gap. Returns whether the stream delivered anything.
   */
  private async follow(): Promise<boolean> {
    let delivered = false;
    const controller = new AbortController();
    this.stream = controller;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const onAbort = () => void reader?.cancel().catch(() => undefined);
    controller.signal.addEventListener("abort", onAbort, { once: true });
    try {
      const response = await this.fetchImpl(
        `${this.base}/v1/projects/${encodeURIComponent(this.options.projectId)}/jobs/events`,
        {
          headers: { accept: "text/event-stream", ...(await this.extraHeaders()) },
          signal: controller.signal,
        },
      );
      if (!response.ok || !response.body) return false;
      reader = response.body.getReader();
      if (controller.signal.aborted) {
        await reader.cancel().catch(() => undefined);
        return false;
      }
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true }).replaceAll("\r\n", "\n");
        let boundary: number;
        while ((boundary = buffer.indexOf("\n\n")) >= 0) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const data = block
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).replace(/^ /, ""))
            .join("\n");
          if (!data) continue;
          let json: unknown;
          try {
            json = JSON.parse(data);
          } catch {
            continue; // one bad frame does not end the stream
          }
          const parsed = MediaJobEventSchema.safeParse(json);
          if (parsed.success) {
            delivered = true;
            this.deliver(parsed.data.status);
          }
        }
      }
    } catch {
      // Stream unavailable or closed: polling carries on until it is re-opened.
    } finally {
      controller.signal.removeEventListener("abort", onAbort);
      if (this.stream === controller) this.stream = undefined;
    }
    return delivered;
  }
}
