/**
 * Real media jobs (docs/tantra/INTEGRATION.md 3.0 and 3.2): Person 3's media engine
 * (`@kalantra/tantra-media-engine`) behind the job routes, one engine per project.
 *
 * The engine reads the project (source assets, the sequence's frame rate) and
 * writes its files on this machine, but the project lives in the editor. So the
 * client sends its snapshot before each job and fetches what a job made:
 *
 *   POST /v1/projects/:projectId/snapshot              ProjectSnapshot -> { ok: true }
 *   GET  /v1/projects/:projectId/assets/:assetId       -> Asset (made by a finished job)
 *   GET  /v1/projects/:projectId/assets/:assetId/file  -> the asset's file
 *   POST /v1/projects/:projectId/assets/:assetId/source  the file of a project asset (raw body),
 *        for jobs that read it (clean-up, transcription); the asset must be in the snapshot
 *
 * `createGateway({ media })` mounts these and `createJobRoutes(service.port)`
 * behind the gateway's access rules; backend-ts can mount both the same way, with
 * its own `authorize` (called with the project on every route here).
 * Errors: { error: TantraError }, as on the job routes.
 */
import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { extname, join } from "node:path";
import { Hono, type Context } from "hono";
import {
  ProjectSnapshotSchema,
  tantraError,
  type Asset,
  type JobId,
  type MediaJobEvent,
  type MediaJobKind,
  type MediaJobRequest,
  type MediaJobStatus,
  type ProjectSnapshot,
  type TantraError,
} from "@kalantra/tantra-contracts";
import { PortError, type MediaToolsPort } from "@kalantra/tantra-core";
import {
  MediaEngine,
  engineCostUsd,
  keysFromEnv,
  resolveVideoProvider,
  type MediaEngineKeys,
  type MediaEngineOptions,
  type VideoProvider,
} from "@kalantra/tantra-media-engine";
import type { Authorize } from "./hooks";

/** Largest project snapshot accepted, in bytes. */
export const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
/** Largest source file accepted for clean-up or transcription, in bytes (default). */
export const MAX_SOURCE_BYTES = 2 * 1024 * 1024 * 1024;
/** Projects kept at once; the least recently used is dropped beyond it. */
const MAX_PROJECTS = 32;

export type EngineFactory = (options: MediaEngineOptions) => MediaToolsPort;

export interface MediaServiceOptions {
  /** Where the engine writes files; each project gets a folder in it. */
  outputDir: string;
  /** The engine's own settings (keys, providers, timeouts); per-project fields are filled in. */
  engine?: Omit<
    MediaEngineOptions,
    "outputDir" | "registerAsset" | "getSnapshot" | "onAssetFile" | "idPrefix"
  >;
  /** Builds one project's engine. Default: Person 3's MediaEngine (tests pass a fake). */
  createEngine?: EngineFactory;
  /** Session and project check, as on the job routes. Without it, mount behind the gateway's access rules. */
  authorize?: Authorize;
  /** Largest source upload, in bytes. Default MAX_SOURCE_BYTES. */
  maxSourceBytes?: number;
  /**
   * Whether FFmpeg runs on this machine (`ffmpegAvailable`). When false, jobs that need it
   * are refused before any provider is called, so nothing is paid for a file that
   * cannot be finished. Default true.
   */
  ffmpeg?: boolean;
}

/** Jobs whose output Person 3's engine finishes with FFmpeg (music to WAV, audio extraction, video). */
export const FFMPEG_KINDS: readonly MediaJobKind[] = [
  "music.generate",
  "video.generate",
  "audio.cleanup",
  "speech.transcribe",
];

/** Runs FFmpeg at `path` with the engine's arguments (the engine's own runner only finds it on PATH). */
export function ffmpegRunner(path: string): (args: string[], signal?: AbortSignal) => Promise<void> {
  return (args, signal) =>
    new Promise((resolve, reject) => {
      execFile(
        path,
        ["-y", "-hide_banner", "-loglevel", "error", ...args],
        signal ? { signal } : {},
        (error) => {
          if (!error) return resolve();
          reject(
            new PortError(
              error.name === "AbortError"
                ? tantraError("PROVIDER_TIMEOUT", "FFmpeg processing was aborted.")
                : tantraError("JOB_FAILED", `FFmpeg failed: ${error.message}`),
            ),
          );
        },
      );
    });
}

