import { mkdir } from "node:fs/promises";
import {
  MediaJobRequestSchema,
  findAsset,
  isTerminalJobState,
  tantraError,
  type Asset,
  type AssetId,
  type JobId,
  type MediaJobEvent,
  type MediaJobRequest,
  type MediaJobStatus,
  type ProjectSnapshot,
  type Provenance,
} from "@kalantra/tantra-contracts";
import { PortError, systemClock, type Clock, type MediaToolsPort } from "@kalantra/tantra-core";
import { defaultRunFfmpeg } from "./ffmpeg";
import { cleanupAudio } from "./providers/audio-cleanup";
import { generateImages } from "./providers/image";
import { generateMusic } from "./providers/music";
import { transcribeAudio } from "./providers/transcribe";
import { generateVideo } from "./providers/video";
import {
  ENGINE_COST_USD,
  keysFromEnv,
  resolveVideoProvider,
  type MediaEngineOptions,
  type ResolvedEngineContext,
} from "./types";

/**
 * Person 3's production MediaToolsPort implementation backed by Gemini, OpenAI,
 * ElevenLabs, and FFmpeg.
 */
export class MediaEngine implements MediaToolsPort {
  private readonly jobs = new Map<string, MediaJobStatus>();
  private readonly byKey = new Map<string, string>();
  private readonly keyPayload = new Map<string, string>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly listeners = new Set<(event: MediaJobEvent) => void>();
  private readonly clock: Clock;
  private readonly ctx: ResolvedEngineContext;
  private jobCounter = 0;
  private assetCounter = 0;
  private readonly idPrefix: string;

  constructor(private readonly options: MediaEngineOptions) {
    this.clock = options.clock ?? systemClock;
    this.idPrefix = options.idPrefix ?? "";
    const keys = options.keys ?? keysFromEnv();
    this.ctx = {
      keys,
      outputDir: options.outputDir,
      fetchImpl: options.fetch ?? globalThis.fetch.bind(globalThis),
      runFfmpeg: options.runFfmpeg ?? defaultRunFfmpeg,
      requestTimeoutMs: options.requestTimeoutMs ?? 120_000,
      imageProvider:
        options.imageProvider ??
        (keys.googleApiKey ? "google" : keys.openaiApiKey ? "openai" : keys.falApiKey ? "fal" : "openai"),
      ...(resolveVideoProvider(keys, options.videoProvider)
        ? { videoProvider: resolveVideoProvider(keys, options.videoProvider)! }
        : {}),
      ...(options.pollIntervalMs !== undefined ? { pollIntervalMs: options.pollIntervalMs } : {}),
      transcribeProvider: options.transcribeProvider ?? "openai",
      ...(options.resolveAssetPath ? { resolveAssetPath: options.resolveAssetPath } : {}),
    };
  }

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

    const estimate = ENGINE_COST_USD[request.kind](request);
    if (request.maxCostUsd !== undefined && estimate > request.maxCostUsd) {
      throw new PortError(
        tantraError(
          "BUDGET_EXCEEDED",
          `Estimated $${estimate.toFixed(2)} is above the $${request.maxCostUsd.toFixed(2)} limit.`,
        ),
      );
    }

    const jobId = `job_eng_${this.idPrefix}${++this.jobCounter}` as JobId;
    const controller = new AbortController();
    this.controllers.set(jobId, controller);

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

