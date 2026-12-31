/**
 * Voice input: two engines behind one interface, so the rest never changes when
 * one is swapped for the other.
 *
 *   RecordedSpeechInput  records the mic, detects when the user stops talking, and
 *                        sends the utterance to the gateway's speech-to-text
 *                        (POST /v1/voice/transcribe). Most accurate.
 *   BrowserSpeechInput   the browser's own recognizer (Chrome, Edge). Live captions
 *                        while the user talks; the fallback when the gateway has no
 *                        speech-to-text provider.
 *
 * Events: partial (live guess), final (settled phrase), turn (the whole utterance,
 * when the user finished), state, speechstart (for barge-in), transcribing, level
 * (0..1, for a meter), error. End of turn is a pause of `silenceMs` after the last
 * words, or the user pressing the mic again.
 *
 * Ported from the VOICE branch (src/voice/speechInput.js).
 */
import { TranscriptionResponseSchema, VoiceErrorSchema } from "@kalantra/tantra-contracts";
import { Emitter } from "./emitter";

export type InputState = "listening" | "idle";

export interface SpeechInputEvents extends Record<string, unknown> {
  partial: { text: string };
  final: { text: string };
  turn: { text: string };
  state: { state: InputState };
  speechstart: Record<string, never>;
  transcribing: Record<string, never>;
  level: { level: number };
  /** Browser codes (not-allowed, audio-capture, no-speech, network) or a VoiceError code (BAD_KEY, ...). */
  error: { code: string; message?: string };
}

export abstract class SpeechInput extends Emitter<SpeechInputEvents> {
  abstract readonly engine: "gateway" | "browser";
  abstract readonly supported: boolean;
  listening = false;
  /** Pause after the last words that ends the turn. Raise it for people who pause to think. */
  silenceMs: number;

  protected constructor(silenceMs: number) {
    super();
    this.silenceMs = silenceMs;
  }

  abstract start(): void | Promise<void>;
  /** Stop and send what was heard. */
  abstract stop(): void;
  /** Stop and throw away what was heard. */
  abstract cancel(): void;
}

// ------------------------------------------------------------- browser engine

interface RecognitionAlternative {
  transcript: string;
  confidence: number;
}
interface RecognitionResult {
  readonly isFinal: boolean;
  readonly [index: number]: RecognitionAlternative;
}
interface RecognitionEvent {
  readonly resultIndex: number;
  readonly results: { readonly length: number; readonly [index: number]: RecognitionResult };
}
/** The part of the Web Speech API's SpeechRecognition used here (not in TypeScript's DOM types). */
export interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
export type RecognitionConstructor = new () => Recognition;

function browserRecognition(): RecognitionConstructor | undefined {
  const g = globalThis as unknown as {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };
  return g.SpeechRecognition ?? g.webkitSpeechRecognition;
}

export class BrowserSpeechInput extends SpeechInput {
  readonly engine = "browser" as const;
  readonly supported: boolean;
  /** Settled words of the current turn, for the live caption. */
  finals = "";
  private partialText = "";
  private cancelled = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly rec: Recognition | undefined;