/** Whether FFmpeg at `path` runs (`ffmpeg -version`). */
export function ffmpegAvailable(path: string): Promise<boolean> {
  return new Promise((resolve) =>
    execFile(path, ["-version"], { timeout: 10_000 }, (error) => resolve(!error)),
  );
}

export interface MediaService {
  /** The jobs of every project, for `createJobRoutes`. */
  port: MediaToolsPort;
  /** Snapshot, asset and file routes. */
  routes: Hono;
  /**
   * The server's own cost for a request, with the providers this service uses (fal.ai video
   * costs four times Gemini Omni): checked against each job's limit.
   */
  estimateCostUsd(request: MediaJobRequest): number;
}

interface Project {
  snapshot: ProjectSnapshot | undefined;
  engine: MediaToolsPort;
  assets: Map<string, Asset>;
  files: Map<string, string>;
  /** Uploaded source files by asset id (clean-up, transcription). */
  sources: Map<string, string>;
  folder: string;
}

const MIME: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".webm": "video/webm",
  ".flac": "audio/flac",
  ".ogg": "audio/ogg",
};

/** File extensions for uploads that do not name the file. */
const EXTENSION_OF: Record<string, string> = Object.fromEntries(
  Object.entries(MIME).map(([ext, mime]) => [mime, ext]),
);

const HTTP_STATUS: Partial<Record<TantraError["code"], 400 | 403 | 404 | 413>> = {
  INVALID_ARGUMENT: 400,
  PERMISSION_DENIED: 403,
  ASSET_NOT_FOUND: 404,
  JOB_NOT_FOUND: 404,
};
const fail = (c: Context, error: TantraError) => c.json({ error }, HTTP_STATUS[error.code] ?? 500);

/**
 * `TANTRA_MEDIA=engine` turns real media jobs on (default off: the panel simulates media).
 * Keys: `TANTRA_MEDIA_GOOGLE_API_KEY` (a paid Gemini key for images and music; else
 * `GOOGLE_GENERATIVE_AI_API_KEY`), `OPENAI_API_KEY`, `ELEVENLABS_API_KEY`.
 * Files go to `TANTRA_MEDIA_DIR`, else `defaultDir`. `TANTRA_FFMPEG`: the FFmpeg program
 * (default `ffmpeg` on PATH), needed for music, video, clean-up and transcription.
 * `TANTRA_MEDIA_IMAGE_PROVIDER`: google, openai or fal for images (default: Google when its key is set).
 * `FAL_KEY`: fal.ai, for Flux images and Kling video. `TANTRA_MEDIA_VIDEO_PROVIDER`: google or fal
 * (default: Google when its key is set, else fal.ai).
 */
export function mediaConfigFromEnv(
  env: Record<string, string | undefined>,
  defaultDir: string,
):
  | {
      outputDir: string;
      keys: MediaEngineKeys;
      ffmpeg: string;
      imageProvider?: "google" | "openai" | "fal";
      videoProvider?: VideoProvider;
    }
  | undefined {
  const mode = env.TANTRA_MEDIA ?? "";
  if (mode === "" || mode === "off") return undefined;
  if (mode !== "engine") throw new Error(`TANTRA_MEDIA must be engine or off, not "${mode}".`);
  const google = env.TANTRA_MEDIA_GOOGLE_API_KEY || env.GOOGLE_GENERATIVE_AI_API_KEY;
  const fal = env.FAL_KEY || env.FAL_API_KEY;
  const keys: MediaEngineKeys = {
    ...(google ? { googleApiKey: google } : {}),
    ...(env.OPENAI_API_KEY ? { openaiApiKey: env.OPENAI_API_KEY } : {}),
    ...(env.ELEVENLABS_API_KEY ? { elevenlabsApiKey: env.ELEVENLABS_API_KEY } : {}),
    ...(fal ? { falApiKey: fal } : {}),
  };
  if (Object.keys(keys).length === 0)
    throw new Error(
      "TANTRA_MEDIA=engine needs a media key (FAL_KEY, TANTRA_MEDIA_GOOGLE_API_KEY, OPENAI_API_KEY or ELEVENLABS_API_KEY).",
    );
  const image = env.TANTRA_MEDIA_IMAGE_PROVIDER ?? "";
  if (image !== "" && image !== "google" && image !== "openai" && image !== "fal")
    throw new Error(`TANTRA_MEDIA_IMAGE_PROVIDER must be google, openai, or fal, not "${image}".`);
  const video = env.TANTRA_MEDIA_VIDEO_PROVIDER ?? "";
  if (video !== "" && video !== "google" && video !== "fal")
    throw new Error(`TANTRA_MEDIA_VIDEO_PROVIDER must be google or fal, not "${video}".`);
  if (video === "fal" && !keys.falApiKey) throw new Error("TANTRA_MEDIA_VIDEO_PROVIDER=fal needs FAL_KEY.");
  if (video === "google" && !keys.googleApiKey)
    throw new Error("TANTRA_MEDIA_VIDEO_PROVIDER=google needs a Google key.");
  const videoProvider = resolveVideoProvider(keys, video === "" ? undefined : video);
  return {
    outputDir: env.TANTRA_MEDIA_DIR || defaultDir,
    keys,
    ffmpeg: env.TANTRA_FFMPEG || "ffmpeg",
    ...(image ? { imageProvider: image } : {}),
    ...(videoProvider ? { videoProvider } : {}),
  };
}

