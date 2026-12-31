import { afterEach, describe, expect, it, vi } from "vitest";
import type { AutonomyMode } from "@kalantra/tantra-contracts";
import type { TantraSession } from "@kalantra/tantra-core";
import { VoiceController, type VoiceSession, type VoiceTurn } from "./controller";
import { silentEarcons } from "./earcons";
import { SpeechInput } from "./speech-input";
import { SpeechOutput } from "./speech-output";

afterEach(() => vi.useRealTimers());

class FakeInput extends SpeechInput {
  readonly engine = "browser" as const;
  readonly supported = true;
  starts = 0;
  cancels = 0;
  constructor() {
    super(1300);
  }
  start() {
    this.starts++;
    this.listening = true;
    this.emit("state", { state: "listening" });
  }
  stop() {
    this.listening = false;
    this.emit("state", { state: "idle" });
  }
  cancel() {
    this.cancels++;
    this.stop();
  }
  /** The user finished saying something. */
  say(text: string) {
    this.stop();
    this.emit("turn", { text });
  }
  hear(text: string) {
    this.emit("partial", { text });
  }
}

class FakeOutput extends SpeechOutput {
  readonly engine = "browser" as const;
  readonly supported = true;
  spoken: string[] = [];
  stops = 0;
  async speak(text: string) {
    this.spoken.push(text);
    this.setState("speaking");
    await Promise.resolve();
    this.setState("idle");
  }
  stop() {
    this.stops++;
    this.setState("idle");
  }
  voices() {
    return [];
  }
  /** Starts "talking" without finishing, to test interruption. */
  talk() {
    this.setState("speaking");
  }
}

class FakeSession implements VoiceSession {
  sent: string[] = [];
  cancels = 0;
  mode: AutonomyMode = "copilot";
  status = "idle";
  pending: unknown;
  reply = (text: string): Promise<VoiceTurn> =>
    Promise.resolve({ outcome: "answer", reply: `You said ${text}. More detail here. And more.` });
  send(text: string) {
    this.sent.push(text);
    return this.reply(text);
  }
  cancel() {
    this.cancels++;
  }
  setMode(mode: AutonomyMode) {
    this.mode = mode;
  }
  getState() {
    return { status: this.status, mode: this.mode, pending: this.pending };
  }
}

