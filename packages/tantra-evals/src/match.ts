/**
 * Partial argument matching for scenario expectations (see scenario.ts).
 *
 * Numbers that look like times (field names ending in "Sec") are compared after
 * rounding both sides to the sequence frame, so 12.5 and 12.4999 match at 30 fps.
 */
import { secondsToFrames, type Rational } from "@kalantra/tantra-contracts";

export interface MatchFailure {
  field: string;
  expected: unknown;
  actual: unknown;
}

function equalValues(field: string, expected: unknown, actual: unknown, rate: Rational): boolean {
  if (typeof expected === "number" && typeof actual === "number") {
    if (field.endsWith("Sec") && expected >= 0 && actual >= 0) {
      return secondsToFrames(expected, rate) === secondsToFrames(actual, rate);
    }
    return Math.abs(expected - actual) < 1e-6;
  }
  return JSON.stringify(expected) === JSON.stringify(actual);
}

function matchValue(field: string, expected: unknown, actual: unknown, rate: Rational): boolean {
  if (expected && typeof expected === "object" && !Array.isArray(expected)) {
    const op = expected as Record<string, unknown>;
    if ("$contains" in op) {
      return typeof actual === "string" && actual.toLowerCase().includes(String(op.$contains).toLowerCase());
    }
    if ("$includes" in op) {
      return (
        Array.isArray(actual) &&
        Array.isArray(op.$includes) &&
        op.$includes.every((item) => actual.some((a) => equalValues(field, item, a, rate)))
      );
    }
    if ("$oneOf" in op) {
      return Array.isArray(op.$oneOf) && op.$oneOf.some((option) => equalValues(field, option, actual, rate));
    }
  }
  return equalValues(field, expected, actual, rate);
}

/** Returns the fields of `match` that `actual` does not satisfy. Empty = match. */
export function matchArgs(
  actual: Record<string, unknown>,
  match: Record<string, unknown>,
  rate: Rational,
): MatchFailure[] {
  return Object.entries(match)
    .filter(([field, expected]) => !matchValue(field, expected, actual[field], rate))
    .map(([field, expected]) => ({ field, expected, actual: actual[field] }));
}
