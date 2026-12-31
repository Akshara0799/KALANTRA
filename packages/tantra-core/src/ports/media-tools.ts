import type { JobId, MediaJobEvent, MediaJobRequest, MediaJobStatus } from "@kalantra/tantra-contracts";

/**
 * MediaToolsPort: generation and processing jobs (Person 3 capabilities,
 * reached through Person 2's job service).
 *
 * Contract:
 * - submit() is idempotent on request.idempotencyKey: re-submitting returns the
 *   existing job instead of starting (and paying for) a new one. The same key
 *   with a different kind, project or params is rejected with INVALID_ARGUMENT
 *   (maxCostUsd may differ: a re-run after approval drops Autopilot's cap).
 * - A job is complete only when it reaches `succeeded` AND its outputs are
 *   registered project assets (their IDs are in status.result.assetIds).
 * - Methods reject with PortError.
 */
export interface MediaToolsPort {
  submit(request: MediaJobRequest): Promise<MediaJobStatus>;
  get(jobId: JobId): Promise<MediaJobStatus>;
  cancel(jobId: JobId): Promise<MediaJobStatus>;
  subscribe(listener: (event: MediaJobEvent) => void): () => void;
}