export function createMediaService(options: MediaServiceOptions): MediaService {
  const createEngine: EngineFactory = options.createEngine ?? ((o) => new MediaEngine(o));
  const projects = new Map<string, Project>();
  const ownerOf = new Map<string, MediaToolsPort>();
  const listeners = new Set<(event: MediaJobEvent) => void>();
  // Ids count from 1 in every engine: a prefix per gateway run and per project keeps
  // them unique, so an editor that outlives a gateway restart never sees an id twice.
  const run = randomBytes(4).toString("hex");
  let engines = 0;

  const project = (projectId: string): Project => {
    const known = projects.get(projectId);
    if (known) {
      projects.delete(projectId); // most recently used last
      projects.set(projectId, known);
      return known;
    }
    if (projects.size >= MAX_PROJECTS) {
      const oldest = projects.keys().next().value;
      if (oldest !== undefined) projects.delete(oldest);
    }
    const folder = createHash("sha256").update(projectId).digest("hex").slice(0, 16);
    const p: Project = {
      snapshot: undefined,
      engine: undefined as unknown as MediaToolsPort,
      assets: new Map(),
      files: new Map(),
      sources: new Map(),
      folder: join(options.outputDir, folder),
    };
    p.engine = createEngine({
      ...options.engine,
      outputDir: p.folder,
      resolveAssetPath: async (assetId) => p.sources.get(assetId),
      idPrefix: `${run}${++engines}_`,
      getSnapshot: async () => {
        if (!p.snapshot)
          throw new PortError(
            tantraError("INVALID_ARGUMENT", "Send the project snapshot before submitting a job."),
          );
        return p.snapshot;
      },
      registerAsset: (asset) => p.assets.set(asset.id, structuredClone(asset)),
      onAssetFile: (assetId, filePath) => p.files.set(assetId, filePath),
    });
    p.engine.subscribe((event) => {
      for (const listener of [...listeners]) listener(event);
    });
    projects.set(projectId, p);
    return p;
  };

  const owner = (jobId: JobId): MediaToolsPort => {
    const engine = ownerOf.get(jobId);
    if (!engine) throw new PortError(tantraError("JOB_NOT_FOUND", `Job ${jobId} does not exist.`));
    return engine;
  };

  const port: MediaToolsPort = {
    async submit(request: MediaJobRequest): Promise<MediaJobStatus> {
      if (options.ffmpeg === false && FFMPEG_KINDS.includes(request.kind))
        throw new PortError(
          tantraError(
            "TOOL_UNAVAILABLE",
            `The media server cannot make ${request.kind} jobs: FFmpeg is not installed there (set TANTRA_FFMPEG to its path).`,
          ),
        );
      const engine = project(request.projectId).engine;
      const status = await engine.submit(request);
      ownerOf.set(status.jobId, engine);
      return status;
    },
    get: (jobId) => owner(jobId).get(jobId),
    cancel: (jobId) => owner(jobId).cancel(jobId),
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  const routes = new Hono();
  const allowed = async (c: Context, projectId: string) =>
    !options.authorize || (await options.authorize(c.req.raw, { projectId })) !== null;
  const refused = (c: Context) =>
    c.json({ error: tantraError("PERMISSION_DENIED", "Sign in to use media jobs.") }, 401);

  routes.post("/v1/projects/:projectId/snapshot", async (c) => {
    const projectId = c.req.param("projectId");
    if (!(await allowed(c, projectId))) return refused(c);
    const parsed = ProjectSnapshotSchema.safeParse(await c.req.json().catch(() => undefined));
    if (!parsed.success)
      return fail(
        c,
        tantraError(
          "INVALID_ARGUMENT",
          `Invalid project snapshot: ${parsed.error.issues[0]?.message ?? "unreadable"}`,
        ),
      );
    if (parsed.data.project.id !== projectId)
      return fail(c, tantraError("INVALID_ARGUMENT", "The snapshot is of another project."));
    project(projectId).snapshot = parsed.data;
    return c.json({ ok: true });
  });

  routes.post("/v1/projects/:projectId/assets/:assetId/source", async (c) => {
    const projectId = c.req.param("projectId");
    if (!(await allowed(c, projectId))) return refused(c);
    const assetId = c.req.param("assetId");
    const p = projects.get(projectId);
    if (!p?.snapshot?.assets.some((a) => a.id === assetId))
      return fail(c, tantraError("ASSET_NOT_FOUND", `Asset ${assetId} is not in this project's snapshot.`));
    const body = c.req.raw.body;
    if (!body) return fail(c, tantraError("INVALID_ARGUMENT", "The request has no file."));
    const given = extname(c.req.header("x-file-name") ?? "").toLowerCase();
    const ext = /^\.[a-z0-9]{1,5}$/.test(given)
      ? given
      : (EXTENSION_OF[c.req.header("content-type") ?? ""] ?? ".bin");
    const sources = join(p.folder, "sources");
    const file = join(sources, `${createHash("sha256").update(assetId).digest("hex").slice(0, 16)}${ext}`);
    const limit = options.maxSourceBytes ?? MAX_SOURCE_BYTES;
    let bytes = 0;
    const counted = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        bytes += chunk.length;
        done(bytes > limit ? new Error("TOO_LARGE") : null, chunk);
      },
    });
    try {
      await mkdir(sources, { recursive: true });
      await pipeline(Readable.fromWeb(body as never), counted, createWriteStream(file));
    } catch (error) {
      await rm(file, { force: true });
      if (error instanceof Error && error.message === "TOO_LARGE")
        return c.json(
          { error: tantraError("INVALID_ARGUMENT", `The file is larger than ${limit} bytes.`) },
          413,
        );
      return fail(c, tantraError("INTERNAL_ERROR", "The file could not be stored."));
    }
    p.sources.set(assetId, file);
    return c.json({ ok: true, bytes });
  });

  const madeAsset = (c: Context): { asset: Asset; file: string | undefined } | TantraError => {
    const p = projects.get(c.req.param("projectId") ?? "");
    const assetId = c.req.param("assetId") ?? "";
    const asset = p?.assets.get(assetId);
    if (!p || !asset) return tantraError("ASSET_NOT_FOUND", `No job made asset ${assetId} in this project.`);
    return { asset, file: p.files.get(assetId) };
  };

  routes.get("/v1/projects/:projectId/assets/:assetId", async (c) => {
    if (!(await allowed(c, c.req.param("projectId")))) return refused(c);
    const found = madeAsset(c);
    return "code" in found ? fail(c, found) : c.json(found.asset);
  });

  routes.get("/v1/projects/:projectId/assets/:assetId/file", async (c) => {
    if (!(await allowed(c, c.req.param("projectId")))) return refused(c);
    const found = madeAsset(c);
    if ("code" in found) return fail(c, found);
    if (!found.file)
      return fail(c, tantraError("ASSET_NOT_FOUND", `Asset ${found.asset.id} has no file of its own.`));
    try {
      const bytes = await readFile(found.file);
      return c.body(bytes, 200, {
        "content-type": MIME[extname(found.file).toLowerCase()] ?? "application/octet-stream",
      });
    } catch {
      return fail(c, tantraError("ASSET_NOT_FOUND", `The file of asset ${found.asset.id} is gone.`));
    }
  });

  // The engine reads the environment when it is given no keys; price with the same keys.
  const keys = options.engine?.keys ?? keysFromEnv();
  const video = resolveVideoProvider(keys, options.engine?.videoProvider);
  return {
    port,
    routes,
    estimateCostUsd: (request) => engineCostUsd(request, video ? { video } : {}),
  };
}