  constructor(
    options: { lang?: string; silenceMs?: number; recognition?: RecognitionConstructor | undefined } = {},
  ) {
    super(options.silenceMs ?? 1300);
    const Constructor = "recognition" in options ? options.recognition : browserRecognition();
    this.supported = Boolean(Constructor);
    if (!Constructor) return;
    const rec = new Constructor();
    rec.lang = options.lang ?? "en-US";
    rec.continuous = true; // keep listening through short pauses
    rec.interimResults = true; // live partial transcript
    rec.maxAlternatives = 1;
    this.rec = rec;
    this.reset();

    rec.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const result = e.results[i]!;
        const best = result[0]!;
        if (result.isFinal) {
          this.finals = `${this.finals} ${best.transcript}`.trim();
          this.emit("final", { text: best.transcript.trim() });
        } else interim += best.transcript;
      }
      this.partialText = interim.trim();
      if (this.partialText) this.emit("partial", { text: this.partialText });
      this.armSilence();
    };
    rec.onerror = (e) => {
      if (e.error === "no-speech" || e.error === "aborted") return;
      this.emit("error", { code: e.error });
    };
    rec.onend = () => {
      // Chrome ends a session on its own after a while: finish the turn with what was heard.
      const wasListening = this.listening;
      this.listening = false;
      this.emit("state", { state: "idle" });
      if (wasListening && !this.cancelled) this.finishTurn();
    };
  }

  private reset() {
    this.finals = "";
    this.partialText = "";
    this.cancelled = false;
    clearTimeout(this.timer);
  }

  private armSilence() {
    clearTimeout(this.timer);
    if (this.silenceMs > 0 && (this.finals || this.partialText)) {
      this.timer = setTimeout(() => this.stop(), this.silenceMs);
    }
  }

  private finishTurn() {
    clearTimeout(this.timer);
    const text = `${this.finals} ${this.partialText}`.trim();
    this.finals = this.partialText = "";
    if (text) this.emit("turn", { text });
  }

  start(): void {
    if (!this.rec || this.listening) return;
    this.reset();
    try {
      this.rec.start();
      this.listening = true;
      this.emit("state", { state: "listening" });
    } catch (error) {
      this.emit("error", { code: error instanceof Error ? error.name : "start-failed" });
    }
  }

  stop(): void {
    if (!this.rec || !this.listening) return;
    clearTimeout(this.timer);
    this.rec.stop(); // onend finishes the turn after the last words arrive
  }

  cancel(): void {
    if (!this.rec) return;
    this.cancelled = true;
    clearTimeout(this.timer);
    try {
      this.rec.abort();
    } catch {
      // already stopped
    }
  }
}

// ------------------------------------------------------------- gateway engine

const RECORDING_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
const pickRecordingType = () =>
  RECORDING_TYPES.find((t) => globalThis.MediaRecorder?.isTypeSupported?.(t)) ?? "";

export interface RecordedSpeechInputOptions {
  /** Gateway base URL, e.g. http://localhost:8787. */
  gatewayUrl: string;
  silenceMs?: number;
  /** Give up when nothing is said for this long. */
  noSpeechMs?: number;
  /** Longest utterance. */
  maxMs?: number;
  fetch?: typeof fetch;
  /** Extra headers, e.g. the gateway's access token. */
  headers?: Record<string, string>;
}

export class RecordedSpeechInput extends SpeechInput {
  readonly engine = "gateway" as const;
  readonly supported: boolean;
  private readonly endpoint: string;
  private readonly noSpeechMs: number;
  private readonly maxMs: number;
  private readonly fetcher: typeof fetch;
  private readonly headers: Record<string, string>;
  private stream: MediaStream | undefined;
  private context: AudioContext | undefined;
  private analyser: AnalyserNode | undefined;
  private samples: Float32Array<ArrayBuffer> | undefined;
  private recorder: MediaRecorder | undefined;
  private vad: ReturnType<typeof setInterval> | undefined;
  private cancelled = false;
  private spoke = false;

  constructor(options: RecordedSpeechInputOptions) {
    super(options.silenceMs ?? 1300);
    this.supported = Boolean(
      typeof globalThis.navigator?.mediaDevices?.getUserMedia === "function" && globalThis.MediaRecorder,
    );
    this.endpoint = `${options.gatewayUrl.replace(/\/$/, "")}/v1/voice/transcribe`;
    this.noSpeechMs = options.noSpeechMs ?? 8000;
    this.maxMs = options.maxMs ?? 60_000;
    this.fetcher = options.fetch ?? ((...args) => fetch(...args));
    this.headers = options.headers ?? {};
  }

  private async mic(): Promise<MediaStream> {
    if (this.stream?.active) return this.stream;
    // Echo cancellation lets the user talk over Tantra without it hearing itself.
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    this.context ??= new AudioContext();
    this.analyser = this.context.createAnalyser();
    this.analyser.fftSize = 1024;
    this.context.createMediaStreamSource(this.stream).connect(this.analyser);
    this.samples = new Float32Array(this.analyser.fftSize);
    return this.stream;
  }

  private rms(): number {
    if (!this.analyser || !this.samples) return 0;
    this.analyser.getFloatTimeDomainData(this.samples);
    let sum = 0;
    for (const v of this.samples) sum += v * v;
    return Math.sqrt(sum / this.samples.length);
  }

