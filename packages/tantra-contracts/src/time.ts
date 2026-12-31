/**
 * Time model (ENG-009: rational frame timebase).
 *
 * Rules:
 * - Everything stored or exchanged with the editor is an integer count of frames
 *   at a rational rate. No float seconds in contracts.
 * - Seconds and timecode exist only at the edge facing humans and the LLM.
 *   Conversion is deterministic and lives here, so every team converts the same way.
 * - Media that is not on the sequence timebase (source assets, audio) uses a
 *   RationalTime: an integer value plus its own rate (the OpenTimelineIO model).
 */
import { z } from "zod";

/** A rate as an exact fraction, e.g. 29.97 fps = 30000/1001. */
export const RationalSchema = z
  .object({
    num: z.number().int().positive(),
    den: z.number().int().positive(),
  })
  .describe("Exact rate as a fraction: num/den per second (e.g. 30000/1001 for 29.97 fps).");
export type Rational = z.infer<typeof RationalSchema>;

/** Integer frame index or frame count on the sequence timebase. */
export const FrameSchema = z.number().int().min(0).describe("Integer frame count on the sequence timebase.");
export type Frame = number;

/** Positive frame count (durations). */
export const FrameCountSchema = z.number().int().positive().describe("Positive integer frame count.");

/** A time on a timebase other than the sequence's (source media, audio samples). */
export const RationalTimeSchema = z
  .object({
    value: z.number().int().min(0),
    rate: RationalSchema,
  })
  .describe("Integer time value at its own rate (value / rate seconds).");
export type RationalTime = z.infer<typeof RationalTimeSchema>;

/** Common frame rates. 23.976/29.97/59.94 are the NTSC fractional rates. */
export const FPS = {
  "23.976": { num: 24000, den: 1001 },
  "24": { num: 24, den: 1 },
  "25": { num: 25, den: 1 },
  "29.97": { num: 30000, den: 1001 },
  "30": { num: 30, den: 1 },
  "50": { num: 50, den: 1 },
  "59.94": { num: 60000, den: 1001 },
  "60": { num: 60, den: 1 },
} as const satisfies Record<string, Rational>;

export type RoundingMode = "nearest" | "floor" | "ceil";

// Guards against binary float noise, e.g. 0.1 * 30 = 3.0000000000000004.
const EPSILON = 1e-9;

export function rateToNumber(rate: Rational): number {
  return rate.num / rate.den;
}

export function ratesEqual(a: Rational, b: Rational): boolean {
  return a.num * b.den === b.num * a.den;
}

/** Seconds -> frames. "nearest" rounds half up. Negative input throws. */
export function secondsToFrames(seconds: number, rate: Rational, mode: RoundingMode = "nearest"): Frame {
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new RangeError(
      `secondsToFrames: expected a finite, non-negative number of seconds, got ${seconds}`,
    );
  }
  const exact = (seconds * rate.num) / rate.den;
  switch (mode) {
    case "floor":
      return Math.floor(exact + EPSILON);
    case "ceil":
      return Math.ceil(exact - EPSILON);
    case "nearest":
      return Math.floor(exact + 0.5 + EPSILON);
  }
}

/** Frames -> seconds (float, for display and LLM prompts only). */
export function framesToSeconds(frames: Frame, rate: Rational): number {
  return (frames * rate.den) / rate.num;
}

/** Converts a RationalTime to sequence frames. */
export function rationalTimeToFrames(
  time: RationalTime,
  sequenceRate: Rational,
  mode: RoundingMode = "nearest",
): Frame {
  if (ratesEqual(time.rate, sequenceRate)) return time.value;
  return secondsToFrames(time.value / rateToNumber(time.rate), sequenceRate, mode);
}

/**
 * Nominal (integer) frames per second used for timecode labels:
 * 29.97 -> 30, 23.976 -> 24, 59.94 -> 60.
 */
export function nominalFps(rate: Rational): number {
  return Math.round(rateToNumber(rate));
}

/**
 * Non-drop-frame timecode "HH:MM:SS:FF".
 * Drop-frame timecode (29.97/59.94 DF) is out of scope for the alpha; labels on
 * fractional rates therefore drift from wall-clock time by 0.1%, which is the
 * standard NDF behaviour.
 */
export function formatTimecode(frames: Frame, rate: Rational): string {
  if (!Number.isInteger(frames) || frames < 0)
    throw new RangeError(`formatTimecode: invalid frame ${frames}`);
  const fps = nominalFps(rate);
  const ff = frames % fps;
  const totalSeconds = Math.floor(frames / fps);
  const ss = totalSeconds % 60;
  const mm = Math.floor(totalSeconds / 60) % 60;
  const hh = Math.floor(totalSeconds / 3600);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}:${pad(ff)}`;
}

/** Parses non-drop-frame "HH:MM:SS:FF" (";" accepted as the last separator). */
export function parseTimecode(timecode: string, rate: Rational): Frame {
  const match = /^(\d{2,}):([0-5]\d):([0-5]\d)[:;](\d{2,})$/.exec(timecode.trim());
  if (!match) throw new RangeError(`parseTimecode: expected HH:MM:SS:FF, got "${timecode}"`);
  const [hh, mm, ss, ff] = match.slice(1).map(Number) as [number, number, number, number];
  const fps = nominalFps(rate);
  if (ff >= fps) throw new RangeError(`parseTimecode: frame ${ff} out of range for ${fps} fps`);
  return ((hh * 60 + mm) * 60 + ss) * fps + ff;
}

/** Half-open frame range [start, start + duration). */
export const FrameRangeSchema = z.object({
  startFrame: FrameSchema,
  durationFrames: FrameCountSchema,
});
export type FrameRange = z.infer<typeof FrameRangeSchema>;

export function rangeEnd(range: FrameRange): Frame {
  return range.startFrame + range.durationFrames;
}

export function rangesOverlap(a: FrameRange, b: FrameRange): boolean {
  return a.startFrame < rangeEnd(b) && b.startFrame < rangeEnd(a);
}

export function rangeContains(range: FrameRange, frame: Frame): boolean {
  return frame >= range.startFrame && frame < rangeEnd(range);
}
