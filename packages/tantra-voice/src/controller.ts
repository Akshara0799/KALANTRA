/**
 * VoiceController: voice in and out over a Tantra session (ADR 0011).
 *
 * A spoken request goes to `session.send()` exactly like typed text, so it gets
 * the same understanding, planning, approval, safeguards, verification and
 * undo. "Apply", "cancel", "undo that" and "redo that" are ordinary messages the session's
 * pre-router handles. Only stop, repeat and mode switches are voice commands.
 *
 * Behaviour carried over from the VOICE branch (src/main.js):
 * - a slow reply gets a spoken "One moment" (after 2.5 s);
 * - an answer still being prepared after 30 s is cancelled; a plan that is
 *   already executing is never cancelled by the timeout (media jobs can take
 *   longer, and stopping them would throw away paid work), it gets a spoken
 *   "Still working on it" instead (audit v2 N-03);
 * - what is spoken after a turn is always the turn's own spoken line, so the
 *   voice never says more (or less) than the result;
 * - raising the mode to Autopilot by voice asks for a spoken confirmation, and
 *   in hands-free mode a bare "yes" or "okay" does not approve a plan: the user
 *   says "apply it" (audit v2 N-04);
 * - pressing the mic while Tantra talks interrupts it at once, and drops an
 *   answer that is still being prepared; with barge-in on, talking does too;
 * - hands-free: listening starts again after Tantra has spoken;
 * - only the turn's short spoken line is read aloud (TurnRecord.spoken, built in
 *   code by the session); the chat keeps the full reply.
 */
import type { AutonomyMode, VoiceInfo } from "@kalantra/tantra-contracts";
import { isBareYes, isConfirmation, parseVoiceCommand } from "./commands";
import { earcons as defaultEarcons, type Earcons } from "./earcons";
import { Emitter } from "./emitter";
import type { SpeechInput } from "./speech-input";
import type { SpeechOutput } from "./speech-output";
import { sentences } from "./spoken-text";

export interface VoiceTurn {
  outcome: string;
  reply: string;
  spoken?: string;
}

/** The part of TantraSession the voice uses; TantraSession satisfies it. */
export interface VoiceSession {
  /** `spoken` is the session's own spoken line (TurnRecord.spoken); without it the reply's opening is read. */
  send(text: string): Promise<VoiceTurn>;
  cancel(): void;
  setMode(mode: AutonomyMode): void;
  getState(): { status: string; mode: AutonomyMode; pending?: unknown };
}

export interface VoiceSettings {
  /** Read replies aloud. */
  speakReplies: boolean;
  /** Start listening again after each reply. */
  handsFree: boolean;
  /** Keep the mic open while Tantra talks, so talking interrupts it (use headphones). */
  bargeIn: boolean;
  voiceId?: string;
  /** Speaking rate, 0.7 to 1.2. */
  rate: number;
  /** Pause after the last words that ends a turn, in ms. Raise it for people who pause to think. */
  pauseMs: number;
}

export const DEFAULT_VOICE_SETTINGS: VoiceSettings = {
  speakReplies: true,
  handsFree: false,
  bargeIn: false,
  rate: 1,
  pauseMs: 1300,
};

export type VoicePhase = "idle" | "listening" | "transcribing" | "thinking" | "speaking";

export interface VoiceState {
  phase: VoicePhase;
  /** Live caption of what is being heard. */
  caption: string;
  /** Mic level 0..1 while listening. */
  level: number;
  /** A problem to show (mic blocked, voice service failed), until the next turn. */
  notice?: string;
  inputEngine: "gateway" | "browser";
  outputEngine: "gateway" | "browser";
  inputSupported: boolean;
  /** Voices of the output engine, for a picker. */
  voices: VoiceInfo[];
  settings: VoiceSettings;
}

export interface VoiceControllerOptions {
  session: VoiceSession;
  input: SpeechInput;
  output: SpeechOutput;
  settings?: Partial<VoiceSettings>;
  /** The spoken version of a reply. Default: the turn's `spoken` line, else the reply's first two sentences. */
  toSpoken?: (turn: VoiceTurn) => string;
  earcons?: Earcons;
  fillerMs?: number;
  timeoutMs?: number;
}

/** Default spoken version of a reply: the first two sentences, cleaned for speech. */
export function shortSpoken(reply: string): string {
  return sentences(reply).slice(0, 2).join(" ");
}

const NOTICES: Record<string, string> = {
  "not-allowed": "Microphone access is blocked. Allow it in the browser's site settings, or type instead.",
  "service-not-allowed":
    "Microphone access is blocked. Allow it in the browser's site settings, or type instead.",
  "audio-capture": "No microphone was found.",
  network: "The speech service could not be reached. Check the gateway, or type instead.",
  BAD_KEY: "The speech-to-text provider rejected the gateway's API key.",
  RATE_LIMITED: "The speech-to-text provider is rate limiting. Try again shortly.",
  NOT_CONFIGURED: "The gateway has no speech-to-text provider. Switch Listening to the browser.",
};