    queueMicrotask(() => {
      void this.run(jobId, request, estimate, controller.signal);
    });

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
      this.controllers.get(jobId)?.abort();
      this.update(jobId, { state: "cancelled" });
    }
    return structuredClone(this.jobs.get(jobId)!);
  }

  subscribe(listener: (event: MediaJobEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // ------------------------------------------------------------ internals

  private async run(
    jobId: JobId,
    request: MediaJobRequest,
    costUsd: number,
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted || this.jobs.get(jobId)?.state === "cancelled") return;
    this.update(jobId, { state: "running", progress: 0.2 });

    try {
      await mkdir(this.ctx.outputDir, { recursive: true });
      const snapshot = await this.options.getSnapshot();
      const { assets, provenance } = await this.execute(jobId, request, snapshot, costUsd, signal);
      if (signal.aborted || this.jobs.get(jobId)?.state === "cancelled") return;

      for (const asset of assets) {
        this.options.registerAsset(asset);
      }
      this.update(jobId, {
        state: "succeeded",
        progress: 1,
        result: { assetIds: assets.map((a) => a.id), provenance },
      });
    } catch (error) {
      if (signal.aborted || this.jobs.get(jobId)?.state === "cancelled") return;
      this.update(jobId, {
        state: "failed",
        error: error instanceof PortError ? error.error : tantraError("JOB_FAILED", String(error)),
      });
    } finally {
      this.controllers.delete(jobId);
    }
  }

  private async execute(
    jobId: JobId,
    request: MediaJobRequest,
    snapshot: ProjectSnapshot,
    costUsd: number,
    signal: AbortSignal,
  ): Promise<{ assets: Asset[]; provenance: Provenance }> {
    const rate = snapshot.sequence.rate;
    const base = { status: "online" as const, derivedFromAssetId: null, tags: [] };

    switch (request.kind) {
      case "image.generate": {
        const outputs = await generateImages(request, this.ctx, jobId, signal);
        const first = outputs[0]!;
        const provenance = this.buildProvenance(request, jobId, first.provider, first.model, costUsd);
        const assets: Asset[] = outputs.map((out, i) => {
          const id = `asset_gen_${this.idPrefix}${++this.assetCounter}` as AssetId;
          this.options.onAssetFile?.(id, out.filePath);
          return {
            ...base,
            id,
            name: `${request.params.prompt.slice(0, 40)}${outputs.length > 1 ? ` (${i + 1})` : ""}.png`,
            mediaType: "image",
            origin: "generated",
            duration: null,
            video: { width: out.width, height: out.height, rate },
            provenance,
          };
        });
        return { assets, provenance };
      }

      case "video.generate": {
        const out = await generateVideo(
          {
            prompt: request.params.prompt,
            aspectRatio: request.params.aspectRatio,
            durationSeconds: request.params.durationSeconds,
            ...(request.params.referenceAssetId ? { referenceAssetId: request.params.referenceAssetId } : {}),
          },
          this.ctx,
          jobId,
          signal,
        );
        const provenance = this.buildProvenance(request, jobId, out.provider, out.model, costUsd);
        const id = `asset_gen_${this.idPrefix}${++this.assetCounter}` as AssetId;
        this.options.onAssetFile?.(id, out.filePath);
        const fps = rate.num / rate.den;
        const [width, height] = request.params.aspectRatio === "9:16" ? [720, 1280] : [1280, 720];
        const asset: Asset = {
          ...base,
          id,
          name: `${request.params.prompt.slice(0, 40)}.mp4`,
          mediaType: "video",
          origin: "generated",
          duration: { value: Math.round(request.params.durationSeconds * fps), rate },
          video: { width, height, rate },
          provenance,
          tags: ["generated-video"],
        };
        return { assets: [asset], provenance };
      }

      case "music.generate": {
        const out = await generateMusic(request, this.ctx, jobId, signal);
        const provenance = this.buildProvenance(request, jobId, out.provider, out.model, costUsd);
        const id = `asset_gen_${this.idPrefix}${++this.assetCounter}` as AssetId;
        this.options.onAssetFile?.(id, out.filePath);
        const asset: Asset = {
          ...base,
          id,
          name: `${request.params.mood ?? "Music"}: ${request.params.prompt.slice(0, 32)}.wav`,
          mediaType: "audio",
          origin: request.params.basedOnAssetId ? "processed" : "generated",
          derivedFromAssetId: (request.params.basedOnAssetId ?? null) as AssetId | null,
          duration: {
            value: out.durationSamples,
            rate: { num: out.sampleRate, den: 1 },
          },
          audio: { sampleRate: out.sampleRate, channels: out.channels },
          provenance,
        };
        return { assets: [asset], provenance };
      }

      case "audio.cleanup": {
        const source = findAsset(snapshot, request.params.assetId);
        if (!source) {
          throw new PortError(
            tantraError("ASSET_NOT_FOUND", `Asset ${request.params.assetId} does not exist.`),
          );
        }
        const out = await cleanupAudio(request, this.ctx, jobId, signal);
        const provenance = this.buildProvenance(request, jobId, out.provider, out.model, costUsd);
        const id = `asset_gen_${this.idPrefix}${++this.assetCounter}` as AssetId;
        this.options.onAssetFile?.(id, out.filePath);
        const { transcript: _transcript, ...rest } = structuredClone(source);
        const asset: Asset = {
          ...rest,
          id,
          name: `${source.name.replace(/\.[a-z0-9]+$/i, "")} (cleaned).wav`,
          mediaType: "audio",
          origin: "processed",
          derivedFromAssetId: source.id,
          provenance,
        };
        return { assets: [asset], provenance };
      }

      case "speech.transcribe": {
        const source = findAsset(snapshot, request.params.assetId);
        if (!source) {
          throw new PortError(
            tantraError("ASSET_NOT_FOUND", `Asset ${request.params.assetId} does not exist.`),
          );
        }
        const out = await transcribeAudio(request, this.ctx, signal);
        const provenance = this.buildProvenance(request, jobId, out.provider, out.model, costUsd);
        const updated: Asset = {
          ...structuredClone(source),
          transcript: {
            status: "ready",
            ...(out.language ? { language: out.language } : {}),
            segments: out.segments,
          },
        };
        return { assets: [updated], provenance };
      }
    }
  }

  private buildProvenance(
    request: MediaJobRequest,
    jobId: JobId,
    provider: string,
    model: string,
    costUsd: number,
  ): Provenance {
    const prompt = "prompt" in request.params ? request.params.prompt : undefined;
    const inputAssetIds = [
      ...("assetId" in request.params ? [request.params.assetId] : []),
      ...("basedOnAssetId" in request.params && request.params.basedOnAssetId
        ? [request.params.basedOnAssetId]
        : []),
      ...("referenceAssetId" in request.params && request.params.referenceAssetId
        ? [request.params.referenceAssetId]
        : []),
    ];
    return {
      provider,
      model,
      jobId,
      ...(prompt ? { prompt } : {}),
      inputAssetIds,
      createdAt: this.clock.isoNow(),
      costUsd,
      ...("tempoBpm" in request.params && request.params.tempoBpm
        ? { tempoBpm: request.params.tempoBpm }
        : {}),
    };
  }

  private update(jobId: JobId, patch: Partial<MediaJobStatus>): void {
    const current = this.jobs.get(jobId);
    if (!current || isTerminalJobState(current.state)) return;
    const next = { ...current, ...patch, updatedAt: this.clock.isoNow() } as MediaJobStatus;
    this.jobs.set(jobId, next);
    this.emit(next);
  }

  private emit(status: MediaJobStatus): void {
    const event: MediaJobEvent = { type: "job.updated", status: structuredClone(status) };
    for (const listener of [...this.listeners]) listener(event);
  }
}
