import { describe, expect, it } from "vitest";
import {
  FPS,
  formatTimecode,
  framesToSeconds,
  parseTimecode,
  rangesOverlap,
  rationalTimeToFrames,
  secondsToFrames,
} from "./time";

describe("secondsToFrames", () => {
  it("converts whole and fractional seconds at integer rates", () => {
    expect(secondsToFrames(5, FPS["30"])).toBe(150);
    expect(secondsToFrames(12.5, FPS["25"])).toBe(313); // 312.5 rounds half up
    expect(secondsToFrames(0.1, FPS["30"])).toBe(3); // not 3.0000000000000004 -> 3
  });

  it("is exact at NTSC fractional rates", () => {
    // 29.97 fps: 1001 seconds hold exactly 30000 frames.
    expect(secondsToFrames(1001, FPS["29.97"])).toBe(30000);
    expect(secondsToFrames(10, FPS["23.976"], "floor")).toBe(239);
    expect(secondsToFrames(10, FPS["23.976"], "ceil")).toBe(240);
  });

  it("supports floor and ceil without float-noise errors", () => {
    expect(secondsToFrames(0.1, FPS["30"], "ceil")).toBe(3);
    expect(secondsToFrames(0.1, FPS["30"], "floor")).toBe(3);
  });

  it("rejects negative and non-finite input", () => {
    expect(() => secondsToFrames(-1, FPS["30"])).toThrow(RangeError);
    expect(() => secondsToFrames(Number.NaN, FPS["30"])).toThrow(RangeError);
  });

  it("round-trips with framesToSeconds", () => {
    for (const rate of Object.values(FPS)) {
      for (const frames of [0, 1, 299, 30000, 123457]) {
        expect(secondsToFrames(framesToSeconds(frames, rate), rate)).toBe(frames);
      }
    }
  });
});

describe("timecode", () => {
  it("formats and parses non-drop-frame timecode", () => {
    expect(formatTimecode(0, FPS["30"])).toBe("00:00:00:00");
    expect(formatTimecode(3723 * 30 + 4, FPS["30"])).toBe("01:02:03:04");
    expect(parseTimecode("01:02:03:04", FPS["30"])).toBe(3723 * 30 + 4);
    expect(parseTimecode("00:00:10;12", FPS["29.97"])).toBe(312);
  });

  it("rejects frames beyond the nominal rate", () => {
    expect(() => parseTimecode("00:00:01:30", FPS["30"])).toThrow(RangeError);
    expect(() => parseTimecode("1:2:3", FPS["30"])).toThrow(RangeError);
  });
});

describe("rationalTimeToFrames", () => {
  it("passes through on the same rate and converts across rates", () => {
    expect(rationalTimeToFrames({ value: 90, rate: FPS["30"] }, FPS["30"])).toBe(90);
    // 10 s of 48 kHz audio on a 25 fps sequence.
    expect(rationalTimeToFrames({ value: 480000, rate: { num: 48000, den: 1 } }, FPS["25"])).toBe(250);
  });
});

describe("ranges", () => {
  it("treats ranges as half-open", () => {
    expect(rangesOverlap({ startFrame: 0, durationFrames: 10 }, { startFrame: 10, durationFrames: 5 })).toBe(
      false,
    );
    expect(rangesOverlap({ startFrame: 0, durationFrames: 11 }, { startFrame: 10, durationFrames: 5 })).toBe(
      true,
    );
  });
});
