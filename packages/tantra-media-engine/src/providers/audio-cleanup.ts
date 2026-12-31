import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tantraError, type MediaJobRequest } from "@kalantra/tantra-contracts";
import { PortError } from "@kalantra/tantra-core";
import { mapFetchError, mapHttpError, type ResolvedEngineContext } from "../types";

export interface CleanedAudioOutput {
  filePath: string;
  provider: string;
  model: string;
}

const STRENGTH_NR: Record<"light" | "medium" | "strong", number> = {
  light: 8,
  medium: 15,
  strong: 25,
};

/**
 * Non-destructive audio cleanup: leaves the original asset untouched and writes
 * a new processed WAV file. Uses ElevenLabs Audio Isolation when speech_enhancement
 * is requested and ELEVENLABS_API_KEY is available, plus FFmpeg DSP filters.
 */
export async function cleanupAudio(
  request: Extract<MediaJobRequest, { kind: "audio.cleanup" }>,
  ctx: ResolvedEngineContext,
  jobId: string,
  signal: AbortSignal,
): Promise<CleanedAudioOutput> {
  const sourcePath = ctx.resolveAssetPath ? await ctx.resolveAssetPath(request.params.assetId) : undefined;
  if (!sourcePath) {
    throw new PortError(
      tantraError(
        "ASSET_OFFLINE",
        `Local media file for asset ${request.params.assetId} is not available on disk.`,
      ),
    );
  }

  const { operations, strength } = request.params;
  let workingInput = sourcePath;
  let provider = "ffmpeg";
  let model = "ffmpeg-dsp";

  const hasValidElevenKey = Boolean(
    ctx.keys.elevenlabsApiKey &&
    (ctx.keys.elevenlabsApiKey.startsWith("sk_") || ctx.keys.elevenlabsApiKey.startsWith("test-")),
  );

  // AI speech enhancement via ElevenLabs Audio Isolation when requested and a valid sk_ key is set
  if (operations.includes("speech_enhancement") && hasValidElevenKey) {
    const isolatedPath = join(ctx.outputDir, `${jobId}_isolated.mp3`);
    const fileBytes = await readFile(sourcePath);
    const form = new FormData();
    form.append("audio", new Blob([fileBytes], { type: "audio/wav" }), "input.wav");

    const combinedSignal = AbortSignal.any([signal, AbortSignal.timeout(ctx.requestTimeoutMs)]);
    let response: Response;
    try {
      response = await ctx.fetchImpl("https://api.elevenlabs.io/v1/audio-isolation", {
        method: "POST",
        headers: { "xi-api-key": ctx.keys.elevenlabsApiKey! },
        body: form,
        signal: combinedSignal,
      });
    } catch (error) {
      throw mapFetchError("ElevenLabs Audio Isolation", error);
    }

    if (!response.ok) {
      throw mapHttpError(
        "ElevenLabs Audio Isolation",
        response.status,
        await response.text().catch(() => ""),
      );
    }

    await writeFile(isolatedPath, new Uint8Array(await response.arrayBuffer()));
    workingInput = isolatedPath;
    provider = "elevenlabs+ffmpeg";
    model = "eleven_audio_isolation";
  }

  // Build FFmpeg audio filter chain for the requested operations
  const filters: string[] = [];
  if (operations.includes("hum_removal")) {
    filters.push("highpass=f=80");
  }
  if (operations.includes("hiss_reduction")) {
    filters.push("lowpass=f=10000");
  }
  if (operations.includes("noise_reduction")) {
    filters.push(`afftdn=nr=${STRENGTH_NR[strength]}:nf=-25`);
  }
  if (operations.includes("loudness_normalisation")) {
    filters.push("loudnorm=I=-16:TP=-1.5:LRA=11");
  }
  if (filters.length === 0) {
    filters.push("anull");
  }

  const outPath = join(ctx.outputDir, `${jobId}_cleaned.wav`);
  await ctx.runFfmpeg(
    ["-i", workingInput, "-af", filters.join(","), "-ar", "48000", "-ac", "2", "-c:a", "pcm_s16le", outPath],
    signal,
  );

  return { filePath: outPath, provider, model };
}
