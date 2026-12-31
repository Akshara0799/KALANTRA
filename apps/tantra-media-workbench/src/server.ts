import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { streamSSE } from "hono/streaming";
import {
  MediaJobRequestSchema,
  type AssetId,
  type JobId,
  type MediaJobRequest,
  type ProjectSnapshot,
} from "@kalantra/tantra-contracts";
import { isPortError } from "@kalantra/tantra-core";
import { EditorSim } from "@kalantra/tantra-editor-sim";
import {
  MediaEngine,
  analyzeAudioFile,
  defaultRunFfmpeg,
  generateSpeechAudio,
  generateVideo,
  keysFromEnv,
  transformAudioFile,
} from "@kalantra/tantra-media-engine";
import { WORKBENCH_HTML } from "./ui";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = resolve(__dirname, "../../..");

function loadRootEnv(): void {
  const envPath = join(repoRoot, ".env");
  if (!existsSync(envPath)) return;
  const raw = readFileSync(envPath, "utf8");
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadRootEnv();

const dataDir = join(repoRoot, ".workbench-media");
mkdirSync(dataDir, { recursive: true });

const emptyProject: ProjectSnapshot = {
  schemaVersion: "0.1.0",
  capturedAt: new Date().toISOString(),
  revision: 0,
  project: { id: "proj_person3" as ProjectSnapshot["project"]["id"], name: "Kalantra Studio" },
  sequence: {
    id: "seq_main" as ProjectSnapshot["sequence"]["id"],
    name: "Main Sequence",
    rate: { num: 30, den: 1 },
    width: 1920,
    height: 1080,
    sampleRate: 48_000,
    durationFrames: 0,
    tracks: [
      {
        id: "V1" as ProjectSnapshot["sequence"]["tracks"][number]["id"],
        name: "V1",
        kind: "video",
        index: 0,
        locked: false,
        muted: false,
        hidden: false,
        clips: [],
      },
      {
        id: "A1" as ProjectSnapshot["sequence"]["tracks"][number]["id"],
        name: "A1",
        kind: "audio",
        index: 1,
        locked: false,
        muted: false,
        hidden: false,
        clips: [],
      },
    ],
  },
  assets: [],
  selection: { clipIds: [], trackIds: [], assetIds: [], inOut: null },
  playheadFrame: 0,
  capabilities: {
    tools: ["media.generate_image", "media.generate_music", "media.cleanup_audio", "speech.transcribe"],
  },
  recentActions: [],
};

const editor = new EditorSim({ initial: emptyProject });
const assetFiles = new Map<string, string>();
const jobProjects = new Map<string, string>();

const engine = new MediaEngine({
  outputDir: dataDir,
  keys: keysFromEnv(),
  registerAsset: (asset) => editor.registerAsset(asset),
  getSnapshot: () => editor.getSnapshot(),
  resolveAssetPath: async (id) => assetFiles.get(id),
  onAssetFile: (id, filePath) => assetFiles.set(id, filePath),
});

let uploadCounter = 0;

const app = new Hono();
// Only the workbench's own pages may call this server: it spends real API credits,
// and a permissive CORS policy would let any open website start paid jobs.
const port = Number(process.env.MEDIA_WORKBENCH_PORT ?? 8790);
const allowedOrigins = new Set(
  (
    process.env.MEDIA_WORKBENCH_ORIGINS ??
    `http://localhost:5174,http://127.0.0.1:5174,http://localhost:${port},http://127.0.0.1:${port}`
  )
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean),
);
app.use("*", async (c, next) => {
  const origin = c.req.header("origin");
  if (origin && !allowedOrigins.has(origin)) return c.json({ error: "Origin not allowed." }, 403);
  await next();
});
app.use("*", cors({ origin: (origin) => (allowedOrigins.has(origin) ? origin : null) }));

app.get("/", (c) => c.html(WORKBENCH_HTML));

app.get("/api/status", async (c) => {
  const keys = keysFromEnv();
  const snap = await editor.getSnapshot();
  return c.json({
    projectId: snap.project.id,
    keys: {
      google: Boolean(keys.googleApiKey),
      openai: Boolean(keys.openaiApiKey),
      elevenlabs: Boolean(keys.elevenlabsApiKey),
      kelados: Boolean(keys.keladosUrl || keys.keladosApiKey),
    },
    assets: snap.assets.map((a) => ({
      ...a,
      hasLocalFile: assetFiles.has(a.id),
      fileUrl: assetFiles.has(a.id) ? `/api/files/${encodeURIComponent(a.id)}` : null,
    })),
  });
});