function setup(settings: ConstructorParameters<typeof VoiceController>[0]["settings"] = {}) {
  const session = new FakeSession();
  const input = new FakeInput();
  const output = new FakeOutput();
  const voice = new VoiceController({ session, input, output, settings, earcons: silentEarcons });
  return { session, input, output, voice };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("VoiceController", () => {
  it("sends an utterance to the session and speaks a short version of the reply", async () => {
    const { session, input, output } = setup();
    input.say("trim the intro");
    await settle();
    expect(session.sent).toEqual(["trim the intro"]);
    expect(output.spoken).toEqual(["You said trim the intro. More detail here."]);
  });

  it("reads the session's own spoken line when it has one", async () => {
    const { session, input, output } = setup();
    session.reply = () =>
      Promise.resolve({
        outcome: "await_approval",
        reply: "Here's the plan. It needs your OK because...",
        spoken: "Here's the plan: Trim Demo. Say apply or cancel.",
      });
    input.say("trim the demo");
    await settle();
    expect(output.spoken).toEqual(["Here's the plan: Trim Demo. Say apply or cancel."]);
  });

  it("leaves apply, cancel and undo to the session, like typed text", async () => {
    const { session, input } = setup();
    session.pending = { planId: "p1" };
    for (const text of ["apply", "cancel", "undo that"]) {
      input.say(text);
      await settle();
    }
    expect(session.sent).toEqual(["apply", "cancel", "undo that"]);
  });

  it("handles mode switches, repeat and stop without the session", async () => {
    const { session, input, output } = setup();
    input.say("switch to assistant");
    await settle();
    expect(session.mode).toBe("assistant");
    input.say("repeat that");
    await settle();
    output.talk();
    input.say("stop talking");
    await settle();
    expect(session.sent).toEqual([]);
    expect(output.spoken).toEqual(["Assistant mode.", "Assistant mode."]);
    expect(output.speaking).toBe(false);
  });

  it("asks before switching to Autopilot by voice, and switches only on a yes (N-04)", async () => {
    const { session, input, output } = setup();
    input.say("autopilot");
    await settle();
    expect(session.mode).toBe("copilot");
    expect(output.spoken.at(-1)).toMatch(/^Switch to Autopilot\?.*Say yes to confirm\.$/);
    input.say("yes");
    await settle();
    expect(session.mode).toBe("autopilot");
    expect(output.spoken.at(-1)).toBe("Autopilot mode.");
    expect(session.sent).toEqual([]);
  });

  it("stays in the current mode when the Autopilot question gets anything but yes", async () => {
    const { session, input, output } = setup();
    input.say("go to autopilot");
    await settle();
    input.say("no");
    await settle();
    expect(session.mode).toBe("copilot");
    expect(output.spoken.at(-1)).toBe("Staying in Copilot mode.");
    expect(session.sent).toEqual([]);

    // Something else entirely: the mode stays, and the request is handled as usual.
    input.say("autopilot");
    await settle();
    input.say("trim the intro");
    await settle();
    expect(session.mode).toBe("copilot");
    expect(session.sent).toEqual(["trim the intro"]);
  });

  it("lowers autonomy at once, without asking", async () => {
    const { session, input } = setup();
    session.mode = "autopilot";
    input.say("copilot mode");
    await settle();
    expect(session.mode).toBe("copilot");
  });

  it("in hands-free mode a bare yes or okay does not approve a plan; apply it does (N-04)", async () => {
    const { session, input, output } = setup({ handsFree: true });
    session.pending = { planId: "p1" };
    for (const text of ["okay", "yes", "sure"]) {
      input.say(text);
      await settle();
    }
    expect(session.sent).toEqual([]);
    expect(output.spoken.at(-1)).toBe("To apply the plan, say apply it. Or say cancel.");
    input.say("apply it");
    await settle();
    expect(session.sent).toEqual(["apply it"]);
  });

  it("without hands-free, a spoken yes approves like typed text", async () => {
    const { session, input } = setup();
    session.pending = { planId: "p1" };
    input.say("yes");
    await settle();
    expect(session.sent).toEqual(["yes"]);
  });

  it("says 'One moment' when the answer is slow", async () => {
    vi.useFakeTimers();
    const { session, input, output } = setup();
    let answer!: (v: { outcome: string; reply: string }) => void;
    session.reply = () => new Promise((r) => (answer = r));
    input.say("make a promo");
    await vi.advanceTimersByTimeAsync(2500);
    expect(output.spoken).toEqual(["One moment."]);
    answer({ outcome: "await_approval", reply: "Here's the plan. Reply yes to apply it." });
    await vi.advanceTimersByTimeAsync(0);
    expect(output.spoken).toEqual(["One moment.", "Here's the plan. Reply yes to apply it."]);
  });

  it("repeats the last answer, not the filler said while preparing the next one", async () => {
    vi.useFakeTimers();
    const { session, input, output } = setup();
    session.reply = () => Promise.resolve({ outcome: "answer", reply: "Two clips." });
    input.say("how many clips");
    await vi.advanceTimersByTimeAsync(0);
    session.reply = () => new Promise(() => undefined);
    input.say("make a promo");
    await vi.advanceTimersByTimeAsync(2500);
    input.say("repeat that");
    await vi.advanceTimersByTimeAsync(0);
    expect(output.spoken).toEqual(["Two clips.", "One moment.", "Two clips."]);
  });

  it("cancels an answer still being prepared after 30 seconds and speaks the turn's own line", async () => {
    vi.useFakeTimers();
    const { session, input, output } = setup();
    let answer!: (v: VoiceTurn) => void;
    session.status = "thinking";
    session.reply = () => new Promise((r) => (answer = r));
    session.cancel = () => {
      session.cancels++;
      answer({ outcome: "failed", reply: "Stopped.", spoken: "Stopped. Nothing was changed." });
    };
    input.say("make a promo");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(session.cancels).toBe(1);
    expect(output.spoken.at(-1)).toBe("That took too long. Stopped. Nothing was changed.");
  });

  it("never cancels an executing plan on the timeout, and reports what really happened (N-03)", async () => {
    vi.useFakeTimers();
    const { session, input, output } = setup();
    let answer!: (v: VoiceTurn) => void;
    session.reply = () => new Promise((r) => (answer = r));
    input.say("add music and apply it");
    session.status = "executing"; // a 40 s music job is running
    await vi.advanceTimersByTimeAsync(30_000);
    expect(session.cancels).toBe(0);
    expect(output.spoken.at(-1)).toBe("Still working on it.");
    await vi.advanceTimersByTimeAsync(10_000);
    answer({ outcome: "execute", reply: "Done: added music.", spoken: "Done. Added music." });
    await vi.advanceTimersByTimeAsync(0);
    expect(output.spoken.at(-1)).toBe("Done. Added music.");
    expect(output.spoken.join(" ")).not.toContain("Nothing was changed");
  });

  it("speaks a partial result as partial, never as 'nothing was changed'", async () => {
    vi.useFakeTimers();
    const { session, input, output } = setup();
    let answer!: (v: VoiceTurn) => void;
    session.reply = () => new Promise((r) => (answer = r));
    input.say("make a promo");
    session.status = "executing";
    await vi.advanceTimersByTimeAsync(31_000);
    answer({
      outcome: "partial",
      reply: "The edit was rolled back. The music I generated is in the media bin.",
      spoken: "I couldn't finish. The music is in the media bin.",
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(output.spoken.at(-1)).toBe("I couldn't finish. The music is in the media bin.");
  });

  it("pressing the mic interrupts speech and drops an answer being prepared, not a running plan", () => {
    const { session, input, output, voice } = setup();
    output.talk();
    session.status = "thinking";
    voice.toggleMic();
    expect(output.speaking).toBe(false);
    expect(session.cancels).toBe(1);
    expect(input.listening).toBe(true);

    input.stop();
    session.status = "executing";
    voice.toggleMic();
    expect(session.cancels).toBe(1); // the plan keeps running
  });

  it("talking over Tantra cuts it off", () => {
    const { input, output } = setup();
    output.talk();
    input.hear("no wait");
    expect(output.speaking).toBe(false);
  });

  it("listens again after a reply in hands-free mode", async () => {
    vi.useFakeTimers();
    const { input } = setup({ handsFree: true });
    input.say("what is on V1");
    await vi.advanceTimersByTimeAsync(300);
    expect(input.starts).toBe(1);
    expect(input.listening).toBe(true);
  });

  it("does not speak when replies are muted, and reports its phase", async () => {
    const { input, output, voice } = setup({ speakReplies: false });
    const phases: string[] = [];
    voice.subscribe((s) => phases.push(s.phase));
    input.start();
    input.say("hello");
    await settle();
    expect(output.spoken).toEqual([]);
    expect(phases).toContain("listening");
    expect(phases).toContain("thinking");
    expect(voice.getState().phase).toBe("idle");
  });
});

// Compile-time check: the real session is a VoiceSession.
export type SessionIsVoiceSession = TantraSession extends VoiceSession ? true : never;
const sessionFits: SessionIsVoiceSession = true;
void sessionFits;
