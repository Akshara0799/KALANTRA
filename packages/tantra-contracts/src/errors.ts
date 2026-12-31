/**
 * Shared error codes. Every system that returns a result to Tantra (editor command
 * bus, job service, model gateway) uses these codes, so Tantra can decide
 * deterministically whether to retry, re-plan, ask the user or stop.
 */
import { z } from "zod";

export const ERRORS_SCHEMA_VERSION = "0.2.0";

export const ErrorCodeSchema = z.enum([
  // Targets
  "CLIP_NOT_FOUND",
  "TRACK_NOT_FOUND",
  "ASSET_NOT_FOUND",
  "ASSET_OFFLINE",
  // Editing
  "TRACK_LOCKED",
  "INVALID_TIME_RANGE",
  "INVALID_ARGUMENT",
  "PRECONDITION_FAILED",
  "OVERLAP_CONFLICT",
  "STALE_REVISION",
  "TRANSACTION_CONFLICT",
  "UNSUPPORTED_OPERATION",
  // Tools and jobs
  "TOOL_UNAVAILABLE",
  "JOB_FAILED",
  // Since 0.2.0: an unknown job id (was JOB_FAILED, audit INT-01).
  "JOB_NOT_FOUND",
  "PROVIDER_TIMEOUT",
  "PROVIDER_QUOTA_EXCEEDED",
  "RATE_LIMITED",
  // Model gateway
  "MODEL_ERROR",
  "MODEL_REFUSAL",
  "MODEL_OUTPUT_INVALID",
  // Governance
  "PERMISSION_DENIED",
  "CONFIRMATION_DENIED",
  "BUDGET_EXCEEDED",
  "CANCELLED",
  // Verification
  "VERIFICATION_MISMATCH",
  "INTERNAL_ERROR",
]);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const TantraErrorSchema = z.object({
  code: ErrorCodeSchema,
  message: z.string(),
  retryable: z.boolean().describe("True when the same request may succeed if retried unchanged."),
  details: z.record(z.string(), z.unknown()).optional(),
});
export type TantraError = z.infer<typeof TantraErrorSchema>;

/** Default retryability per code; producers may override per error. */
export const RETRYABLE_BY_DEFAULT: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  "PROVIDER_TIMEOUT",
  "RATE_LIMITED",
  "MODEL_ERROR",
  "TRANSACTION_CONFLICT",
  "STALE_REVISION",
]);

export function tantraError(
  code: ErrorCode,
  message: string,
  details?: Record<string, unknown>,
): TantraError {
  return { code, message, retryable: RETRYABLE_BY_DEFAULT.has(code), ...(details ? { details } : {}) };
}
