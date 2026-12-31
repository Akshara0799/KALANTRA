/**
 * Voice output: two engines behind one interface.
 *
 *   StreamedSpeechOutput  natural voices from the gateway's text-to-speech
 *                         (POST /v1/voice/speech, ElevenLabs), streamed.
 *   BrowserSpeechOutput   the browser's built-in voices: no key, and the fallback
 *                         if the gateway's voice fails mid-reply.
 *
 * Text is spoken sentence by sentence: the first sentence plays as soon as its
 * first audio bytes arrive while the next one is already being generated, each
 * request carries its neighbouring sentences so intonation flows, and stop()
 * aborts every request at once (barge-in), which also stops the gateway's
 * upstream request so no more characters are billed.
 *
 * Ported from the VOICE branch (src/voice/speechOutput.js).
 */
import { VoiceErrorSchema, VoiceListSchema, type VoiceInfo } from "@kalantra/tantra-contracts";
import { Emitter } from "./emitter";
import { sentences } from "./spoken-text";

export type OutputState = "speaking" | "idle";

export interface SpeechOutputEvents extends Record<string, unknown> {
  state: { state: OutputState };
  voices: VoiceInfo[];
  /** The gateway voice failed for a reply; it was finished with the browser voice. */
  error: { code: string; message?: string };
}

export interface SpeakOptions {
  voiceId?: string;
  /** 0.7 to 1.2. */
  rate?: number;
}

export abstract class SpeechOutput extends Emitter<SpeechOutputEvents> {
  abstract readonly engine: "gateway" | "browser";
  abstract readonly supported: boolean;
  speaking = false;

  /** Resolves when the text has been spoken, or when it was interrupted. */
  abstract speak(text: string, options?: SpeakOptions): Promise<void>;
  /** Stops at once. */
  abstract stop(): void;
  abstract voices(): VoiceInfo[];

  protected setState(state: OutputState): void {
    const speaking = state === "speaking";
    if (speaking === this.speaking) return;
    this.speaking = speaking;
    this.emit("state", { state });
  }
}

// ------------------------------------------------------------- browser engine

export class BrowserSpeechOutput extends SpeechOutput {
  readonly engine = "browser" as const;
  readonly supported: boolean;
  private readonly synth: SpeechSynthesis | undefined;
  private token = 0;
  private loaded: SpeechSynthesisVoice[] = [];

  constructor() {
    super();
    this.synth = globalThis.speechSynthesis;
    this.supported = Boolean(this.synth && globalThis.SpeechSynthesisUtterance);
    if (this.synth && this.supported) {
      const load = () => {
        this.loaded = this.synth!.getVoices();
        this.emit("voices", this.voices());
      };
      load();
      this.synth.addEventListener?.("voiceschanged", load);
    }
  }

  voices(): VoiceInfo[] {
    return this.loaded
      .filter((v) => /^en/i.test(v.lang))
      .map((v) => ({ id: v.voiceURI, name: v.name, language: v.lang }));
  }

  speak(text: string, options: SpeakOptions = {}): Promise<void> {
    if (!this.synth || !this.supported) return Promise.resolve();
    this.stop();
    const mine = ++this.token;
    const parts = sentences(text);
    if (parts.length === 0) return Promise.resolve();
    const voice = this.loaded.find((v) => v.voiceURI === options.voiceId);
    return new Promise((resolve) => {
      parts.forEach((part, i) => {
        const utterance = new SpeechSynthesisUtterance(part);
        utterance.rate = options.rate ?? 1;
        if (voice) utterance.voice = voice;
        if (i === 0) utterance.onstart = () => mine === this.token && this.setState("speaking");
        const last = i === parts.length - 1;
        utterance.onend = () => {
          if (last && mine === this.token) {
            this.setState("idle");
            resolve();
          }
        };
        utterance.onerror = () => {
          if (mine === this.token) {
            this.setState("idle");
            resolve();
          }
        };
        this.synth!.speak(utterance);
      });
    });
  }

  stop(): void {
    if (!this.synth || !this.supported) return;
    this.token++;
    this.synth.cancel();
    this.setState("idle");
  }
}

// ------------------------------------------------------------- gateway engine

/** Plays one streamed audio response. */
export interface AudioSink {
  /**
   * Resolves when the audio has finished playing, or as soon as `isCurrent()`
   * turns false (the reply was interrupted). Calls `onStart` when sound begins.
   */
  play(response: Response, isCurrent: () => boolean, onStart: () => void): Promise<void>;
  stop(): void;
}

/** Plays MP3 as it streams in (MediaSource), or after download where streaming is not supported. */
export class MediaSourceAudioSink implements AudioSink {
  private readonly audio = new Audio();

  constructor() {
    this.audio.preload = "auto";
  }

