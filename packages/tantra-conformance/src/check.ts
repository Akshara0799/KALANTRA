/**
 * A conformance check: one behaviour a port adapter must have for Tantra to be
 * safe on top of it. Checks are plain async functions, so they run under any
 * test framework (Vitest in this repo, whatever the app uses).
 */
import type { ErrorCode } from "@kalantra/tantra-contracts";
import { isPortError } from "@kalantra/tantra-core";

export interface ConformanceCheck {
  /** Stable id, e.g. "editor.rollback-restores". */
  id: string;
  /** What the adapter must do, in one sentence. */
  requirement: string;
  run(): Promise<void>;
}

export class ConformanceFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConformanceFailure";
  }
}

export function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new ConformanceFailure(message);
}

/** Expects the promise to reject with a PortError carrying one of the codes. */
export async function expectPortError(
  promise: Promise<unknown>,
  codes: readonly ErrorCode[],
  what: string,
): Promise<void> {
  try {
    await promise;
  } catch (error) {
    assert(isPortError(error), `${what}: expected a PortError, got ${String(error)}`);
    if (codes.length > 0) {
      assert(
        codes.includes(error.error.code),
        `${what}: expected ${codes.join(" or ")}, got ${error.error.code}`,
      );
    }
    return;
  }
  throw new ConformanceFailure(`${what}: expected a rejection, but it succeeded`);
}

export interface CheckResult {
  id: string;
  requirement: string;
  passed: boolean;
  message?: string;
}

/** Runs checks one after another (they share nothing, but adapters may be single-project). */
export async function runChecks(checks: readonly ConformanceCheck[]): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const check of checks) {
    try {
      await check.run();
      results.push({ id: check.id, requirement: check.requirement, passed: true });
    } catch (error) {
      results.push({
        id: check.id,
        requirement: check.requirement,
        passed: false,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return results;
}
