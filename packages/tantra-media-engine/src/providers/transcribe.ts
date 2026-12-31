import { readFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import {
  tantraError,
  type MediaJobRequest,
  type TranscriptSegment,
  type TranscriptWord,
} from "@kalantra/tantra-contracts";
import { PortError } from "@kalantra/tantra-core";
import { mapFetchError, mapHttpError, type ResolvedEngineContext } from "../types";

export interface TranscriptionOutput {
  language?: string;
  segments: TranscriptSegment[];
  provider: string;
  model: string;
}

export async function transcribeAudio(
  request: Extract<MediaJobRequest, { kind: "speech.transcribe" }>,
  ctx: ResolvedEngineContext,
  signal: AbortSignal,
): Promise<TranscriptionOutput> {
  const sourcePath = ctx.resolveAssetPath ? await ctx.resolveAssetPath(request.params.assetId) : undefined;
  if (!sourcePath) {
    throw new PortError(
      tantraError(
        "ASSET_OFFLINE",
        `Local media file for asset ${request.params.assetId} is not available on disk.`,
      ),
    );
  }

  if (ctx.transcribeProvider === "elevenlabs" && ctx.keys.elevenlabsApiKey) {
    return transcribeWithElevenLabs(sourcePath, request, ctx, signal);
  }
  if (ctx.keys.openaiApiKey) {
    return transcribeWithOpenAI(sourcePath, request, ctx, signal);
  }
  if (ctx.keys.elevenlabsApiKey) {
    return transcribeWithElevenLabs(sourcePath, request, ctx, signal);
  }

  throw new PortError(
    tantraError(
      "TOOL_UNAVAILABLE",
      "No transcription API key configured (set OPENAI_API_KEY or ELEVENLABS_API_KEY).",
    ),
  );
}

const ms = (seconds: number) => Math.max(0, Math.round(seconds * 1000));

/** OpenAI gives words and segments apart: each word goes to the segment its middle falls in. */
export function attachWords(segments: TranscriptSegment[], words: TranscriptWord[]): TranscriptSegment[] {
  const out = segments.map((segment) => ({ ...segment, words: [] as TranscriptWord[] }));
  if (out.length === 0) return out;
  let i = 0;
  for (const word of words) {
    const middle = (word.startMs + word.endMs) / 2;
    while (i < out.length - 1 && middle >= out[i]!.endMs) i++;
    out[i]!.words.push(word);
  }
  return out;
}

/** A new segment starts after a sentence, at a pause this long, at a new speaker, or after this many words. */
const PAUSE_MS = 800;
const MAX_SEGMENT_WORDS = 30;

/** ElevenLabs gives words only: grouped into segments, with the words kept when asked for. */
export function segmentWords(
  words: Array<TranscriptWord & { speaker?: string }>,
  keepWords: boolean,
): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  let current: Array<TranscriptWord & { speaker?: string }> = [];
  const close = () => {
    if (current.length === 0) return;
    const speaker = current[0]!.speaker;
    segments.push({
      startMs: current[0]!.startMs,
      endMs: current[current.length - 1]!.endMs,
      text: current.map((w) => w.text).join(" "),
      ...(speaker ? { speaker } : {}),
      ...(keepWords ? { words: current.map(({ speaker: _speaker, ...word }) => word) } : {}),
    });
    current = [];
  };
  for (const word of words) {
    const last = current[current.length - 1];
    if (
      last &&
      (/[.?!]["')\]]*$/.test(last.text) ||
        word.startMs - last.endMs >= PAUSE_MS ||
        word.speaker !== last.speaker ||
        current.length >= MAX_SEGMENT_WORDS)
    ) {
      close();
    }
    current.push(word);
  }
  close();
  return segments;
}

const DIRECT_AUDIO_EXTS = new Set([".mp3", ".wav", ".m4a", ".ogg", ".oga", ".flac", ".webm"]);

async function prepareAudioForUpload(
  sourcePath: string,
  ctx: ResolvedEngineContext,
  signal: AbortSignal,
): Promise<{ bytes: BlobPart; filename: string }> {
  const ext = extname(sourcePath).toLowerCase();
  if (DIRECT_AUDIO_EXTS.has(ext)) {
    return { bytes: new Uint8Array(await readFile(sourcePath)), filename: basename(sourcePath) };
  }
  const mp3Path = join(ctx.outputDir, `tx_${Date.now()}.mp3`);
  await ctx.runFfmpeg(
    ["-i", sourcePath, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "libmp3lame", "-b:a", "64k", mp3Path],
    signal,
  );
  return { bytes: new Uint8Array(await readFile(mp3Path)), filename: "audio.mp3" };
}

async function transcribeWithOpenAI(
  sourcePath: string,
  request: Extract<MediaJobRequest, { kind: "speech.transcribe" }>,
  ctx: ResolvedEngineContext,
  signal: AbortSignal,
): Promise<TranscriptionOutput> {
  const model = "whisper-1";
  const { bytes, filename } = await prepareAudioForUpload(sourcePath, ctx, signal);
  const form = new FormData();
  form.append("file", new Blob([bytes]), filename);
  form.append("model", model);
  form.append("response_format", "verbose_json");
  form.append("timestamp_granularities[]", "segment");
  if (request.params.wordTimestamps) form.append("timestamp_granularities[]", "word");
  if (request.params.language) {
    form.append("language", request.params.language.split("-")[0]!);
  }

  const combinedSignal = AbortSignal.any([signal, AbortSignal.timeout(ctx.requestTimeoutMs)]);
  let response: Response;
  try {
    response = await ctx.fetchImpl("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { authorization: `Bearer ${ctx.keys.openaiApiKey}` },
      body: form,
      signal: combinedSignal,
    });
  } catch (error) {
    throw mapFetchError("OpenAI Whisper", error);
  }

  if (!response.ok) {
    throw mapHttpError("OpenAI Whisper", response.status, await response.text().catch(() => ""));
  }

  const json = (await response.json()) as {
    language?: string;
    text?: string;
    segments?: Array<{ start: number; end: number; text: string }>;
    words?: Array<{ word: string; start: number; end: number }>;
  };

  let segments: TranscriptSegment[] = (json.segments ?? []).map((seg) => ({
    startMs: ms(seg.start),
    endMs: ms(seg.end),
    text: seg.text.trim(),
  }));
  if (request.params.wordTimestamps && json.words?.length) {
    segments = attachWords(
      segments,
      json.words.map((w) => ({ startMs: ms(w.start), endMs: ms(w.end), text: w.word.trim() })),
    );
  }

  if (segments.length === 0 && json.text?.trim()) {
    segments.push({ startMs: 0, endMs: 1000, text: json.text.trim() });
  }

  return {
    ...(json.language ? { language: json.language } : {}),
    segments,
    provider: "openai",
    model,
  };
}

