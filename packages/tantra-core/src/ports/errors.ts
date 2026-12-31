import type { TantraError } from "@kalantra/tantra-contracts";

/**
 * Ports reject with PortError so callers always get a typed TantraError
 * (code + retryable) instead of an arbitrary exception.
 */
export class PortError extends Error {
  readonly error: TantraError;

  constructor(error: TantraError) {
    super(`${error.code}: ${error.message}`);
    this.name = "PortError";
    this.error = error;
  }
}

export function isPortError(value: unknown): value is PortError {
  return value instanceof PortError;
}
