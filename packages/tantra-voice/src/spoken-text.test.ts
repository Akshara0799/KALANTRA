import { describe, expect, it } from "vitest";
import { parseVoiceCommand } from "./commands";
import { sentences, toSpeech } from "./spoken-text";

describe("toSpeech", () => {
  it("reads Tantra's replies naturally", () => {
    expect(toSpeech('Done: Trim 3 s from the end of "Opening shot" (15 s -> 12 s).')).toBe(
      'Done: Trim 3 seconds from the end of "Opening shot" (15 seconds to 12 seconds).',
    );
    expect(
      toSpeech("- Set Background Music volume to 30% on A1\n- Place city-broll.mp4 on V1 at 50 s."),
    ).toBe(
      "Set Background Music volume to 30 percent on audio track 1 Place city-broll.mp4 on video track 1 at 50 seconds.",
    );
    expect(toSpeech("**Generate** music at 70 BPM, 1 s long")).toBe(
      "Generate music at 70 beats per minute, 1 second long",
    );
  });

  it("drops internal handles and code", () => {
    expect(toSpeech("Trim the intro (C1) and the music (M3).\n```json\n{}\n```")).toBe(
      "Trim the intro and the music.",
    );
  });
});

describe("sentences", () => {
  it("splits cleaned text into sentences", () => {
    expect(sentences("Here's the plan. It needs your OK! Reply yes?  ")).toEqual([
      "Here's the plan.",
      "It needs your OK!",
      "Reply yes?",
    ]);
    expect(sentences("   ")).toEqual([]);
  });
});

describe("parseVoiceCommand", () => {
  it("handles stop, repeat and mode switches", () => {
    expect(parseVoiceCommand("Stop talking.")).toEqual({ type: "stop" });
    expect(parseVoiceCommand("say that again")).toEqual({ type: "repeat" });
    expect(parseVoiceCommand("Switch to auto-pilot mode")).toEqual({ type: "mode", mode: "autopilot" });
    expect(parseVoiceCommand("co pilot")).toEqual({ type: "mode", mode: "copilot" });
  });

  it("leaves approval and undo words to the session", () => {
    for (const text of ["apply", "yes", "cancel", "undo that", "trim the intro"]) {
      expect(parseVoiceCommand(text, { pendingPlan: true })).toBeUndefined();
    }
    // With a plan waiting, "stop" means "cancel the plan", which the session handles.
    expect(parseVoiceCommand("stop", { pendingPlan: true })).toBeUndefined();
    expect(parseVoiceCommand("stop talking", { pendingPlan: true })).toEqual({ type: "stop" });
  });
});
