import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tantraError } from "@kalantra/tantra-contracts";
import { PortError } from "@kalantra/tantra-core";
import { mapFetchError, mapHttpError, type ResolvedEngineContext } from "../types";

export interface TtsInput {
  text: string;
  voiceName?: string;
  style?: string;
  provider?: "kelados" | "openai" | "google";
}

export interface TtsOutput {
  filePath: string;
  provider: string;
  model: string;
}

/**
 * Generates spoken voice-over audio using Kelados (free/local OpenAI-compatible
 * TTS server), OpenAI TTS, or Google Gemini TTS, converted to 48kHz stereo WAV.
 */
export async function generateSpeechAudio(
  input: TtsInput,
  ctx: ResolvedEngineContext,
  jobId: string,
  signal: AbortSignal,
): Promise<TtsOutput> {
  if (input.provider === "openai" && ctx.keys.openaiApiKey) {
    return generateWithOpenAI(input, ctx, jobId, signal);
  }
  if (input.provider === "kelados" && (ctx.keys.keladosUrl || ctx.keys.keladosApiKey)) {
    return generateWithKelados(input, ctx, jobId, signal);
  }
  if (ctx.keys.keladosUrl || ctx.keys.keladosApiKey) {
    return generateWithKelados(input, ctx, jobId, signal);
  }
  if (ctx.keys.openaiApiKey) {
    return generateWithOpenAI(input, ctx, jobId, signal);
  }
  if (ctx.keys.googleApiKey) {
    return generateWithGoogle(input, ctx, jobId, signal);
  }
  throw new PortError(
    tantraError(
      "TOOL_UNAVAILABLE",
      "No TTS provider configured (set KELADOS_URL / KELADOS_API_KEY, OPENAI_API_KEY, or GOOGLE_GENERATIVE_AI_API_KEY).",
    ),
  );
}

async function generateWithKelados(
  input: TtsInput,
  ctx: ResolvedEngineContext,
  jobId: string,
  signal: AbortSignal,
): Promise<TtsOutput> {
  const baseUrl = (ctx.keys.keladosUrl ?? "http://127.0.0.1:8880").replace(/\/$/, "");
  const model = "kokoro-82m";
  const combinedSignal = AbortSignal.any([signal, AbortSignal.timeout(ctx.requestTimeoutMs)]);
  let response: Response;
  try {
    response = await ctx.fetchImpl(`${baseUrl}/v1/audio/speech`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(ctx.keys.keladosApiKey ? { authorization: `Bearer ${ctx.keys.keladosApiKey}` } : {}),
      },
      body: JSON.stringify({
        model: "tts-1",
        voice: input.voiceName || "af_heart",
        input: input.text,
      }),
      signal: combinedSignal,
    });
  } catch (error) {
    throw mapFetchError("Kelados TTS", error);
  }
  if (!response.ok) {
    throw mapHttpError("Kelados TTS", response.status, await response.text().catch(() => ""));
  }
  const rawPath = join(ctx.outputDir, `${jobId}_kelados.wav`);
  const wavPath = join(ctx.outputDir, `${jobId}_tts.wav`);
  await writeFile(rawPath, new Uint8Array(await response.arrayBuffer()));
  await ctx.runFfmpeg(["-i", rawPath, "-ar", "48000", "-ac", "2", wavPath], signal);
  return { filePath: wavPath, provider: "kelados", model };
}

async function generateWithOpenAI(
  input: TtsInput,
  ctx: ResolvedEngineContext,
  jobId: string,
  signal: AbortSignal,
): Promise<TtsOutput> {
  const model = "tts-1";
  const combinedSignal = AbortSignal.any([signal, AbortSignal.timeout(ctx.requestTimeoutMs)]);
  let response: Response;
  try {
    response = await ctx.fetchImpl("https://api.openai.com/v1/audio/speech", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${ctx.keys.openaiApiKey}`,
      },
      body: JSON.stringify({
        model,
        voice: input.voiceName || "alloy",
        input: input.text,
        response_format: "wav",
      }),
      signal: combinedSignal,
    });
  } catch (error) {
    throw mapFetchError("OpenAI TTS", error);
  }
  if (!response.ok) {
    throw mapHttpError("OpenAI TTS", response.status, await response.text().catch(() => ""));
  }
  const rawPath = join(ctx.outputDir, `${jobId}_oai.wav`);
  const wavPath = join(ctx.outputDir, `${jobId}_tts.wav`);
  await writeFile(rawPath, new Uint8Array(await response.arrayBuffer()));
  await ctx.runFfmpeg(["-i", rawPath, "-ar", "48000", "-ac", "2", wavPath], signal);
  return { filePath: wavPath, provider: "openai", model };
}

async function generateWithGoogle(
  input: TtsInput,
  ctx: ResolvedEngineContext,
  jobId: string,
  signal: AbortSignal,
): Promise<TtsOutput> {
  const model = "gemini-2.5-flash-preview-tts";
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(ctx.keys.googleApiKey!)}`;
  const promptText = input.style ? `Speak in a ${input.style} tone: ${input.text}` : input.text;
  const combinedSignal = AbortSignal.any([signal, AbortSignal.timeout(ctx.requestTimeoutMs)]);

  let response: Response;
  try {
    response = await ctx.fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: promptText }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: input.voiceName || "Kore" },
            },
          },
        },
      }),
      signal: combinedSignal,
    });
  } catch (error) {
    throw mapFetchError("Google Gemini TTS", error);
  }

  if (!response.ok) {
    throw mapHttpError("Google Gemini TTS", response.status, await response.text().catch(() => ""));
  }

  const json = (await response.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ inlineData?: { data?: string; mimeType?: string } }> };
    }>;
  };
  const part = json.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
  if (!part?.data) {
    throw new PortError(tantraError("JOB_FAILED", "Google Gemini TTS returned no audio data."));
  }

  const rawPcm = join(ctx.outputDir, `${jobId}_raw.pcm`);
  const wavPath = join(ctx.outputDir, `${jobId}_tts.wav`);
  await writeFile(rawPcm, Buffer.from(part.data, "base64"));

  await ctx.runFfmpeg(
    ["-f", "s16le", "-ar", "24000", "-ac", "1", "-i", rawPcm, "-ar", "48000", "-ac", "2", wavPath],
    signal,
  );

  return { filePath: wavPath, provider: "google", model };
}
