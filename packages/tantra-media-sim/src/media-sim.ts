/**
 * MediaSim: an in-memory media job service implementing MediaToolsPort.
 *
 * Behaviour follows the contract in tantra-core/src/ports/media-tools.ts:
 * - submit() is idempotent on idempotencyKey;
 * - jobs move queued -> running -> succeeded | failed | cancelled, with progress
 *   events;
 * - a job succeeds only after its outputs are registered as project assets
 *   (through the registerAsset callback), with provenance.
 *
 * Outputs are placeholders (no real pixels or audio); their metadata is realistic.
 */
import {
  MediaJobRequestSchema,
  findAsset,
  isTerminalJobState,
  tantraError,
  type Asset,
  type AssetId,
  type ErrorCode,
  type JobId,
  type MediaJobEvent,
  type MediaJobKind,
  type MediaJobRequest,
  type MediaJobStatus,
  type ProjectSnapshot,
} from "@kalantra/tantra-contracts";
import { PortError, systemClock, type Clock, type MediaToolsPort } from "@kalantra/tantra-core";

export interface MediaSimOptions {
  /** Registers or replaces an asset in the project (EditorSim.registerAsset in tests). */
  registerAsset: (asset: Asset) => void;
  /** Reads the project, to find source assets for cleanup and transcription. */
  getSnapshot: () => Promise<ProjectSnapshot>;
  clock?: Clock;
  /** Milliseconds from submit to completion. Default 0 (completes on the next tick). */
  latencyMs?: number;
  /** Transcript text to use for speech.transcribe, by asset id. */
  transcripts?: Record<string, Array<{ start: number; end: number; text: string }>>;
}

/** Simulated prices, close to typical API pricing; the real job service reports its own. */
export const SIM_COST_USD: Record<MediaJobKind, (req: MediaJobRequest) => number> = {
  "image.generate": (req) => 0.04 * (req.kind === "image.generate" ? req.params.count : 1),
  // Gemini Omni 1.2 Flash at 720p: about $0.07 a second (5,792 output tokens a second at $12 per
  // million; ai.google.dev/gemini-api/docs/omni, read 24 Dec 2026).
  "video.generate": (req) => 0.07 * (req.kind === "video.generate" ? req.params.durationSeconds : 5),
  "music.generate": (req) =>
    req.kind === "music.generate" ? 0.1 * Math.ceil(req.params.durationMs / 30_000) : 0,
  "audio.cleanup": () => 0.02,
  "speech.transcribe": () => 0.01,
};

interface Injection {
  kind?: MediaJobKind;
  error: { code: ErrorCode; message?: string };
  remaining: number;
}

export class MediaSim implements MediaToolsPort {
  private readonly jobs = new Map<string, MediaJobStatus>();
  private readonly byKey = new Map<string, string>();
  /** What each idempotency key was first used for (kind, project, params). */
  private readonly keyPayload = new Map<string, string>();
  private readonly listeners = new Set<(event: MediaJobEvent) => void>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly injections: Injection[] = [];
  private readonly nextAssetIds: string[] = [];
  private readonly clock: Clock;
  private jobCounter = 0;
  private assetCounter = 0;
  readonly submitted: MediaJobRequest[] = [];

  constructor(private readonly options: MediaSimOptions) {
    this.clock = options.clock ?? systemClock;
  }

  // ------------------------------------------------------------ MediaToolsPort

  async submit(request: MediaJobRequest): Promise<MediaJobStatus> {
    const valid = MediaJobRequestSchema.safeParse(request);
    if (!valid.success) {
      throw new PortError(
        tantraError(
          "INVALID_ARGUMENT",
          `Invalid job request: ${valid.error.issues.map((i) => i.message).join("; ")}`,
        ),
      );
    }
    const payload = JSON.stringify([request.kind, request.projectId, request.params]);
    const existing = this.byKey.get(request.idempotencyKey);
    if (existing) {
      // Same key, different job: a bug in the caller, never silently the old job (audit COR-05).
      if (this.keyPayload.get(request.idempotencyKey) !== payload) {
        throw new PortError(
          tantraError(
            "INVALID_ARGUMENT",
            `Idempotency key ${request.idempotencyKey} was already used for a different job.`,
          ),
        );
      }
      return structuredClone(this.jobs.get(existing)!);
    }

    const estimate = SIM_COST_USD[request.kind](request);
    if (request.maxCostUsd !== undefined && estimate > request.maxCostUsd) {
      throw new PortError(
        tantraError(
          "BUDGET_EXCEEDED",
          `Estimated $${estimate.toFixed(2)} is above the $${request.maxCostUsd.toFixed(2)} limit.`,
        ),
      );
    }
    this.submitted.push(structuredClone(request));
    const jobId = `job_sim_${++this.jobCounter}` as JobId;
    const status: MediaJobStatus = {
      jobId,
      kind: request.kind,
      state: "queued",
      progress: 0,
      estimatedCostUsd: estimate,
      updatedAt: this.clock.isoNow(),
    };
    this.jobs.set(jobId, status);
    this.byKey.set(request.idempotencyKey, jobId);
    this.keyPayload.set(request.idempotencyKey, payload);
    this.emit(status);

    const latency = this.options.latencyMs ?? 0;
    this.timers.set(
      jobId,
      setTimeout(() => {
        this.update(jobId, { state: "running", progress: 0.5 });
        void this.complete(jobId, request);
      }, latency),
    );
    return structuredClone(status);
  }

