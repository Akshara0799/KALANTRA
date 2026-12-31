import type { DatabaseSync } from "node:sqlite";
import {
  type JobId,
  type MediaJobEvent,
  type MediaJobKind,
  type MediaJobRequest,
  type MediaJobStatus,
  tantraError,
} from "@kalantra/tantra-contracts";
import { PortError, type MediaToolsPort } from "@kalantra/tantra-core";
import type { MediaService } from "@kalantra/tantra-gateway";
import { ENGINE_COST_USD } from "@kalantra/tantra-media-engine";
import { makeId } from "./crypto.js";
import { monthlySpendUsd } from "./db.js";
import { orgCapProblem } from "./org-controls.js";

/**
 * Authoritative server-side cost estimate in USD: the media service's own, with the providers
 * it uses (fal.ai video costs four times Gemini Omni), else Person 3's `ENGINE_COST_USD`
 * (video by duration, images by count, music by 30 s chunk…). Never trusts client-supplied costs.
 */
export function estimateJobCostUsd(request: MediaJobRequest, service?: Pick<MediaService, "estimateCostUsd">): number {
  return Number((service ? service.estimateCostUsd(request) : ENGINE_COST_USD[request.kind](request)).toFixed(4));
}

export interface DbMediaPortOptions {
  /** Person 3's live media service (`createMediaService`). When provided, jobs actually execute. */
  service?: MediaService;
  /** Optional callback fired when a job succeeds with registered asset ids. */
  onJobSucceeded?: (projectId: string, jobId: JobId, result: NonNullable<MediaJobStatus["result"]>) => void;
  /**
   * When true and no `service` is attached, inserts a `queued` row instead of refusing with
   * `TOOL_UNAVAILABLE`. Useful only in unit tests verifying DB governance without an engine.
   */
  allowQueuedWithoutEngine?: boolean;
  /** Called after a job's cost is reserved (spend alerts). */
  onSpend?: (projectId: string) => void;
}

function rowToStatus(row: Record<string, unknown>): MediaJobStatus {
  const base: MediaJobStatus = {
    jobId: String(row.id) as JobId,
    kind: String(row.kind) as MediaJobKind,
    state: String(row.status) as MediaJobStatus["state"],
    progress: row.progress === null || row.progress === undefined ? null : Number(row.progress),
    estimatedCostUsd: Number(row.cost_usd ?? 0),
    updatedAt: String(row.updated_at),
  };
  if (row.result_json) {
    base.result = JSON.parse(String(row.result_json));
  }
  if (row.error_json) {
    base.error = JSON.parse(String(row.error_json));
  }
  return base;
}

function isTerminal(state: string): boolean {
  return state === "succeeded" || state === "failed" || state === "cancelled";
}

/**
 * SQLite-backed `MediaToolsPort` with:
 * - Governance enforcement (local-only AI, cloud consent, monthly USD budget)
 * - Idempotency keys (duplicate retries never launch a second paid job)
 * - Dynamic server-side cost (`ENGINE_COST_USD`)
 * - Real execution through Person 3's `createMediaService`
 * - Live SSE event streaming via `subscribe`
 */
