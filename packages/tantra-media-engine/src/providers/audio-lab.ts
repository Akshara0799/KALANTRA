import { execFile } from "node:child_process";
import { join } from "node:path";
import { promisify } from "node:util";
import { tantraError } from "@kalantra/tantra-contracts";
import { PortError } from "@kalantra/tantra-core";
import type { ResolvedEngineContext } from "../types";

const execFileAsync = promisify(execFile);

export interface AudioAnalysisResult {
  durationSec: number;
  sampleRate: number;
  channels: number;
  codec: string;
  meanVolumeDb: number | null;
  maxVolumeDb: number | null;
  silences: Array<{ startSec: number; endSec: number; durationSec: number }>;
}

export interface AudioTransformInput {
  assetId: string;
  pitchSemitones?: number;
  speed?: number;
  format?: "wav" | "mp3" | "flac";
  sampleRate?: 16000 | 44100 | 48000;
  channels?: 1 | 2;
  separation?: "none" | "center_vocals" | "sides_instrumental";
}

export async function analyzeAudioFile(sourcePath: string): Promise<AudioAnalysisResult> {
  const { stdout: probeOut } = await execFileAsync("ffprobe", [
    "-v",
    "quiet",
    "-print_format",
    "json",
    "-show_format",
    "-show_streams",
    "-select_streams",
    "a:0",
    sourcePath,
  ]);
  const probe = JSON.parse(probeOut) as {
    format?: { duration?: string };
    streams?: Array<{ sample_rate?: string; channels?: number; codec_name?: string }>;
  };
  const stream = probe.streams?.[0];
  if (!stream) {
    throw new PortError(tantraError("INVALID_ARGUMENT", "The selected file has no audio stream."));
  }

  let stderr = "";
  try {
    const res = await execFileAsync("ffmpeg", [
      "-i",
      sourcePath,
      "-af",
      "silencedetect=noise=-35dB:d=0.4,volumedetect",
      "-f",
      "null",
      "-",
    ]);
    stderr = res.stderr;
  } catch (err) {
    stderr = (err as { stderr?: string }).stderr ?? "";
  }

  const meanMatch = stderr.match(/mean_volume:\s*([-\d.]+)\s*dB/);
  const maxMatch = stderr.match(/max_volume:\s*([-\d.]+)\s*dB/);

  const silences: AudioAnalysisResult["silences"] = [];
  const startRegex = /silence_start:\s*([\d.]+)/g;
  const endRegex = /silence_end:\s*([\d.]+)\s*\|\s*silence_duration:\s*([\d.]+)/g;
  const starts = [...stderr.matchAll(startRegex)].map((m) => Number(m[1]));
  const ends = [...stderr.matchAll(endRegex)].map((m) => ({
    end: Number(m[1]),
    dur: Number(m[2]),
  }));
  for (let i = 0; i < Math.min(starts.length, ends.length); i++) {
    silences.push({
      startSec: starts[i]!,
      endSec: ends[i]!.end,
      durationSec: ends[i]!.dur,
    });
  }

  return {
    durationSec: Number(probe.format?.duration ?? 0),
    sampleRate: Number(stream.sample_rate ?? 48000),
    channels: stream.channels ?? 2,
    codec: stream.codec_name ?? "unknown",
    meanVolumeDb: meanMatch ? Number(meanMatch[1]) : null,
    maxVolumeDb: maxMatch ? Number(maxMatch[1]) : null,
    silences,
  };
}

export async function transformAudioFile(
  input: AudioTransformInput,
  ctx: ResolvedEngineContext,
  jobId: string,
  signal: AbortSignal,
): Promise<{ filePath: string; format: string }> {
  const sourcePath = ctx.resolveAssetPath ? await ctx.resolveAssetPath(input.assetId) : undefined;
  if (!sourcePath) {
    throw new PortError(tantraError("ASSET_OFFLINE", `File for asset ${input.assetId} not found.`));
  }

  const format = input.format ?? "wav";
  const sampleRate = input.sampleRate ?? 48000;
  const channels = input.channels ?? 2;
  const filters: string[] = [];

  if (input.separation === "center_vocals") {
    // Mid-channel extraction (conventional DSP)
    filters.push("pan=mono|c0=0.5*c0+0.5*c1");
  } else if (input.separation === "sides_instrumental") {
    // Side-channel extraction / center vocal cancellation (conventional DSP)
    filters.push("pan=stereo|c0=c0-c1|c1=c1-c0");
  }

  if (input.pitchSemitones && input.pitchSemitones !== 0) {
    const factor = Math.pow(2, input.pitchSemitones / 12);
    filters.push(`asetrate=${Math.round(sampleRate * factor)},aresample=${sampleRate}`);
    filters.push(`atempo=${(1 / factor).toFixed(4)}`);
  }

  if (input.speed && input.speed !== 1) {
    const clamped = Math.min(2.0, Math.max(0.5, input.speed));
    filters.push(`atempo=${clamped.toFixed(3)}`);
  }

  const outPath = join(ctx.outputDir, `${jobId}_tx.${format}`);
  const args = [
    "-i",
    sourcePath,
    "-vn",
    ...(filters.length > 0 ? ["-af", filters.join(",")] : []),
    "-ar",
    String(sampleRate),
    "-ac",
    String(channels),
    outPath,
  ];
  await ctx.runFfmpeg(args, signal);
  return { filePath: outPath, format };
}