function modeName(mode: AutonomyMode): string {
  return mode === "autopilot" ? "Autopilot" : mode === "copilot" ? "Copilot" : "Assistant";
}

function isRefusal(text: string): boolean {
  return /^(no|nope|cancel|don'?t|never ?mind|stay)\b/i.test(text.trim());
}

export class VoiceController extends Emitter<{ state: VoiceState }> {
  private readonly session: VoiceSession;
  private readonly input: SpeechInput;
  private readonly output: SpeechOutput;
  private readonly toSpoken: (turn: VoiceTurn) => string;
  private readonly tones: Earcons;
  private readonly fillerMs: number;
  private readonly timeoutMs: number;
  private readonly unsubscribe: Array<() => void> = [];
  private settings: VoiceSettings;
  private busy = false;
  private caption = "";
  private level = 0;
  private notice: string | undefined;
  private transcribing = false;
  private lastSpoken = "";
  /** Autopilot asked for by voice, waiting for a spoken "yes". */
  private pendingMode: AutonomyMode | undefined;
  private state: VoiceState;

  constructor(options: VoiceControllerOptions) {
    super();
    this.session = options.session;
    this.input = options.input;
    this.output = options.output;
    this.settings = { ...DEFAULT_VOICE_SETTINGS, ...options.settings };
    this.toSpoken = options.toSpoken ?? ((turn) => turn.spoken || shortSpoken(turn.reply));
    this.tones = options.earcons ?? defaultEarcons;
    this.fillerMs = options.fillerMs ?? 2500;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.input.silenceMs = this.settings.pauseMs;
    this.state = this.snapshot();

    const { input, output } = this;
    this.unsubscribe.push(
      input.on("state", ({ state }) => {
        if (state === "listening") {
          this.caption = "";
          this.notice = undefined;
          this.tones.listen();
        }
        this.update();
      }),
      input.on("partial", ({ text }) => {
        this.caption = text;
        // Talking over Tantra: two or more words cut it off.
        if (output.speaking && text.split(/\s+/).length >= 2) output.stop();
        this.update();
      }),
      input.on("speechstart", () => {
        if (output.speaking) output.stop();
      }),
      input.on("level", ({ level }) => {
        this.level = level;
        this.update();
      }),
      input.on("transcribing", () => {
        this.transcribing = true;
        this.update();
      }),
      input.on("turn", ({ text }) => {
        this.transcribing = false;
        this.caption = text;
        this.tones.sent();
        void this.handle(text);
      }),
      input.on("error", ({ code }) => {
        this.transcribing = false;
        if (code === "no-speech") this.caption = "I didn't hear anything. Press the mic to try again.";
        else {
          this.notice = NOTICES[code] ?? `Voice input stopped (${code}).`;
          this.tones.error();
        }
        this.update();
      }),
      output.on("state", ({ state }) => {
        // Barge-in: keep the mic open while Tantra talks.
        if (state === "speaking" && this.settings.bargeIn && !input.listening) void input.start();
        this.update();
      }),
      output.on("voices", () => this.update()),
      output.on("error", () => {
        this.notice = "The gateway voice failed for that reply, so the browser voice spoke it instead.";
        this.update();
      }),
    );
  }

  getState(): VoiceState {
    return this.state;
  }

  subscribe(listener: (state: VoiceState) => void): () => void {
    return this.on("state", listener);
  }

  setSettings(patch: Partial<VoiceSettings>): void {
    this.settings = { ...this.settings, ...patch };
    this.input.silenceMs = this.settings.pauseMs;
    this.update();
  }

  /** The mic button and the space bar: stop and send, or start listening (interrupting Tantra). */
  toggleMic(): void {
    if (this.input.listening && !this.output.speaking) this.input.stop();
    else this.startListening();
  }

  startListening(): void {
    if (!this.input.supported) return;
    this.output.stop(); // Tantra stops talking at once
    // and drops an answer it is still preparing; a plan that is already running is left to finish.
    if (this.session.getState().status === "thinking") this.session.cancel();
    void this.input.start();
  }

  /** Escape: stop listening and talking, and drop an answer being prepared. */
  stopAll(): void {
    this.output.stop();
    this.input.cancel();
    if (this.session.getState().status === "thinking") this.session.cancel();
    this.update();
  }

  /** Handles one utterance (or typed text sent through the voice path). */
  async handle(text: string): Promise<void> {
    const command = parseVoiceCommand(text, { pendingPlan: this.session.getState().pending !== undefined });
    if (command?.type === "stop") {
      this.output.stop();
      this.update();
      return;
    }
    if (command?.type === "repeat") return this.say(this.lastSpoken || "I haven't said anything yet.");

    const askedMode = this.pendingMode;
    this.pendingMode = undefined;
    if (askedMode) {
      if (isConfirmation(text)) {
        this.session.setMode(askedMode);
        return this.say(`${modeName(askedMode)} mode.`);
      }
      if (command?.type !== "mode") {
        const current = modeName(this.session.getState().mode);
        await this.say(`Staying in ${current} mode.`, { followUp: false });
        if (isRefusal(text)) return this.followUp();
      }
    }

    if (command?.type === "mode") {
      // Lowering autonomy is always safe; raising it to Autopilot by voice is confirmed,
      // so a misheard word or someone else in the room cannot switch it on.
      if (command.mode === "autopilot" && this.session.getState().mode !== "autopilot") {
        this.pendingMode = "autopilot";
        return this.say(
          "Switch to Autopilot? I'll then make changes and paid steps within the limits without asking. Say yes to confirm.",
        );
      }
      this.session.setMode(command.mode);
      return this.say(`${modeName(command.mode)} mode.`);
    }

    // Hands-free: the mic reopens after every reply, so a "yes" or "okay" said to
    // someone else must not approve a plan. Ask for the explicit phrase.
    if (this.settings.handsFree && this.session.getState().pending !== undefined && isBareYes(text)) {
      return this.say("To apply the plan, say apply it. Or say cancel.");
    }

    this.busy = true;
    this.notice = undefined;
    this.update();
    let timedOut = false;
    // A slow answer gets a short spoken acknowledgment, so silence never feels like a crash.
    const filler = setTimeout(() => {
      if (this.busy && !this.input.listening) void this.say("One moment.", { followUp: false, filler: true });
    }, this.fillerMs);
    const timeout = setTimeout(() => {
      if (this.session.getState().status === "thinking") {
        timedOut = true;
        this.session.cancel();
      } else if (!this.input.listening) {
        // A running plan finishes (or rolls back) on its own; cancelling it here would
        // throw away media that may already be paid for.
        void this.say("Still working on it.", { followUp: false, filler: true });
      }
    }, this.timeoutMs);
    try {
      const turn = await this.session.send(text);
      clearTimeout(filler);
      clearTimeout(timeout);
      this.busy = false;
      if (turn.outcome === "execute") this.tones.done();
      else if (turn.outcome === "failed") this.tones.error();
      // Always the turn's own line: it is built from what actually happened.
      const said = this.toSpoken(turn) || shortSpoken(turn.reply);
      const spoken = timedOut ? `That took too long. ${said}` : said;
      await this.say(spoken);
    } catch {
      clearTimeout(filler);
      clearTimeout(timeout);
      this.busy = false;
      this.tones.error();
      await this.say("Something went wrong, so I didn't change anything.");
    }
  }

  /** Speaks a line (when replies are spoken), then listens again in hands-free mode. */
  private async say(text: string, { followUp = true, filler = false } = {}): Promise<void> {
    // "Repeat" repeats an answer, not the "One moment" said while it was prepared.
    if (!filler) this.lastSpoken = text;
    this.update();
    if (this.settings.speakReplies && this.output.supported) {
      if (this.input.listening && !this.settings.bargeIn) this.input.cancel();
      await this.output.speak(text, {
        rate: this.settings.rate,
        ...(this.settings.voiceId ? { voiceId: this.settings.voiceId } : {}),
      });
    }
    this.update();
    if (followUp) this.followUp();
  }

  /** Listens again after a turn that ended without speaking a reply. */
  private followUp(): void {
    if (this.settings.handsFree && this.input.supported && !this.input.listening && !this.busy) {
      setTimeout(() => {
        if (!this.output.speaking && !this.input.listening) this.startListening();
      }, 250);
    }
  }

  dispose(): void {
    for (const off of this.unsubscribe) off();
    this.output.stop();
    this.input.cancel();
  }

  private snapshot(): VoiceState {
    const phase: VoicePhase = this.input.listening
      ? "listening"
      : this.transcribing
        ? "transcribing"
        : this.output.speaking
          ? "speaking"
          : this.busy
            ? "thinking"
            : "idle";
    return {
      phase,
      caption: this.caption,
      level: this.input.listening ? this.level : 0,
      ...(this.notice ? { notice: this.notice } : {}),
      inputEngine: this.input.engine,
      outputEngine: this.output.engine,
      inputSupported: this.input.supported,
      voices: this.output.voices(),
      settings: this.settings,
    };
  }

  private update(): void {
    this.state = this.snapshot();
    this.emit("state", this.state);
  }
}