app.post("/api/upload", async (c) => {
  const form = await c.req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) {
    return c.json({ error: { code: "INVALID_ARGUMENT", message: "Missing file field." } }, 400);
  }
  const id = `asset_up_${++uploadCounter}` as AssetId;
  const safeExt = extname(file.name) || ".bin";
  const dest = join(dataDir, `${id}${safeExt}`);
  await writeFile(dest, new Uint8Array(await file.arrayBuffer()));
  assetFiles.set(id, dest);

  const isAudio = file.type.startsWith("audio/");
  const isImage = file.type.startsWith("image/");
  const mediaType = isImage ? "image" : isAudio ? "audio" : "video";
  const snap = await editor.getSnapshot();

  editor.registerAsset({
    id,
    name: file.name,
    mediaType,
    origin: "imported",
    status: "online",
    derivedFromAssetId: null,
    duration: isImage ? null : { value: 480_000, rate: { num: 48_000, den: 1 } },
    ...(isImage ? {} : { audio: { sampleRate: 48_000, channels: 2 } }),
    tags: ["uploaded"],
  });

  return c.json({
    assetId: id,
    projectId: snap.project.id,
    name: file.name,
    mediaType,
    fileUrl: `/api/files/${encodeURIComponent(id)}`,
  });
});

app.post("/api/video", async (c) => {
  const body = (await c.req.json().catch(() => undefined)) as
    | {
        prompt?: string;
        aspectRatio?: "16:9" | "9:16";
        durationSeconds?: number;
        referenceAssetId?: string;
        audioAssetId?: string;
        extend?: boolean;
      }
    | undefined;
  const prompt = body?.prompt?.trim();
  if (!prompt || prompt.length < 3) {
    return c.json({ error: { code: "INVALID_ARGUMENT", message: "Prompt must be at least 3 chars." } }, 400);
  }
  const jobId = `vid_${Date.now()}`;
  try {
    const out = await generateVideo(
      {
        prompt,
        aspectRatio: body?.aspectRatio ?? "16:9",
        durationSeconds: body?.durationSeconds ?? 5,
        ...(body?.referenceAssetId ? { referenceAssetId: body.referenceAssetId } : {}),
        ...(body?.audioAssetId ? { audioAssetId: body.audioAssetId } : {}),
        ...(body?.extend ? { extend: true } : {}),
      },
      {
        keys: keysFromEnv(),
        outputDir: dataDir,
        fetchImpl: globalThis.fetch.bind(globalThis),
        runFfmpeg: defaultRunFfmpeg,
        requestTimeoutMs: 180_000,
        imageProvider: "google",
        transcribeProvider: "openai",
        resolveAssetPath: async (id) => assetFiles.get(id),
      },
      jobId,
      new AbortController().signal,
    );
    const id = `asset_vid_${++uploadCounter}` as AssetId;
    assetFiles.set(id, out.filePath);
    const snap = await editor.getSnapshot();
    const asset = {
      id,
      name: `${body?.extend ? "Extended: " : ""}${prompt.slice(0, 36)}.mp4`,
      mediaType: "video" as const,
      origin: "generated" as const,
      status: "online" as const,
      derivedFromAssetId: null,
      duration: { value: (body?.durationSeconds ?? 5) * 30, rate: { num: 30, den: 1 } },
      video: { width: 1280, height: 720, rate: { num: 30, den: 1 } },
      provenance: {
        provider: out.provider,
        model: out.model,
        prompt,
        inputAssetIds: [],
        createdAt: new Date().toISOString(),
      },
      tags: ["generated-video"],
    };
    editor.registerAsset(asset);
    return c.json({ asset, fileUrl: `/api/files/${encodeURIComponent(id)}`, projectId: snap.project.id });
  } catch (error) {
    const err = isPortError(error)
      ? error.error
      : { code: "JOB_FAILED", message: String(error), retryable: false };
    return c.json({ error: err }, 400);
  }
});

