/**
 * Kalantra keeps all edit times in integer ticks: 254 016 000 000 per second
 * (`kalantra_time::Tick`). Tantra works in integer frames on the sequence rate
 * (ADR 0008). For every common rate (23.976, 24, 25, 29.97, 30, 50, 59.94, 60)
 * one frame is a whole number of ticks, so frames -> ticks is exact.
 *
 * Products can pass 2^53 (frames x ticks x den), so the arithmetic is in BigInt.
 * Tick values themselves stay below 2^53 for sequences under about 9.9 hours.
 */
import type { Rational } from "@kalantra/tantra-contracts";

export const TICKS_PER_SECOND = 254_016_000_000;
const T = BigInt(TICKS_PER_SECOND);

function divRound(n: bigint, d: bigint): bigint {
  // nearest, halves away from zero; d > 0
  return n >= 0n ? (2n * n + d) / (2n * d) : -((-2n * n + d) / (2n * d));
}

function divFloor(n: bigint, d: bigint): bigint {
  return n >= 0n ? n / d : -((-n + d - 1n) / d);
}

/** Sequence frames -> ticks (nearest tick; exact for the common rates). */
export function framesToTicks(frames: number, rate: Rational): number {
  return Number(divRound(BigInt(Math.trunc(frames)) * T * BigInt(rate.den), BigInt(rate.num)));
}

/** Ticks -> sequence frames. `floor` matches the engine's `FrameRate::frame_at`. */
export function ticksToFrames(ticks: number, rate: Rational, mode: "floor" | "nearest" = "floor"): number {
  const n = BigInt(Math.trunc(ticks)) * BigInt(rate.num);
  const d = T * BigInt(rate.den);
  return Number(mode === "floor" ? divFloor(n, d) : divRound(n, d));
}

/** Frames -> seconds as a float, for the few engine parameters that only take seconds. */
export function framesToSeconds(frames: number, rate: Rational): number {
  return (frames * rate.den) / rate.num;
}

/** Clip gain limits the engine enforces (`mixer::audio_gain` clamps to +-96 dB). */
export const MIN_GAIN_DB = -96;
export const MAX_GAIN_DB = 96;

/** Tantra volume (100 = unity) -> engine clip gain in dB. 0% becomes the engine floor. */
export function percentToDb(percent: number): number {
  if (percent <= 0) return MIN_GAIN_DB;
  return Math.min(MAX_GAIN_DB, Math.max(MIN_GAIN_DB, 20 * Math.log10(percent / 100)));
}

/** Engine clip gain in dB -> Tantra volume, rounded to 0.001 and capped at 200. */
export function dbToPercent(db: number): number {
  if (db <= MIN_GAIN_DB) return 0;
  const percent = Math.round(100 * Math.pow(10, db / 20) * 1000) / 1000;
  return Math.min(200, percent);
}