  async get(jobId: JobId): Promise<MediaJobStatus> {
    const job = this.jobs.get(jobId);
    if (!job) throw new PortError(tantraError("JOB_NOT_FOUND", `Job ${jobId} does not exist.`));
    return structuredClone(job);
  }

  async cancel(jobId: JobId): Promise<MediaJobStatus> {
    const job = this.jobs.get(jobId);
    if (!job) throw new PortError(tantraError("JOB_NOT_FOUND", `Job ${jobId} does not exist.`));
    if (!isTerminalJobState(job.state)) {
      clearTimeout(this.timers.get(jobId));
      this.update(jobId, { state: "cancelled" });
    }
    return structuredClone(this.jobs.get(jobId)!);
  }

  subscribe(listener: (event: MediaJobEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // ------------------------------------------------------------ test helpers

  /** Makes the next matching job fail. */
  injectFailure(injection: {
    kind?: MediaJobKind;
    error: { code: ErrorCode; message?: string };
    times?: number;
  }): void {
    this.injections.push({ ...injection, remaining: injection.times ?? 1 });
  }

  /** Forces the id of the next created asset (eval scenarios name their expected assets). */
  useNextAssetId(id: string): void {
    this.nextAssetIds.push(id);
  }

  // ------------------------------------------------------------ internals

  private async complete(jobId: JobId, request: MediaJobRequest): Promise<void> {
    if (this.jobs.get(jobId)?.state === "cancelled") return;
    const injection = this.injections.find((i) => i.remaining > 0 && (!i.kind || i.kind === request.kind));
    if (injection) {
      injection.remaining--;
      this.update(jobId, {
        state: "failed",
        error: tantraError(
          injection.error.code,
          injection.error.message ?? `Simulated ${injection.error.code}.`,
        ),
      });
      return;
    }
    try {
      const snapshot = await this.options.getSnapshot();
      const assets = this.produce(request, snapshot, jobId);
      for (const asset of assets) this.options.registerAsset(asset);
      this.update(jobId, {
        state: "succeeded",
        progress: 1,
        result: { assetIds: assets.map((a) => a.id), provenance: this.provenance(request, jobId) },
      });
    } catch (error) {
      this.update(jobId, {
        state: "failed",
        error: error instanceof PortError ? error.error : tantraError("JOB_FAILED", String(error)),
      });
    }
  }

  private newAssetId(): AssetId {
    return (this.nextAssetIds.shift() ?? `asset_gen_${++this.assetCounter}`) as AssetId;
  }

  private provenance(request: MediaJobRequest, jobId: JobId) {
    const prompt = "prompt" in request.params ? request.params.prompt : undefined;
    const inputs = [
      ...("assetId" in request.params ? [request.params.assetId] : []),
      ...("basedOnAssetId" in request.params && request.params.basedOnAssetId
        ? [request.params.basedOnAssetId]
        : []),
      ...("referenceAssetId" in request.params && request.params.referenceAssetId
        ? [request.params.referenceAssetId]
        : []),
    ];
    return {
      provider: "simulated",
      model: `sim-${request.kind}`,
      jobId,
      ...(prompt ? { prompt } : {}),
      inputAssetIds: inputs,
      createdAt: this.clock.isoNow(),
      costUsd: SIM_COST_USD[request.kind](request),
      ...("tempoBpm" in request.params && request.params.tempoBpm
        ? { tempoBpm: request.params.tempoBpm }
        : {}),
    };
  }

  private produce(request: MediaJobRequest, snapshot: ProjectSnapshot, jobId: JobId): Asset[] {
    const rate = snapshot.sequence.rate;
    const base = { status: "online" as const, derivedFromAssetId: null, tags: [] };
    switch (request.kind) {
      case "image.generate": {
        const [w, h] = {
          "16:9": [1920, 1080],
          "9:16": [1080, 1920],
          "1:1": [1080, 1080],
          "4:3": [1440, 1080],
          "21:9": [2520, 1080],
        }[request.params.aspectRatio] as [number, number];
        return Array.from({ length: request.params.count }, (_, i) => ({
          ...base,
          id: this.newAssetId(),
          name: `${request.params.prompt.slice(0, 40)}${request.params.count > 1 ? ` (${i + 1})` : ""}.png`,
          mediaType: "image" as const,
          origin: "generated" as const,
          duration: null,
          video: { width: w, height: h, rate },
          provenance: this.provenance(request, jobId),
        }));
      }
      case "video.generate": {
        const [w, h] = request.params.aspectRatio === "9:16" ? [1080, 1920] : [1920, 1080];
        return [
          {
            ...base,
            id: this.newAssetId(),
            name: `${request.params.prompt.slice(0, 40)}.mp4`,
            mediaType: "video" as const,
            origin: "generated" as const,
            duration: { value: Math.round((request.params.durationSeconds * rate.num) / rate.den), rate },
            video: { width: w, height: h, rate },
            provenance: this.provenance(request, jobId),
          },
        ];
      }
      case "music.generate": {
        const sampleRate = 48_000;
        return [
          {
            ...base,
            id: this.newAssetId(),
            name: `${request.params.mood ?? "Music"}: ${request.params.prompt.slice(0, 32)}.wav`,
            mediaType: "audio",
            origin: request.params.basedOnAssetId ? "processed" : "generated",
            derivedFromAssetId: (request.params.basedOnAssetId ?? null) as AssetId | null,
            duration: {
              value: Math.round((request.params.durationMs / 1000) * sampleRate),
              rate: { num: sampleRate, den: 1 },
            },
            audio: { sampleRate, channels: 2 },
            provenance: this.provenance(request, jobId),
          },
        ];
      }
      case "audio.cleanup": {
        const source = findAsset(snapshot, request.params.assetId);
        if (!source)
          throw new PortError(
            tantraError("ASSET_NOT_FOUND", `Asset ${request.params.assetId} does not exist.`),
          );
        // A cleaned copy of the audio; the original is never modified. Transcripts do not carry over.
        const { transcript: _transcript, ...rest } = structuredClone(source);
        return [
          {
            ...rest,
            id: this.newAssetId(),
            name: `${source.name.replace(/\.[a-z0-9]+$/i, "")} (cleaned).wav`,
            mediaType: "audio",
            origin: "processed",
            derivedFromAssetId: source.id,
            provenance: this.provenance(request, jobId),
          },
        ];
      }
      case "speech.transcribe": {
        const source = findAsset(snapshot, request.params.assetId);
        if (!source)
          throw new PortError(
            tantraError("ASSET_NOT_FOUND", `Asset ${request.params.assetId} does not exist.`),
          );
        const lengthSec = source.duration
          ? source.duration.value / (source.duration.rate.num / source.duration.rate.den)
          : 0;
        const segments = (
          this.options.transcripts?.[source.id] ?? [{ start: 0, end: lengthSec, text: "(simulated speech)" }]
        ).map((s) => {
          const startMs = Math.round(s.start * 1000);
          const endMs = Math.round(s.end * 1000);
          // Word times, when asked for: the segment's time shared evenly between its words.
          const said = s.text.split(/\s+/).filter(Boolean);
          const step = (endMs - startMs) / Math.max(1, said.length);
          const words = said.map((text, i) => ({
            startMs: Math.round(startMs + i * step),
            endMs: Math.round(startMs + (i + 1) * step),
            text,
          }));
          return { startMs, endMs, text: s.text, ...(request.params.wordTimestamps ? { words } : {}) };
        });
        return [
          {
            ...structuredClone(source),
            transcript: { status: "ready", language: request.params.language ?? "en", segments },
          },
        ];
      }
    }
  }

  private update(jobId: string, patch: Partial<MediaJobStatus>): void {
    const next = { ...this.jobs.get(jobId)!, ...patch, updatedAt: this.clock.isoNow() } as MediaJobStatus;
    this.jobs.set(jobId, next);
    this.emit(next);
  }

  private emit(status: MediaJobStatus): void {
    const event: MediaJobEvent = { type: "job.updated", status: structuredClone(status) };
    for (const listener of this.listeners) listener(event);
  }
}