app.post("/api/tts", async (c) => {
  const body = (await c.req.json().catch(() => undefined)) as
    { text?: string; voiceName?: string; style?: string; provider?: "kelados" | "openai" } | undefined;
  const text = body?.text?.trim();
  if (!text) {
    return c.json({ error: { code: "INVALID_ARGUMENT", message: "Text is required." } }, 400);
  }
  try {
    const out = await generateSpeechAudio(
      { text, voiceName: body?.voiceName, style: body?.style, provider: body?.provider },
      {
        keys: keysFromEnv(),
        outputDir: dataDir,
        fetchImpl: globalThis.fetch.bind(globalThis),
        runFfmpeg: defaultRunFfmpeg,
        requestTimeoutMs: 60_000,
        imageProvider: "google",
        transcribeProvider: "openai",
      },
      `tts_${Date.now()}`,
      new AbortController().signal,
    );
    const id = `asset_tts_${++uploadCounter}` as AssetId;
    assetFiles.set(id, out.filePath);
    const asset = {
      id,
      name: `TTS: ${text.slice(0, 28)}.wav`,
      mediaType: "audio" as const,
      origin: "generated" as const,
      status: "online" as const,
      derivedFromAssetId: null,
      duration: { value: 240_000, rate: { num: 48_000, den: 1 } },
      audio: { sampleRate: 48_000, channels: 2 },
      provenance: {
        provider: out.provider,
        model: out.model,
        prompt: text,
        inputAssetIds: [],
        createdAt: new Date().toISOString(),
      },
      tags: ["tts"],
    };
    editor.registerAsset(asset);
    return c.json({ asset, fileUrl: `/api/files/${encodeURIComponent(id)}` });
  } catch (error) {
    const err = isPortError(error)
      ? error.error
      : { code: "JOB_FAILED", message: String(error), retryable: false };
    return c.json({ error: err }, 400);
  }
});

app.post("/api/audio-analyze", async (c) => {
  const body = (await c.req.json().catch(() => undefined)) as { assetId?: string } | undefined;
  const path = body?.assetId ? assetFiles.get(body.assetId) : undefined;
  if (!path) {
    return c.json({ error: { code: "ASSET_OFFLINE", message: "No local file for this asset." } }, 404);
  }
  try {
    return c.json(await analyzeAudioFile(path));
  } catch (error) {
    const err = isPortError(error)
      ? error.error
      : { code: "JOB_FAILED", message: String(error), retryable: false };
    return c.json({ error: err }, 400);
  }
});

app.post("/api/audio-transform", async (c) => {
  const body = (await c.req.json().catch(() => undefined)) as
    | {
        assetId?: string;
        pitchSemitones?: number;
        speed?: number;
        format?: "wav" | "mp3" | "flac";
        sampleRate?: 16000 | 44100 | 48000;
        channels?: 1 | 2;
        separation?: "none" | "center_vocals" | "sides_instrumental";
      }
    | undefined;
  if (!body?.assetId) {
    return c.json({ error: { code: "INVALID_ARGUMENT", message: "assetId is required." } }, 400);
  }
  try {
    const out = await transformAudioFile(
      {
        assetId: body.assetId,
        pitchSemitones: body.pitchSemitones,
        speed: body.speed,
        format: body.format,
        sampleRate: body.sampleRate,
        channels: body.channels,
        separation: body.separation,
      },
      {
        keys: keysFromEnv(),
        outputDir: dataDir,
        fetchImpl: globalThis.fetch.bind(globalThis),
        runFfmpeg: defaultRunFfmpeg,
        requestTimeoutMs: 60_000,
        imageProvider: "google",
        transcribeProvider: "openai",
        resolveAssetPath: async (id) => assetFiles.get(id),
      },
      `tx_${Date.now()}`,
      new AbortController().signal,
    );
    const id = `asset_tx_${++uploadCounter}` as AssetId;
    assetFiles.set(id, out.filePath);
    const asset = {
      id,
      name: `Transformed (${body.separation && body.separation !== "none" ? body.separation : out.format}).${out.format}`,
      mediaType: "audio" as const,
      origin: "processed" as const,
      status: "online" as const,
      derivedFromAssetId: body.assetId as AssetId,
      duration: { value: 240_000, rate: { num: 48_000, den: 1 } },
      audio: { sampleRate: body.sampleRate ?? 48_000, channels: body.channels ?? 2 },
      tags: ["transformed"],
    };
    editor.registerAsset(asset);
    return c.json({ asset, fileUrl: `/api/files/${encodeURIComponent(id)}` });
  } catch (error) {
    const err = isPortError(error)
      ? error.error
      : { code: "JOB_FAILED", message: String(error), retryable: false };
    return c.json({ error: err }, 400);
  }
});

