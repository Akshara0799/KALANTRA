import { readFile, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { tantraError } from "@kalantra/tantra-contracts";
import { PortError } from "@kalantra/tantra-core";
import { mapFetchError, mapHttpError, resolveVideoProvider, type ResolvedEngineContext } from "../types";

export interface VideoGenerateInput {
  prompt: string;
  aspectRatio?: "16:9" | "9:16";
  durationSeconds?: number;
  referenceAssetId?: string;
  audioAssetId?: string;
  /** When true and referenceAssetId is a video, extract its last frame, generate a continuation, and stitch both clips together. */
  extend?: boolean;
}

export interface GeneratedVideoOutput {
  filePath: string;
  provider: string;
  model: string;
}

/** How long one video generation may take: Omni answers when the clip is ready. */
const VIDEO_TIMEOUT_MS = 300_000;

/**
 * Text-to-video generation using Google Gemini Omni 1.2 Flash (Interactions API)
 * with automatic fallback to Veo if Omni is unavailable on the key.
 *
 * Request as documented for gemini-omni-1.2-flash (ai.google.dev/gemini-api/docs/omni,
 * read 24 Dec 2026): `response_format` carries the aspect ratio, the duration ("3s" to
 * "15s") and the resolution; the call answers with the finished interaction, whose
 * `steps[].content[]` holds the video. An answer that is still in progress is polled.
 */
export async function generateVideo(
  input: VideoGenerateInput,
  ctx: ResolvedEngineContext,
  jobId: string,
  signal: AbortSignal,
): Promise<GeneratedVideoOutput> {
  if ((ctx.videoProvider ?? resolveVideoProvider(ctx.keys)) === "fal" && ctx.keys.falApiKey) {
    return generateVideoWithFal(input, ctx, jobId, signal);
  }
  if (!ctx.keys.googleApiKey) {
    throw new PortError(
      tantraError(
        "TOOL_UNAVAILABLE",
        "FAL_KEY or GOOGLE_GENERATIVE_AI_API_KEY is required for video generation.",
      ),
    );
  }

  const model = "gemini-omni-1.2-flash";
  const baseUrl = "https://generativelanguage.googleapis.com/v1beta";
  const combinedSignal = AbortSignal.any([
    signal,
    AbortSignal.timeout(Math.max(ctx.requestTimeoutMs, VIDEO_TIMEOUT_MS)),
  ]);
  const promptText = [
    input.prompt,
    input.durationSeconds ? `Duration: ${input.durationSeconds} seconds.` : "",
    input.aspectRatio ? `Aspect ratio: ${input.aspectRatio}.` : "",
  ]
    .filter(Boolean)
    .join(" ");

  let interactionInput: unknown = promptText;
  if (input.referenceAssetId && ctx.resolveAssetPath) {
    const refPath = await ctx.resolveAssetPath(input.referenceAssetId);
    if (refPath) {
      const ext = extname(refPath).toLowerCase();
      const data = Buffer.from(await readFile(refPath)).toString("base64");
      if (ext === ".mp4" || ext === ".mov" || ext === ".webm" || ext === ".mkv") {
        const mime_type = ext === ".webm" ? "video/webm" : "video/mp4";
        interactionInput = [
          { type: "text", text: promptText },
          { type: "video", data, mime_type },
        ];
      } else {
        const mime_type =
          ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : ext === ".webp" ? "image/webp" : "image/png";
        interactionInput = [
          { type: "text", text: promptText },
          { type: "image", data, mime_type },
        ];
      }
    }
  }

  let startRes: Response | undefined;
  let lastFetchErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      startRes = await ctx.fetchImpl(
        `${baseUrl}/interactions?key=${encodeURIComponent(ctx.keys.googleApiKey)}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model,
            input: interactionInput,
            response_format: {
              type: "video",
              aspect_ratio: input.aspectRatio ?? "16:9",
              duration: `${Math.min(15, Math.max(3, Math.round(input.durationSeconds ?? 5)))}s`,
              resolution: "720p",
            },
          }),
          signal: combinedSignal,
        },
      );
      if (startRes.ok || (startRes.status !== 503 && startRes.status !== 504)) break;
    } catch (error) {
      lastFetchErr = error;
    }
    if (attempt < 2) await new Promise((r) => setTimeout(r, 1500));
  }
  if (!startRes) {
    throw mapFetchError("Google Gemini Omni", lastFetchErr);
  }

  if (!startRes.ok) {
    if (startRes.status === 404) {
      return generateWithVeo(input, ctx, jobId, combinedSignal);
    }
    throw mapHttpError("Google Gemini Omni", startRes.status, await startRes.text().catch(() => ""));
  }

  const started = (await startRes.json()) as OmniState & { id?: string };
  // The documented call answers with the finished interaction.
  const ready = await omniVideo(started, input, ctx, jobId, signal, combinedSignal, model);
  if (ready) return ready;
  if (!started.id) {
    throw new PortError(tantraError("JOB_FAILED", "Google Gemini Omni did not return an interaction id."));
  }

  const pollUrl = `${baseUrl}/interactions/${encodeURIComponent(started.id)}?key=${encodeURIComponent(ctx.keys.googleApiKey)}`;
  const deadline = Date.now() + 180_000;

  while (Date.now() < deadline) {
    if (signal.aborted) {
      throw new PortError(tantraError("PROVIDER_TIMEOUT", "Video generation cancelled."));
    }
    await new Promise((r) => setTimeout(r, 3_000));

    let pollRes: Response;
    try {
      pollRes = await ctx.fetchImpl(pollUrl, { signal: combinedSignal });
    } catch (error) {
      throw mapFetchError("Google Gemini Omni Poll", error);
    }
    if (!pollRes.ok) {
      throw mapHttpError("Google Gemini Omni Poll", pollRes.status, await pollRes.text().catch(() => ""));
    }

    const state = (await pollRes.json()) as OmniState;
    const video = await omniVideo(state, input, ctx, jobId, signal, combinedSignal, model);
    if (video) return video;
  }

  throw new PortError({
    ...tantraError("PROVIDER_TIMEOUT", "Google Gemini Omni video generation timed out."),
    retryable: true,
  });
}

interface OmniState {
  status?: string;
  error?: { message?: string; code?: string | number };
  steps?: Array<{
    type?: string;
    content?: Array<{ type?: string; mime_type?: string; data?: string; uri?: string }>;
  }>;
}

/**
 * The clip of a finished interaction, written to the output folder; undefined while it
 * is still in progress. A failed interaction throws with Google's own reason.
 */
async function omniVideo(
  state: OmniState,
  input: VideoGenerateInput,
  ctx: ResolvedEngineContext,
  jobId: string,
  signal: AbortSignal,
  combinedSignal: AbortSignal,
  model: string,
): Promise<GeneratedVideoOutput | undefined> {
  if (state.status === "failed") {
    const reason = state.error?.message ?? (state.error ? JSON.stringify(state.error) : "no reason given");
    throw new PortError(tantraError("JOB_FAILED", `Google Gemini Omni failed: ${reason}`));
  }
  if (state.status !== "completed") return undefined;
  const videoPart = state.steps
    ?.flatMap((s) => s.content ?? [])
    .find((c) => c.type === "video" || c.mime_type?.startsWith("video/"));
  const rawPath = join(ctx.outputDir, input.audioAssetId ? `${jobId}_raw.mp4` : `${jobId}.mp4`);
  if (videoPart?.data) {
    await writeFile(rawPath, Buffer.from(videoPart.data, "base64"));
  } else if (videoPart?.uri) {
    const key = encodeURIComponent(ctx.keys.googleApiKey ?? "");
    const dlUrl = videoPart.uri.includes("?") ? `${videoPart.uri}&key=${key}` : `${videoPart.uri}?key=${key}`;
    const dlRes = await ctx.fetchImpl(dlUrl, { signal: combinedSignal });
    if (!dlRes.ok) throw mapHttpError("Google Gemini Omni Download", dlRes.status, "");
    await writeFile(rawPath, new Uint8Array(await dlRes.arrayBuffer()));
  } else {
    throw new PortError(tantraError("JOB_FAILED", "Google Gemini Omni completed without video data."));
  }
  const filePath = await attachAudioIfRequested(rawPath, input.audioAssetId, ctx, jobId, signal);
  return { filePath, provider: "google", model };
}

async function generateWithVeo(
  input: VideoGenerateInput,
  ctx: ResolvedEngineContext,
  jobId: string,
  signal: AbortSignal,
): Promise<GeneratedVideoOutput> {
  const model = "veo-2.0-generate-001";
  // Veo makes 5 to 8 seconds: refuse other lengths instead of making a clip of the wrong length.
  const seconds = input.durationSeconds ?? 5;
  if (seconds < 5 || seconds > 8) {
    throw new PortError(
      tantraError(
        "TOOL_UNAVAILABLE",
        `Gemini Omni is not available on this key, and Veo makes only 5 to 8 second clips (asked: ${seconds} s).`,
      ),
    );
  }
  const baseUrl = "https://generativelanguage.googleapis.com/v1beta";
  const startUrl = `${baseUrl}/models/${model}:predictLongRunning?key=${encodeURIComponent(ctx.keys.googleApiKey!)}`;

  let startRes: Response;
  try {
    startRes = await ctx.fetchImpl(startUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        instances: [{ prompt: input.prompt }],
        parameters: {
          aspectRatio: input.aspectRatio ?? "16:9",
          durationSeconds: seconds,
        },
      }),
      signal,
    });
  } catch (error) {
    throw mapFetchError("Google Veo", error);
  }

  if (!startRes.ok) {
    throw mapHttpError("Google Veo", startRes.status, await startRes.text().catch(() => ""));
  }

  const op = (await startRes.json()) as { name?: string };
  if (!op.name) {
    throw new PortError(tantraError("JOB_FAILED", "Google Veo did not return an operation name."));
  }

  const pollUrl = `${baseUrl}/${op.name}?key=${encodeURIComponent(ctx.keys.googleApiKey!)}`;
  const deadline = Date.now() + 180_000;

  while (Date.now() < deadline) {
    if (signal.aborted) {
      throw new PortError(tantraError("PROVIDER_TIMEOUT", "Video generation cancelled."));
    }
    await new Promise((r) => setTimeout(r, 3_000));

    const pollRes = await ctx.fetchImpl(pollUrl, { signal });
    if (!pollRes.ok) {
      throw mapHttpError("Google Veo Poll", pollRes.status, await pollRes.text().catch(() => ""));
    }

    const state = (await pollRes.json()) as {
      done?: boolean;
      error?: { message?: string };
      response?: { generateVideoResponse?: { generatedSamples?: Array<{ video?: { uri?: string } }> } };
    };
    if (!state.done) continue;
    if (state.error)
      throw new PortError(tantraError("JOB_FAILED", state.error.message ?? "Google Veo failed."));

    const videoUri = state.response?.generateVideoResponse?.generatedSamples?.[0]?.video?.uri;
    if (!videoUri) throw new PortError(tantraError("JOB_FAILED", "Google Veo finished without a video URI."));

    const dlUrl = videoUri.includes("?")
      ? `${videoUri}&key=${encodeURIComponent(ctx.keys.googleApiKey!)}`
      : `${videoUri}?key=${encodeURIComponent(ctx.keys.googleApiKey!)}`;
    const dlRes = await ctx.fetchImpl(dlUrl, { signal });
    if (!dlRes.ok) throw mapHttpError("Google Veo Download", dlRes.status, "");

    const filePath = join(ctx.outputDir, `${jobId}.mp4`);
    await writeFile(filePath, new Uint8Array(await dlRes.arrayBuffer()));
    return { filePath, provider: "google", model };
  }

  throw new PortError({
    ...tantraError("PROVIDER_TIMEOUT", "Google Veo video generation timed out."),
    retryable: true,
  });
}

/** How long a fal.ai video may wait in its queue: a 10 s Kling clip can take over 5 minutes. */
const FAL_QUEUE_MS = 360_000;

/** Kling makes clips of these lengths only; another length is refused, not changed. */
export const KLING_DURATIONS = [5, 10] as const;

async function generateVideoWithFal(
  input: VideoGenerateInput,
  ctx: ResolvedEngineContext,
  jobId: string,
  signal: AbortSignal,
): Promise<GeneratedVideoOutput> {
  const seconds = input.durationSeconds ?? 5;
  if (!(KLING_DURATIONS as readonly number[]).includes(seconds)) {
    throw new PortError(
      tantraError(
        "INVALID_ARGUMENT",
        `fal.ai Kling makes 5 or 10 second clips, not ${seconds} s. Ask for 5 or 10 seconds.`,
      ),
    );
  }
  // One limit for the whole job (start, queue, download), as long as the queue may take.
  const combinedSignal = AbortSignal.any([
    signal,
    AbortSignal.timeout(Math.max(ctx.requestTimeoutMs, FAL_QUEUE_MS + 60_000)),
  ]);
  let refDataUri: string | undefined;
  let sourceVideoPath: string | undefined;
  if (input.referenceAssetId && ctx.resolveAssetPath) {
    const refPath = await ctx.resolveAssetPath(input.referenceAssetId);
    if (refPath) {
      const ext = extname(refPath).toLowerCase();
      if (ext === ".mp4" || ext === ".mov" || ext === ".webm" || ext === ".mkv") {
        sourceVideoPath = refPath;
        // Extract the exact final frame from the video so image-to-video continues from the true end without stepping back.
        const framePath = join(ctx.outputDir, `${jobId}_ref_frame.png`);
        await ctx.runFfmpeg(
          ["-y", "-sseof", "-0.2", "-i", refPath, "-q:v", "2", "-update", "1", framePath],
          combinedSignal,
        );
        const data = Buffer.from(await readFile(framePath)).toString("base64");
        refDataUri = `data:image/png;base64,${data}`;
      } else {
        const mimeType =
          ext === ".jpg" || ext === ".jpeg" ? "image/jpeg" : ext === ".webp" ? "image/webp" : "image/png";
        const data = Buffer.from(await readFile(refPath)).toString("base64");
        refDataUri = `data:${mimeType};base64,${data}`;
      }
    }
  }

  const model = refDataUri
    ? "fal-ai/kling-video/v2.1/master/image-to-video"
    : "fal-ai/kling-video/v2.1/master/text-to-video";
  const duration = String(input.durationSeconds ?? 5);

  let startRes: Response;
  try {
    startRes = await ctx.fetchImpl(`https://queue.fal.run/${model}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Key ${ctx.keys.falApiKey}`,
      },
      body: JSON.stringify({
        prompt: input.prompt,
        duration,
        aspect_ratio: input.aspectRatio ?? "16:9",
        ...(refDataUri ? { image_url: refDataUri } : {}),
      }),
      signal: combinedSignal,
    });
  } catch (error) {
    throw mapFetchError("fal.ai Video", error);
  }

  if (!startRes.ok) {
    throw mapHttpError("fal.ai Video", startRes.status, await startRes.text().catch(() => ""));
  }

  const queued = (await startRes.json()) as {
    status_url?: string;
    response_url?: string;
    video?: { url?: string };
  };

  let videoUrl = queued.video?.url;
  if (!videoUrl && queued.status_url && queued.response_url) {
    const deadline = Date.now() + FAL_QUEUE_MS;
    while (!videoUrl) {
      if (signal.aborted) {
        throw new PortError(tantraError("PROVIDER_TIMEOUT", "fal.ai Video generation cancelled."));
      }
      if (Date.now() >= deadline) {
        throw new PortError(tantraError("PROVIDER_TIMEOUT", "fal.ai Video did not finish within 6 minutes."));
      }
      await new Promise((r) => setTimeout(r, ctx.pollIntervalMs ?? 3_000));
      let statusRes: Response;
      try {
        statusRes = await ctx.fetchImpl(queued.status_url, {
          headers: { authorization: `Key ${ctx.keys.falApiKey}` },
          signal: combinedSignal,
        });
      } catch (error) {
        throw mapFetchError("fal.ai Video", error);
      }
      if (!statusRes.ok) {
        throw mapHttpError("fal.ai Video Poll", statusRes.status, await statusRes.text().catch(() => ""));
      }
      const st = (await statusRes.json()) as { status?: string; error?: string };
      if (st.status === "FAILED") {
        throw new PortError(tantraError("JOB_FAILED", st.error ?? "fal.ai Video generation failed."));
      }
      if (st.status === "COMPLETED") {
        let resultRes: Response;
        try {
          resultRes = await ctx.fetchImpl(queued.response_url, {
            headers: { authorization: `Key ${ctx.keys.falApiKey}` },
            signal: combinedSignal,
          });
        } catch (error) {
          throw mapFetchError("fal.ai Video", error);
        }
        if (!resultRes.ok) {
          throw mapHttpError("fal.ai Video Result", resultRes.status, await resultRes.text().catch(() => ""));
        }
        const resultJson = (await resultRes.json()) as { video?: { url?: string } };
        videoUrl = resultJson.video?.url;
        if (!videoUrl) break;
      }
    }
  }

  if (!videoUrl) {
    throw new PortError(tantraError("JOB_FAILED", "fal.ai Video finished without a video URL."));
  }

  let dlRes: Response;
  try {
    dlRes = await ctx.fetchImpl(videoUrl, { signal: combinedSignal });
  } catch (error) {
    throw mapFetchError("fal.ai Video", error);
  }
  if (!dlRes.ok) throw mapHttpError("fal.ai Video Download", dlRes.status, "");

  const rawPath = join(ctx.outputDir, `${jobId}_raw.mp4`);
  const filePath = join(ctx.outputDir, `${jobId}.mp4`);
  await writeFile(rawPath, new Uint8Array(await dlRes.arrayBuffer()));

  let baseVideoPath = rawPath;
  if (input.extend && sourceVideoPath) {
    const stitchedPath = join(ctx.outputDir, `${jobId}_extended.mp4`);
    const [w, h] = (input.aspectRatio ?? "16:9") === "9:16" ? [720, 1280] : [1280, 720];
    await ctx.runFfmpeg(
      [
        "-y",
        "-i",
        sourceVideoPath,
        "-i",
        rawPath,
        "-filter_complex",
        `[0:v]fps=24,scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1,setpts=PTS-STARTPTS[v0];[1:v]fps=24,trim=start_frame=1,setpts=PTS-STARTPTS,scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2,setsar=1[v1];[v0][v1]concat=n=2:v=1:a=0[v]`,
        "-map",
        "[v]",
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        "18",
        "-pix_fmt",
        "yuv420p",
        stitchedPath,
      ],
      combinedSignal,
    );
    baseVideoPath = stitchedPath;
  }

  if (input.audioAssetId && ctx.resolveAssetPath) {
    const audioPath = await ctx.resolveAssetPath(input.audioAssetId);
    if (audioPath) {
      await ctx.runFfmpeg(
        ["-y", "-i", baseVideoPath, "-i", audioPath, "-c:v", "copy", "-c:a", "aac", "-shortest", filePath],
        combinedSignal,
      );
      return { filePath, provider: "fal", model };
    }
  }

  await writeFile(filePath, await readFile(baseVideoPath));
  return { filePath, provider: "fal", model };
}

async function attachAudioIfRequested(
  rawVideoPath: string,
  audioAssetId: string | undefined,
  ctx: ResolvedEngineContext,
  jobId: string,
  signal: AbortSignal,
): Promise<string> {
  if (!audioAssetId || !ctx.resolveAssetPath) return rawVideoPath;
  const audioPath = await ctx.resolveAssetPath(audioAssetId);
  if (!audioPath) return rawVideoPath;

  const outPath = join(ctx.outputDir, `${jobId}.mp4`);
  await ctx.runFfmpeg(
    [
      "-stream_loop",
      "-1",
      "-i",
      rawVideoPath,
      "-i",
      audioPath,
      "-map",
      "0:v:0",
      "-map",
      "1:a:0",
      "-c:v",
      "libx264",
      "-c:a",
      "aac",
      "-shortest",
      outPath,
    ],
    signal,
  );
  return outPath;
}
