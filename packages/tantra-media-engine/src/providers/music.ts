import { readFile, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { tantraError, type MediaJobRequest } from "@kalantra/tantra-contracts";
import { PortError } from "@kalantra/tantra-core";
import { mapFetchError, mapHttpError, type ResolvedEngineContext } from "../types";

export interface GeneratedMusicOutput {
  filePath: string;
  sampleRate: number;
  channels: number;
  durationSamples: number;
  provider: string;
  model: string;
}

const SAMPLE_RATE = 48_000;
const CHANNELS = 2;

/**
 * Generates music via ElevenLabs (when an sk_ key is present) or Google Lyria 3.5,
 * and normalizes to a 48kHz stereo WAV trimmed/looped to the exact requested duration
 * (within the +/- 0.5s contract).
 */
export async function generateMusic(
  request: Extract<MediaJobRequest, { kind: "music.generate" }>,
  ctx: ResolvedEngineContext,
  jobId: string,
  signal: AbortSignal,
): Promise<GeneratedMusicOutput> {
  const { prompt, durationMs, mood, genre, tempoBpm, instrumentalOnly } = request.params;
  const descriptors = [
    prompt,
    mood ? `Mood: ${mood}` : "",
    genre ? `Genre: ${genre}` : "",
    tempoBpm ? `Tempo: ${tempoBpm} BPM` : "",
    instrumentalOnly ? "Instrumental only, no vocals" : "",
  ]
    .filter(Boolean)
    .join(". ");

  const durationSec = durationMs / 1000;
  const rawPath = join(ctx.outputDir, `${jobId}_raw.mp3`);
  const wavPath = join(ctx.outputDir, `${jobId}.wav`);

  const hasValidElevenKey = Boolean(
    ctx.keys.elevenlabsApiKey &&
    (ctx.keys.elevenlabsApiKey.startsWith("sk_") || ctx.keys.elevenlabsApiKey.startsWith("test-")),
  );

  let provider: string;
  let model: string;

  if (hasValidElevenKey) {
    provider = "elevenlabs";
    model = "eleven_music_v1";
    const combinedSignal = AbortSignal.any([signal, AbortSignal.timeout(ctx.requestTimeoutMs)]);
    let response: Response;
    try {
      response = await ctx.fetchImpl("https://api.elevenlabs.io/v1/sound-generation", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "xi-api-key": ctx.keys.elevenlabsApiKey!,
        },
        body: JSON.stringify({
          text: descriptors,
          duration_seconds: Math.min(22, Math.max(0.5, durationSec)),
          prompt_influence: 0.4,
        }),
        signal: combinedSignal,
      });
    } catch (error) {
      throw mapFetchError("ElevenLabs Music", error);
    }
    if (!response.ok) {
      throw mapHttpError("ElevenLabs Music", response.status, await response.text().catch(() => ""));
    }
    await writeFile(rawPath, new Uint8Array(await response.arrayBuffer()));
  } else if (ctx.keys.googleApiKey) {
    provider = "google";
    model = "lyria-3.5";
    const combinedSignal = AbortSignal.any([signal, AbortSignal.timeout(ctx.requestTimeoutMs)]);
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(ctx.keys.googleApiKey)}`;
    const parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }> = [
      { text: descriptors },
    ];
    if (request.params.basedOnAssetId && ctx.resolveAssetPath) {
      const basePath = await ctx.resolveAssetPath(request.params.basedOnAssetId);
      if (basePath) {
        const ext = extname(basePath).toLowerCase();
        const mimeType = ext === ".mp3" ? "audio/mpeg" : "audio/wav";
        parts.push({
          inlineData: { mimeType, data: Buffer.from(await readFile(basePath)).toString("base64") },
        });
      }
    }
    let response: Response;
    try {
      response = await ctx.fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          contents: [{ parts }],
        }),
        signal: combinedSignal,
      });
    } catch (error) {
      throw mapFetchError("Google Lyria", error);
    }
    if (!response.ok) {
      throw mapHttpError("Google Lyria", response.status, await response.text().catch(() => ""));
    }
    const json = (await response.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ inlineData?: { data?: string; mimeType?: string } }> };
      }>;
    };
    const audioB64 = json.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData?.data;
    if (!audioB64) {
      throw new PortError(tantraError("JOB_FAILED", "Google Lyria returned no audio data."));
    }
    await writeFile(rawPath, Buffer.from(audioB64, "base64"));
  } else {
    throw new PortError(
      tantraError(
        "TOOL_UNAVAILABLE",
        "No music generation API key configured (set GOOGLE_GENERATIVE_AI_API_KEY or a valid sk_ ELEVENLABS_API_KEY).",
      ),
    );
  }

  // Normalize to 48kHz stereo WAV and loop/trim to the exact requested durationSec
  await ctx.runFfmpeg(
    [
      "-stream_loop",
      "-1",
      "-i",
      rawPath,
      "-t",
      durationSec.toFixed(3),
      "-ar",
      String(SAMPLE_RATE),
      "-ac",
      String(CHANNELS),
      "-c:a",
      "pcm_s16le",
      wavPath,
    ],
    signal,
  );

  return {
    filePath: wavPath,
    sampleRate: SAMPLE_RATE,
    channels: CHANNELS,
    durationSamples: Math.round(durationSec * SAMPLE_RATE),
    provider,
    model,
  };
}