app.get("/api/files/:assetId", async (c) => {
  const assetId = c.req.param("assetId");
  const path = assetFiles.get(assetId);
  if (!path || !existsSync(path)) {
    return c.text("File not found", 404);
  }
  const bytes = await readFile(path);
  const ext = extname(path).toLowerCase();
  const contentType =
    ext === ".png"
      ? "image/png"
      : ext === ".wav"
        ? "audio/wav"
        : ext === ".mp3"
          ? "audio/mpeg"
          : ext === ".mp4"
            ? "video/mp4"
            : "application/octet-stream";
  return new Response(bytes, { headers: { "content-type": contentType } });
});

app.post("/api/refine-prompt", async (c) => {
  const body = (await c.req.json().catch(() => undefined)) as
    { prompt?: string; kind?: "image" | "video" | "music" | "voice"; hasReference?: boolean } | undefined;
  const raw = body?.prompt?.trim();
  if (!raw || raw.length < 2) {
    return c.json({ error: { code: "INVALID_ARGUMENT", message: "Enter a short idea first." } }, 400);
  }
  const kind = body?.kind ?? "image";
  const hasRef = Boolean(body?.hasReference);
  const system = [
    `You are an expert AI media prompt engineer for ${kind} generation.`,
    "Rewrite the user's rough idea into one clean, vivid, ready-to-use prompt (40-90 words) with no markdown, no quotes, and no preamble.",
    hasRef
      ? "A reference photo/video is attached: explicitly preserve the subject's exact identity while matching natural outdoor/scene lighting, relaxed pose, and realistic scale so it does not look edited or pasted."
      : "Include natural lighting, composition, style, mood, and camera/audio details appropriate for the medium.",
  ].join(" ");

  const keys = keysFromEnv();
  if (keys.openaiApiKey) {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${keys.openaiApiKey}`,
      },
      body: JSON.stringify({
        model: "gpt-4o-mini",
        messages: [
          { role: "system", content: system },
          { role: "user", content: raw },
        ],
        max_tokens: 220,
        temperature: 0.7,
      }),
    });
    if (!res.ok) {
      return c.json({ error: { code: "JOB_FAILED", message: `OpenAI refine failed (${res.status})` } }, 400);
    }
    const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const refinedPrompt = json.choices?.[0]?.message?.content?.trim() ?? raw;
    return c.json({ refinedPrompt });
  }

  return c.json(
    {
      error: { code: "TOOL_UNAVAILABLE", message: "Set OPENAI_API_KEY in .env to use AI prompt refinement." },
    },
    400,
  );
});

// Person 4's exact MediaToolsPort HTTP contract:
app.post("/v1/jobs", async (c) => {
  const body = await c.req.json().catch(() => undefined);
  const parsed = MediaJobRequestSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      {
        error: {
          code: "INVALID_ARGUMENT",
          message: parsed.error.issues.map((i) => i.message).join("; "),
          retryable: false,
        },
      },
      400,
    );
  }
  try {
    const status = await engine.submit(parsed.data as MediaJobRequest);
    jobProjects.set(status.jobId, parsed.data.projectId);
    return c.json(status);
  } catch (error) {
    const err = isPortError(error)
      ? error.error
      : { code: "INTERNAL_ERROR", message: String(error), retryable: false };
    return c.json({ error: err }, 400);
  }
});

app.get("/v1/jobs/:jobId", async (c) => {
  try {
    return c.json(await engine.get(c.req.param("jobId") as JobId));
  } catch (error) {
    const err = isPortError(error)
      ? error.error
      : { code: "JOB_NOT_FOUND", message: String(error), retryable: false };
    return c.json({ error: err }, 404);
  }
});

app.get("/v1/projects/:projectId/jobs/events", (c) => {
  const projectId = c.req.param("projectId");
  return streamSSE(c, async (stream) => {
    const closed = new Promise<void>((resolve) => stream.onAbort(resolve));
    const unsubscribe = engine.subscribe((event) => {
      if (jobProjects.get(event.status.jobId) !== projectId) return;
      void stream.writeSSE({ event: "job.updated", data: JSON.stringify(event) }).catch(() => undefined);
    });
    try {
      await closed;
    } finally {
      unsubscribe();
    }
  });
});

serve({ fetch: app.fetch, port, hostname: "127.0.0.1" }, () => {
  console.log(`Person 3 Media Workbench running at http://localhost:${port}`);
});