  async start(): Promise<void> {
    if (!this.supported || this.listening) return;
    this.listening = true;
    this.cancelled = false;
    this.emit("state", { state: "listening" });
    let stream: MediaStream;
    try {
      stream = await this.mic();
      if (this.context?.state === "suspended") await this.context.resume();
    } catch (error) {
      this.listening = false;
      this.emit("state", { state: "idle" });
      const denied = error instanceof Error && error.name === "NotAllowedError";
      this.emit("error", { code: denied ? "not-allowed" : "audio-capture" });
      return;
    }
    if (!this.listening) return; // cancelled while the mic was opening

    const mimeType = pickRecordingType();
    const chunks: Blob[] = [];
    const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
    this.recorder = recorder;
    recorder.ondataavailable = (e) => {
      if (e.data.size) chunks.push(e.data);
    };
    recorder.onstop = () =>
      void this.finish(new Blob(chunks, { type: recorder.mimeType || mimeType || "audio/webm" }));
    recorder.start(250);

    // Voice activity detection: learn the room's noise floor, then watch for speech and the pause after it.
    const started = performance.now();
    let floor = 0.01;
    let voicedMs = 0;
    let lastVoice = 0;
    this.spoke = false;
    clearInterval(this.vad);
    this.vad = setInterval(() => {
      const now = performance.now();
      const rms = this.rms();
      if (now - started < 300) floor = Math.max(floor * 0.8 + rms * 0.2, 0.004);
      const threshold = Math.max(0.015, floor * 3);
      this.emit("level", { level: Math.min(1, rms / (threshold * 4)) });
      if (rms > threshold) {
        voicedMs += 50;
        lastVoice = now;
        if (!this.spoke && voicedMs >= 150) {
          this.spoke = true;
          this.emit("speechstart", {});
        }
      } else voicedMs = Math.max(0, voicedMs - 25);
      if (this.spoke && this.silenceMs > 0 && now - lastVoice > this.silenceMs) this.stop();
      else if (!this.spoke && now - started > this.noSpeechMs) this.cancel();
      else if (now - started > this.maxMs) this.stop();
    }, 50);
  }

  stop(): void {
    if (!this.listening) return;
    clearInterval(this.vad);
    if (this.recorder?.state === "recording") this.recorder.stop();
    else {
      this.listening = false;
      this.emit("state", { state: "idle" });
    }
  }

  cancel(): void {
    this.cancelled = true;
    this.stop();
  }

  /** Sends a finished recording for transcription. Public for tests. */
  async finish(recording: Blob): Promise<void> {
    this.listening = false;
    this.emit("level", { level: 0 });
    this.emit("state", { state: "idle" });
    // Nothing said, or thrown away: no paid call.
    if (this.cancelled || !this.spoke) return;
    this.emit("transcribing", {});
    try {
      const res = await this.fetcher(this.endpoint, {
        method: "POST",
        headers: { ...this.headers, "content-type": recording.type || "audio/webm" },
        body: recording,
      });
      const body: unknown = await res.json().catch(() => ({}));
      if (!res.ok) {
        const error = VoiceErrorSchema.safeParse(body);
        this.emit(
          "error",
          error.success
            ? { code: error.data.code, message: error.data.message }
            : { code: "transcription-failed" },
        );
        return;
      }
      const parsed = TranscriptionResponseSchema.safeParse(body);
      const text = parsed.success ? parsed.data.text.trim() : "";
      if (text) this.emit("turn", { text });
      else this.emit("error", { code: "no-speech" });
    } catch {
      this.emit("error", { code: "network" });
    }
  }

  /** Marks that speech was heard; tests use it in place of the level detector. */
  markSpoke(): void {
    this.spoke = true;
  }

  /** Releases the microphone. */
  close(): void {
    this.cancel();
    for (const track of this.stream?.getTracks() ?? []) track.stop();
    this.stream = undefined;
  }
}

/** The gateway engine when it is supported (and the gateway has speech-to-text), else the browser's. */
export function createSpeechInput(options: {
  engine: "gateway" | "browser";
  gatewayUrl: string;
  silenceMs?: number;
  lang?: string;
}): SpeechInput {
  if (options.engine === "gateway") {
    const recorded = new RecordedSpeechInput({
      gatewayUrl: options.gatewayUrl,
      ...(options.silenceMs !== undefined ? { silenceMs: options.silenceMs } : {}),
    });
    if (recorded.supported) return recorded;
  }
  return new BrowserSpeechInput({
    ...(options.lang ? { lang: options.lang } : {}),
    ...(options.silenceMs !== undefined ? { silenceMs: options.silenceMs } : {}),
  });
}