  play(response: Response, isCurrent: () => boolean, onStart: () => void): Promise<void> {
    const audio = this.audio;
    return new Promise(async (resolve, reject) => {
      audio.onended = () => {
        audio.onended = audio.onerror = null;
        resolve();
      };
      audio.onerror = () => reject(new Error("Audio playback failed"));
      try {
        const type = response.headers.get("content-type") ?? "audio/mpeg";
        if (globalThis.MediaSource?.isTypeSupported?.(type) && response.body) {
          const source = new MediaSource();
          audio.src = URL.createObjectURL(source);
          await new Promise((r) => source.addEventListener("sourceopen", r, { once: true }));
          const buffer = source.addSourceBuffer(type);
          const reader = response.body.getReader();
          let started = false;
          for (;;) {
            const { done, value } = await reader.read();
            if (!isCurrent()) {
              void reader.cancel().catch(() => undefined);
              return resolve();
            }
            if (done) break;
            buffer.appendBuffer(value);
            await new Promise((r) => buffer.addEventListener("updateend", r, { once: true }));
            if (!started) {
              started = true;
              await audio.play();
              onStart();
            }
          }
          if (source.readyState === "open") source.endOfStream();
          if (!started) resolve();
        } else {
          audio.src = URL.createObjectURL(await response.blob());
          if (!isCurrent()) return resolve();
          await audio.play();
          onStart();
        }
      } catch (error) {
        if (!isCurrent()) resolve();
        else reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  stop(): void {
    try {
      this.audio.pause();
    } catch {
      // not playing
    }
    this.audio.removeAttribute("src");
  }
}

export interface StreamedSpeechOutputOptions {
  /** Gateway base URL, e.g. http://localhost:8787. */
  gatewayUrl: string;
  fetch?: typeof fetch;
  sink?: AudioSink;
  /** Used when the gateway voice fails mid-reply. */
  fallback?: SpeechOutput;
  /** Load the voice list on creation (default true). */
  loadVoices?: boolean;
  /** Extra headers, e.g. the gateway's access token. */
  headers?: Record<string, string>;
}

export class StreamedSpeechOutput extends SpeechOutput {
  readonly engine = "gateway" as const;
  readonly supported = true;
  defaultVoiceId = "";
  private readonly base: string;
  private readonly fetcher: typeof fetch;
  private readonly headers: Record<string, string>;
  private readonly sink: AudioSink;
  private readonly fallback: SpeechOutput;
  private loaded: VoiceInfo[] = [];
  private token = 0;
  private controller: AbortController | undefined;

  constructor(options: StreamedSpeechOutputOptions) {
    super();
    this.base = options.gatewayUrl.replace(/\/$/, "");
    this.fetcher = options.fetch ?? ((...args) => fetch(...args));
    this.headers = options.headers ?? {};
    this.sink = options.sink ?? new MediaSourceAudioSink();
    this.fallback = options.fallback ?? new BrowserSpeechOutput();
    this.fallback.on("state", (e) => this.setState(e.state));
    if (options.loadVoices !== false) void this.loadVoices();
  }

  async loadVoices(): Promise<void> {
    try {
      const res = await this.fetcher(`${this.base}/v1/voice/voices`, { headers: this.headers });
      const list = VoiceListSchema.parse(await res.json());
      this.loaded = list.voices;
      this.defaultVoiceId = list.defaultVoiceId ?? "";
      this.emit("voices", this.voices());
    } catch {
      // No list: the gateway's default voice is used.
    }
  }

  voices(): VoiceInfo[] {
    return this.loaded;
  }

  private async request(parts: string[], i: number, options: SpeakOptions, signal: AbortSignal) {
    const voiceId = options.voiceId || this.defaultVoiceId;
    const res = await this.fetcher(`${this.base}/v1/voice/speech`, {
      method: "POST",
      headers: { ...this.headers, "content-type": "application/json" },
      body: JSON.stringify({
        text: parts[i],
        ...(voiceId ? { voiceId } : {}),
        speed: Math.min(1.2, Math.max(0.7, options.rate ?? 1)),
        ...(i > 0 ? { previousText: parts.slice(Math.max(0, i - 2), i).join(" ") } : {}),
        ...(parts[i + 1] ? { nextText: parts[i + 1] } : {}),
      }),
      signal,
    });
    if (!res.ok) {
      const error = VoiceErrorSchema.safeParse(await res.json().catch(() => ({})));
      throw Object.assign(new Error(error.success ? error.data.message : "Speech failed"), {
        code: error.success ? error.data.code : "speech-failed",
      });
    }
    return res;
  }

  async speak(text: string, options: SpeakOptions = {}): Promise<void> {
    this.stop();
    const mine = ++this.token;
    const isCurrent = () => mine === this.token;
    const parts = sentences(text);
    if (parts.length === 0) return;
    const controller = (this.controller = new AbortController());
    const pending: Array<Promise<Response>> = [];
    const get = (i: number) => (pending[i] ??= this.request(parts, i, options, controller.signal));
    try {
      for (let i = 0; i < parts.length; i++) {
        const res = await get(i);
        // Generate the next sentence while this one plays.
        if (i + 1 < parts.length) get(i + 1).catch(() => undefined);
        if (!isCurrent()) return;
        await this.sink.play(res, isCurrent, () => this.setState("speaking"));
        if (!isCurrent()) return;
      }
      this.setState("idle");
    } catch (error) {
      if (!isCurrent() || (error instanceof Error && error.name === "AbortError")) return;
      // The gateway voice failed (quota, key, network): finish the reply with the browser voice.
      const code = (error as { code?: string }).code ?? "speech-failed";
      this.emit("error", { code, message: error instanceof Error ? error.message : String(error) });
      await this.fallback.speak(text, { ...(options.rate !== undefined ? { rate: options.rate } : {}) });
    }
  }

  stop(): void {
    this.token++;
    this.controller?.abort();
    this.sink.stop();
    this.fallback.stop();
    this.setState("idle");
  }
}

export function createSpeechOutput(options: {
  engine: "gateway" | "browser";
  gatewayUrl: string;
}): SpeechOutput {
  return options.engine === "gateway"
    ? new StreamedSpeechOutput({ gatewayUrl: options.gatewayUrl })
    : new BrowserSpeechOutput();
}