async function transcribeWithElevenLabs(
  sourcePath: string,
  request: Extract<MediaJobRequest, { kind: "speech.transcribe" }>,
  ctx: ResolvedEngineContext,
  signal: AbortSignal,
): Promise<TranscriptionOutput> {
  const model = "scribe_v1";
  const { bytes, filename } = await prepareAudioForUpload(sourcePath, ctx, signal);
  const form = new FormData();
  form.append("file", new Blob([bytes]), filename);
  form.append("model_id", model);
  if (request.params.language) {
    form.append("language_code", request.params.language.split("-")[0]!);
  }
  if (request.params.diarize) {
    form.append("diarize", "true");
  }

  const combinedSignal = AbortSignal.any([signal, AbortSignal.timeout(ctx.requestTimeoutMs)]);
  let response: Response;
  try {
    response = await ctx.fetchImpl("https://api.elevenlabs.io/v1/speech-to-text", {
      method: "POST",
      headers: { "xi-api-key": ctx.keys.elevenlabsApiKey! },
      body: form,
      signal: combinedSignal,
    });
  } catch (error) {
    throw mapFetchError("ElevenLabs Scribe", error);
  }

  if (!response.ok) {
    throw mapHttpError("ElevenLabs Scribe", response.status, await response.text().catch(() => ""));
  }

  const json = (await response.json()) as {
    language_code?: string;
    text?: string;
    words?: Array<{ text: string; start: number; end: number; type?: string; speaker_id?: string }>;
  };

  // Spacing and sound events ("(laughter)") come as entries of their own: only words count.
  const words = (json.words ?? [])
    .filter((w) => (w.type ?? "word") === "word" && w.text.trim())
    .map((w) => ({
      startMs: ms(w.start),
      endMs: ms(w.end),
      text: w.text.trim(),
      ...(w.speaker_id ? { speaker: w.speaker_id } : {}),
    }));
  const segments = segmentWords(words, request.params.wordTimestamps);
  if (segments.length === 0 && json.text?.trim()) {
    segments.push({ startMs: 0, endMs: 1000, text: json.text.trim() });
  }

  return {
    ...(json.language_code ? { language: json.language_code } : {}),
    segments,
    provider: "elevenlabs",
    model,
  };
}