export function createDbMediaToolsPort(db: DatabaseSync, options: DbMediaPortOptions = {}): MediaToolsPort {
  const { service, onJobSucceeded, allowQueuedWithoutEngine = false, onSpend } = options;
  const listeners = new Set<(event: MediaJobEvent) => void>();

  const emit = (status: MediaJobStatus) => {
    const event: MediaJobEvent = { type: "job.updated", status };
    for (const listener of [...listeners]) {
      listener(event);
    }
  };

  const applyEngineUpdate = (engineStatus: MediaJobStatus) => {
    const row = db
      .prepare("SELECT * FROM gen_jobs WHERE engine_job_id = ?")
      .get(String(engineStatus.jobId)) as Record<string, unknown> | undefined;
    if (!row) return;

    const dbJobId = String(row.id);
    const prevState = String(row.status);
    // Do not regress a terminal DB status (e.g. already cancelled).
    if (isTerminal(prevState) && !isTerminal(engineStatus.state)) return;

    const ts = engineStatus.updatedAt ?? new Date().toISOString();
    const resultJson = engineStatus.result ? JSON.stringify(engineStatus.result) : null;
    const errorJson = engineStatus.error ? JSON.stringify(engineStatus.error) : null;
    const costUsd =
      engineStatus.state === "failed" || engineStatus.state === "cancelled"
        ? 0
        : (engineStatus.estimatedCostUsd ?? Number(row.cost_usd ?? 0));

    db.prepare(
      `UPDATE gen_jobs
          SET status = ?, progress = ?, cost_usd = ?, result_json = COALESCE(?, result_json), error_json = COALESCE(?, error_json), updated_at = ?
        WHERE id = ?`,
    ).run(engineStatus.state, engineStatus.progress ?? null, costUsd, resultJson, errorJson, ts, dbJobId);

    const updated = db.prepare("SELECT * FROM gen_jobs WHERE id = ?").get(dbJobId) as Record<string, unknown>;
    const mapped = rowToStatus(updated);
    emit(mapped);

    if (prevState !== "succeeded" && engineStatus.state === "succeeded" && engineStatus.result) {
      onJobSucceeded?.(String(row.project_id), dbJobId as JobId, engineStatus.result);
    }
  };

  if (service) {
    service.port.subscribe((event) => {
      applyEngineUpdate(event.status);
    });
  }

  return {
    async submit(request: MediaJobRequest): Promise<MediaJobStatus> {
      const projectId = String(request.projectId);
      const gov = db
        .prepare("SELECT * FROM studio_governance WHERE project_id = ?")
        .get(projectId) as Record<string, unknown> | undefined;

      if (!gov) {
        throw new PortError(tantraError("INVALID_ARGUMENT", "Project not found"));
      }

      // 1. Check idempotency key first so retries never create duplicate paid jobs.
      const existing = db
        .prepare("SELECT * FROM gen_jobs WHERE project_id = ? AND idempotency_key = ?")
        .get(projectId, request.idempotencyKey) as Record<string, unknown> | undefined;

      if (existing) {
        const sameKind = String(existing.kind) === request.kind;
        const sameParams = String(existing.params_json) === JSON.stringify(request.params);
        if (!sameKind || !sameParams) {
          throw new PortError(
            tantraError("INVALID_ARGUMENT", "Idempotency key already used with different kind or params"),
          );
        }
        return rowToStatus(existing);
      }

      // 2. Enforce governance policy before any provider call.
      if (Boolean(gov.local_only_ai) || Boolean(gov.local_only_project)) {
        throw new PortError(
          tantraError("PERMISSION_DENIED", "Cloud media job blocked by local-only AI governance policy"),
        );
      }
      if (!Boolean(gov.cloud_consent_granted)) {
        throw new PortError(
          tantraError("PERMISSION_DENIED", "Cloud generation consent has not been granted"),
        );
      }

      // 3. Authoritative server-side cost (`ENGINE_COST_USD`) + per-request & monthly caps.
      const estimatedCostUsd = estimateJobCostUsd(request, options.service);
      if (request.maxCostUsd !== undefined && estimatedCostUsd > request.maxCostUsd) {
        throw new PortError(
          tantraError(
            "BUDGET_EXCEEDED",
            `Estimated job cost ($${estimatedCostUsd.toFixed(2)}) exceeds maxCostUsd ($${request.maxCostUsd.toFixed(2)})`,
          ),
        );
      }
      const spentThisMonth = monthlySpendUsd(db, projectId);
      const budget = Number(gov.monthly_budget_usd ?? 0);
      if (spentThisMonth + estimatedCostUsd > budget) {
        throw new PortError(
          tantraError(
            "BUDGET_EXCEEDED",
            `Monthly USD budget ($${budget.toFixed(2)}) exceeded (spent $${spentThisMonth.toFixed(2)})`,
          ),
        );
      }

      // The project's organisation may cap the month's spend over all its projects.
      const capProblem = orgCapProblem(db, projectId, estimatedCostUsd);
      if (capProblem) throw new PortError(tantraError("BUDGET_EXCEEDED", capProblem));

      // 4. Refuse cleanly instead of leaving jobs stuck `queued` forever when no engine is mounted.
      if (!service && !allowQueuedWithoutEngine) {
        throw new PortError(
          tantraError(
            "TOOL_UNAVAILABLE",
            "Media engine is not configured on this server (set TANTRA_MEDIA=engine and provider API keys).",
          ),
        );
      }

      const jobId = makeId();
      const ts = new Date().toISOString();

      if (!service) {
        db.prepare(
          `INSERT INTO gen_jobs (id, project_id, idempotency_key, kind, provider, params_json, status, progress, cost_usd, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'managed', ?, 'queued', 0, ?, ?, ?)`,
        ).run(jobId, projectId, request.idempotencyKey, request.kind, JSON.stringify(request.params), estimatedCostUsd, ts, ts);
        onSpend?.(projectId);

        const status: MediaJobStatus = {
          jobId: jobId as JobId,
          kind: request.kind,
          state: "queued",
          progress: 0,
          estimatedCostUsd,
          updatedAt: ts,
        };
        emit(status);
        return status;
      }

      // Hand execution to Person 3's media engine first (so missing FFmpeg or invalid snapshot fails before reserving budget).
      const engineStatus = await service.port.submit({ ...request, maxCostUsd: request.maxCostUsd ?? estimatedCostUsd });
      const initialCost =
        engineStatus.state === "failed" || engineStatus.state === "cancelled" ? 0 : estimatedCostUsd;

      db.prepare(
        `INSERT INTO gen_jobs (id, project_id, engine_job_id, idempotency_key, kind, provider, params_json, status, progress, cost_usd, result_json, error_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'engine', ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        jobId,
        projectId,
        String(engineStatus.jobId),
        request.idempotencyKey,
        request.kind,
        JSON.stringify(request.params),
        engineStatus.state,
        engineStatus.progress ?? 0,
        initialCost,
        engineStatus.result ? JSON.stringify(engineStatus.result) : null,
        engineStatus.error ? JSON.stringify(engineStatus.error) : null,
        ts,
        engineStatus.updatedAt ?? ts,
      );

      const row = db.prepare("SELECT * FROM gen_jobs WHERE id = ?").get(jobId) as Record<string, unknown>;
      const mapped = rowToStatus(row);
      if (initialCost > 0) onSpend?.(projectId);
      emit(mapped);
      if (engineStatus.state === "succeeded" && engineStatus.result) {
        onJobSucceeded?.(projectId, jobId as JobId, engineStatus.result);
      }
      return mapped;
    },

    async get(jobId: JobId): Promise<MediaJobStatus> {
      let row = db
        .prepare("SELECT * FROM gen_jobs WHERE id = ?")
        .get(String(jobId)) as Record<string, unknown> | undefined;
      if (!row) {
        throw new PortError(tantraError("JOB_NOT_FOUND", `Job ${jobId} not found`));
      }
      if (service && row.engine_job_id && !isTerminal(String(row.status))) {
        try {
          const live = await service.port.get(String(row.engine_job_id) as JobId);
          applyEngineUpdate(live);
          row = db.prepare("SELECT * FROM gen_jobs WHERE id = ?").get(String(jobId)) as Record<string, unknown>;
        } catch {
          // Engine may have restarted; return persisted SQLite status.
        }
      }
      return rowToStatus(row);
    },

    async cancel(jobId: JobId): Promise<MediaJobStatus> {
      const row = db
        .prepare("SELECT * FROM gen_jobs WHERE id = ?")
        .get(String(jobId)) as Record<string, unknown> | undefined;
      if (!row) {
        throw new PortError(tantraError("JOB_NOT_FOUND", `Job ${jobId} not found`));
      }
      const current = String(row.status);
      if (isTerminal(current)) {
        return rowToStatus(row);
      }
      if (service && row.engine_job_id) {
        try {
          await service.port.cancel(String(row.engine_job_id) as JobId);
        } catch {
          // Still mark cancelled in SQLite if engine no longer tracks the run.
        }
      }
      const ts = new Date().toISOString();
      db.prepare("UPDATE gen_jobs SET status = 'cancelled', cost_usd = 0, updated_at = ? WHERE id = ?").run(ts, String(jobId));
      const updated = rowToStatus({ ...row, status: "cancelled", cost_usd: 0, updated_at: ts });
      emit(updated);
      return updated;
    },

    subscribe(listener: (event: MediaJobEvent) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
