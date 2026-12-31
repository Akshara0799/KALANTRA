/**
 * Plan executor (Work Division 5.6, 5.10; ENG-011, ENG-028; Rules 5 and 6).
 *
 * - Refuses a plan whose project revision is stale (the user edited meanwhile).
 * - Runs the whole plan in ONE editor transaction: one undo step for the user.
 *   The transaction opens at the first edit step, so media jobs that come first
 *   (often minutes long) never block the user. Media outputs are assets outside
 *   the transaction: if a later step fails, edits roll back but paid-for assets
 *   stay in the media bin and are reported as kept.
 * - Before each step: resolves "@step.output" references, parses the input,
 *   re-runs preconditions against the in-progress project, compiles commands and
 *   re-checks permissions against what the user approved.
 * - After each step: runs the tool's verify, global invariants, and a diff check
 *   for changes the editor did not report. Any failure rolls back everything.
 * - Before the transaction opens, checks that the user did not change what the
 *   remaining steps act on while media jobs ran: they were approved against it.
 * - Autopilot limits hold at run time: the whole plan has a deadline, and each
 *   job may spend only what is left of the plan's and the session's budget.
 * - Idempotent per plan id: executing the same plan twice never re-applies it.
 */
import {
  createId,
  isTerminalJobState,
  timelineFingerprint,
  tantraError,
  type AutonomyMode,
  type ChangeSet,
  type CommandResult,
  type EditorCommand,
  type JobId,
  type MediaJobRequest,
  type MediaJobStatus,
  type ProjectSnapshot,
  type StepOutputs,
  type StudioCall,
  type TantraError,
  type TantraPolicy,
  type ToolRegistry,
  type TxId,
  type VerificationResult,
} from "@kalantra/tantra-contracts";
import type { ActionLedger } from "../memory/action-ledger";
import { decide, isStricter, type PermissionStep, type PlanDecision } from "../policy/permission-engine";
import type { Clock } from "../ports/clock";
import { systemClock } from "../ports/clock";
import type { EditorPort } from "../ports/editor";
import type { MediaToolsPort } from "../ports/media-tools";
import type { StudioPort } from "../ports/studio";
import { isPortError } from "../ports/errors";
import { noopTelemetry, type Span, type TelemetryPort } from "../ports/telemetry";
import type { ValidatedPlan, ValidatedStep } from "../validation/plan-validator";
import { resolveRefs } from "../validation/resolve-refs";
import { diffClips, newInvariantViolations, unreportedChanges } from "../verification/invariants";

export type StepStatus = "succeeded" | "failed" | "not_run";

export interface StepOutcome {
  stepId: string;
  tool: string;
  status: StepStatus;
  description: string;
  commands: EditorCommand[];
  results: CommandResult[];
  verification?: VerificationResult;
  invariantViolations: string[];
  outputs?: StepOutputs;
  readResult?: unknown;
  /** Final status of the media job, for media steps. */
  job?: MediaJobStatus;
  error?: TantraError;
  /** Studio steps: the request was made (it may still have failed its check). */
  studioDone?: boolean;
  /** Studio steps: the request that takes it back, when there is one. */
  studioUndo?: StudioCall;
  /** Studio steps: taken back after a later step failed. */
  studioUndone?: boolean;
}

/** Live progress for the UI. */
export interface ProgressEvent {
  stepId: string;
  state: "running" | "succeeded" | "failed";
  description: string;
  /** 0..1 for media jobs that report it. */
  progress?: number;
}

export type ExecutionStatus =
  /** All steps ran, verified, and the transaction committed. */
  | "committed"
  /** A step failed or did not verify; nothing was changed. */
  | "rolled_back"
  /** Stopped by the user; nothing was changed. */
  | "cancelled"
  /** A step turned out riskier than what was approved; nothing was changed. */
  | "needs_approval"
  /** Permission denied, invalid plan or stale project; nothing was run. */
  | "rejected";

export interface ExecutionResult {
  planId: string;
  kind: "edit" | "undo";
  status: ExecutionStatus;
  txId?: string;
  steps: StepOutcome[];
  error?: TantraError;
  /** Present when status = needs_approval: the decision the user must now approve. */
  requiredApproval?: PlanDecision;
  /** Assets produced by media steps; they stay in the project even if edits roll back. */
  keptAssets: Array<{ id: string; name: string }>;
  /** Estimated cost of the media jobs that ran. */
  costUsd: number;
  /** Plan not finished: Studio actions that ran and could not be taken back (still done). */
  studioKept?: string[];
  /** Plan finished: Studio actions undo cannot take back (a saved revision). */
  notUndoable?: string[];
  baseRevision: number;
  finalRevision: number;
  /** Undo only: the change it took back, and the timeline just before (what a redo must restore). */
  reverted?: { txId: TxId; timelineFingerprint: string };
  /**
   * Undo only: the ledger had no record of that change (for example after a
   * reload with a fresh ledger), so the result could not be checked against the
   * timeline's state before that change (audit PER-01).
   */
  unverified?: true;
}

export interface ExecutorDeps {
  editor: EditorPort;
  registry: ToolRegistry;
  policy: TantraPolicy;
  ledger: ActionLedger;
  /** Needed for media tools; plans with media steps fail cleanly without it. */
  media?: MediaToolsPort;
  /** Needed for studio tools (Kalantra Studio, signed in); plans with them fail cleanly without it. */
  studio?: StudioPort;
  clock?: Clock;
  telemetry?: TelemetryPort;
}

export interface ExecuteOptions {
  planId: string;
  /**
   * Prefix of media job idempotency keys (default: planId). Running a plan again
   * after it stopped for approval passes the first run's id, so jobs that already
   * ran are not paid for twice.
   */
  jobKeyPrefix?: string;
  mode: AutonomyMode;
  /** What the user approved, or what was auto-allowed. */
  approved: PlanDecision;
  /** Media spend already incurred in this session (Autopilot's session limit). */
  sessionSpentUsd?: number;
  signal?: AbortSignal;
  onProgress?: (event: ProgressEvent) => void;
}

const MAX_ATTEMPTS = 2;
/** Wait before retrying an editor command (audit REL-07). */
const RETRY_DELAY_MS = 50;
/** Finished runs kept for idempotency (audit PERF-01). */
const MAX_REMEMBERED_RUNS = 50;
/** Inside an open transaction these never succeed on a plain retry (audit REL-07). */
const NOT_RETRIED_IN_TX: ReadonlySet<string> = new Set(["TRANSACTION_CONFLICT", "STALE_REVISION"]);

const EMPTY_CHANGES: ChangeSet = { clipsCreated: [], clipsModified: [], clipsDeleted: [], assetsCreated: [] };

const mergeChanges = (results: CommandResult[]): ChangeSet => ({
  clipsCreated: results.flatMap((r) => r.changes.clipsCreated),
  clipsModified: results.flatMap((r) => r.changes.clipsModified),
  clipsDeleted: results.flatMap((r) => r.changes.clipsDeleted),
  assetsCreated: results.flatMap((r) => r.changes.assetsCreated),
});

class StepFailure extends Error {
  constructor(
    readonly error: TantraError,
    readonly approval?: PlanDecision,
  ) {
    super(error.message);
  }
}

export class PlanExecutor {
  private readonly runs = new Map<string, Promise<ExecutionResult>>();
  private readonly clock: Clock;
  private readonly telemetry: TelemetryPort;

  constructor(private readonly deps: ExecutorDeps) {
    this.clock = deps.clock ?? systemClock;
    this.telemetry = deps.telemetry ?? noopTelemetry;
  }

  /** Runs a plan once. Calling again with the same plan id returns the first result. */
  execute(plan: ValidatedPlan, options: ExecuteOptions): Promise<ExecutionResult> {
    const existing = this.runs.get(options.planId);
    if (existing) return existing;
    const run = this.run(plan, options);
    this.runs.set(options.planId, run);
    // Keep the most recent runs only: a plan id is re-run within a turn or an approval, not later.
    while (this.runs.size > MAX_REMEMBERED_RUNS) this.runs.delete(this.runs.keys().next().value!);
    // A run that threw (an editor or storage error) is not a result: let the plan id run again.
    run.catch(() => this.runs.delete(options.planId));
    return run;
  }

  private async run(plan: ValidatedPlan, options: ExecuteOptions): Promise<ExecutionResult> {
    const span = this.telemetry.startSpan("tantra.execute", {
      planId: options.planId,
      steps: plan.steps.length,
    });
    const isUndo = plan.steps.length === 1 && plan.steps[0]!.tool.binding.kind === "undo";
    const base = (status: ExecutionStatus, error?: TantraError): ExecutionResult => ({
      planId: options.planId,
      kind: isUndo ? "undo" : "edit",
      status,
      steps: [],
      ...(error ? { error } : {}),
      keptAssets: [],
      costUsd: 0,
      baseRevision: plan.baseRevision,
      finalRevision: plan.baseRevision,
    });

    if (!plan.ok)
      return this.finish(
        span,
        base("rejected", tantraError("PRECONDITION_FAILED", plan.issues.map((i) => i.message).join(" "))),
      );
    if (options.approved.decision === "deny") {
      return this.finish(
        span,
        base("rejected", tantraError("PERMISSION_DENIED", "This plan is not allowed in the current mode.")),
      );
    }
    const current = await this.deps.editor.getSnapshot();
    if (current.revision !== plan.baseRevision) {
      return this.finish(
        span,
        base(
          "rejected",
          tantraError(
            "STALE_REVISION",
            "The project changed after this plan was made; it needs to be re-planned.",
          ),
        ),
      );
    }
    return this.finish(
      span,
      isUndo ? await this.runUndo(plan, options, current) : await this.runEdit(plan, options, current, span),
    );
  }

  // ------------------------------------------------------------------ edits

  private async runEdit(
    plan: ValidatedPlan,
    options: ExecuteOptions,
    start: ProjectSnapshot,
    parent?: Span,
  ): Promise<ExecutionResult> {
    const { editor, registry } = this.deps;
    const outcomes: StepOutcome[] = plan.steps.map((s) => ({
      stepId: s.id,
      tool: s.tool.name,
      status: "not_run",
      description: s.preview,
      commands: [],
      results: [],
      invariantViolations: [],
    }));
    const outputs = new Map<string, StepOutputs>();
    const executed: PermissionStep[] = [];
    const kept: string[] = [];
    let costUsd = 0;
    // Undo returns the timeline to how it was when the transaction began, which can
    // differ from the start (the user may edit while a media job runs first).
    let preTimeline = timelineFingerprint(start);

    // The editor transaction opens at the first edit step, so that long media jobs
    // before it never block the user's own editing.
    let txId: TxId | undefined;
    let current = 0;
    const ensureTx = async (): Promise<TxId> => {
      if (txId) return txId;
      const now = await editor.getSnapshot();
      preTimeline = timelineFingerprint(now);
      // The user may edit while media jobs run. The steps left were approved against
      // the clips and tracks as they were (audit COR-01): stop before changing anything.
      if (preTimeline !== timelineFingerprint(start) && userTouched(plan, current, start, now)) {
        throw new StepFailure(
          tantraError(
            "STALE_REVISION",
            "The timeline changed while the media was being made, so the remaining edits no longer match what was approved. Nothing on the timeline was changed.",
          ),
        );
      }
      txId = (await editor.beginTransaction({ label: `Tantra: ${plan.goal}`, origin: "tantra" })).txId;
      return txId;
    };
    // Autopilot runs unattended: the whole plan has a time limit (audit SAF-03).
    const deadline =
      options.mode === "autopilot" ? this.clock.now() + this.deps.policy.autopilot.maxWallClockMs : undefined;

    const finish = async (
      status: ExecutionStatus,
      error?: TantraError,
      approval?: PlanDecision,
    ): Promise<ExecutionResult> => {
      let finalRevision: number;
      if (status === "committed" && txId) {
        try {
          finalRevision = (await editor.commit(txId)).revision;
        } catch (commitError) {
          // The editor could not commit: undo what we did and report it, never leave the transaction open.
          await editor.rollback(txId).catch(() => undefined);
          status = "rolled_back";
          error = isPortError(commitError)
            ? commitError.error
            : tantraError("INTERNAL_ERROR", `The editor could not save the change: ${String(commitError)}`);
          finalRevision = (await editor.getSnapshot()).revision;
        }
      } else if (status === "committed") {
        finalRevision = (await editor.getSnapshot()).revision;
      } else {
        if (txId) await editor.rollback(txId).catch(() => undefined);
        finalRevision = (await editor.getSnapshot()).revision;
      }
      // Studio actions are outside the editor's transaction: an unfinished plan takes them back
      // (newest first); a finished one says which undo cannot take back.
      const studioKept: string[] = [];
      const notUndoable: string[] = [];
      const studioSteps = outcomes.filter((o) => o.studioDone);
      if (status !== "committed") {
        for (const o of [...studioSteps].reverse()) {
          if (o.studioUndo && this.deps.studio) {
            try {
              await this.deps.studio.call(o.studioUndo);
              o.studioUndone = true;
              continue;
            } catch {
              // reported as still done
            }
          }
          studioKept.unshift(o.description);
        }
      } else {
        notUndoable.push(...studioSteps.filter((o) => !o.studioUndo).map((o) => o.description));
      }
      const after = await editor.getSnapshot();
      const result: ExecutionResult = {
        planId: options.planId,
        kind: "edit",
        status,
        ...(txId ? { txId } : {}),
        steps: outcomes,
        ...(error ? { error } : {}),
        ...(approval ? { requiredApproval: approval } : {}),
        keptAssets: kept.map((id) => ({ id, name: after.assets.find((a) => a.id === id)?.name ?? id })),
        costUsd: Number(costUsd.toFixed(4)),
        ...(studioKept.length > 0 ? { studioKept } : {}),
        ...(notUndoable.length > 0 ? { notUndoable } : {}),
        baseRevision: plan.baseRevision,
        finalRevision,
      };
      // The edit stands even if the ledger cannot be written; undo then cannot verify it (PER-01).
      await this.recordLedger(plan, options, result, preTimeline).catch(() => undefined);
      return result;
    };

    const keep = (outcome: StepOutcome) => {
      if (outcome.job?.state !== "succeeded" || !outcome.job.result) return;
      kept.push(...outcome.job.result.assetIds.filter((id) => !start.assets.some((a) => a.id === id)));
      costUsd += outcome.job.estimatedCostUsd ?? 0;
    };

    for (const [index, step] of plan.steps.entries()) {
      const outcome = outcomes[index]!;
      current = index;
      if (options.signal?.aborted)
        return finish("cancelled", tantraError("CANCELLED", "Stopped by the user."));
      if (deadline !== undefined && this.clock.now() >= deadline)
        return finish("rolled_back", overTime(this.deps.policy));
      options.onProgress?.({ stepId: step.id, state: "running", description: outcome.description });
      const stepSpan = this.telemetry.startSpan(
        "tantra.step",
        { stepId: step.id, tool: step.tool.name },
        parent,
      );
      const endStep = () => {
        if (outcome.verification) {
          stepSpan.addEvent("verify", {
            passed: outcome.verification.passed,
            failedChecks: outcome.verification.checks.filter((c) => !c.passed).length,
          });
        }
        if (outcome.job) stepSpan.setAttributes({ jobId: outcome.job.jobId, jobState: outcome.job.state });
        stepSpan.end(
          outcome.status === "succeeded"
            ? { ok: true }
            : { ok: false, message: outcome.error?.code ?? "failed" },
        );
      };
      try {
        await this.runStep(step, outcome, {
          plan,
          options,
          ensureTx,
          outputs,
          executed,
          registry,
          start,
          ...(deadline !== undefined ? { deadline } : {}),
          spentInPlan: () => costUsd,
        });
        outcome.status = "succeeded";
        keep(outcome);
        endStep();
        options.onProgress?.({ stepId: step.id, state: "succeeded", description: outcome.description });
      } catch (error) {
        outcome.status = "failed";
        // A job can succeed and still fail verification; its output exists and may have cost money.
        keep(outcome);
        const failure =
          error instanceof StepFailure
            ? error
            : new StepFailure(
                isPortError(error) ? error.error : tantraError("INTERNAL_ERROR", String(error)),
              );
        outcome.error = failure.error;
        endStep();
        options.onProgress?.({ stepId: step.id, state: "failed", description: outcome.description });
        if (failure.error.code === "CANCELLED") return finish("cancelled", failure.error);
        if (failure.approval) return finish("needs_approval", failure.error, failure.approval);
        return finish("rolled_back", failure.error);
      }
    }

    if (options.signal?.aborted) return finish("cancelled", tantraError("CANCELLED", "Stopped by the user."));
    return finish("committed");
  }

  private async runStep(
    step: ValidatedStep,
    outcome: StepOutcome,
    ctx: {
      plan: ValidatedPlan;
      options: ExecuteOptions;
      ensureTx: () => Promise<TxId>;
      outputs: Map<string, StepOutputs>;
      executed: PermissionStep[];
      registry: ToolRegistry;
      start: ProjectSnapshot;
      deadline?: number;
      spentInPlan: () => number;
    },
  ): Promise<void> {
    const { editor } = this.deps;
    const tool = step.tool;
    const before = await editor.getSnapshot();

    // 1. Late-bound references and input.
    const earlierSteps = new Map(
      ctx.plan.steps
        .slice(0, ctx.plan.steps.indexOf(step))
        .map((s) => [s.id, s.tool.outputNames ?? []] as const),
    );
    const resolved = resolveRefs(tool, step.rawInput, {
      handles: ctx.plan.handles,
      snapshot: before,
      stepOutputs: ctx.outputs,
      earlierSteps,
      allowRawIds: ctx.plan.allowRawIds,
    });
    if (resolved.issues.length > 0 || resolved.deferred) {
      throw new StepFailure(
        tantraError(
          "INVALID_ARGUMENT",
          resolved.issues.map((i) => i.message).join(" ") || "A referenced step output is missing.",
        ),
      );
    }
    const parsed = tool.input.safeParse(resolved.input);
    if (!parsed.success) throw new StepFailure(tantraError("INVALID_ARGUMENT", parsed.error.message));
    const input = parsed.data;
    const toolCtx = { snapshot: before };

    // 2. Preconditions against the in-progress project.
    const blocking = (tool.preconditions?.(input, toolCtx) ?? []).filter((i) => i.blocking);
    if (blocking.length > 0) {
      throw new StepFailure(
        tantraError("PRECONDITION_FAILED", blocking.map((i) => i.message).join(" "), {
          codes: blocking.map((i) => i.code),
        }),
      );
    }
    outcome.description = tool.describeEffect(input, toolCtx);

    // 3. Read tools (some read the editor beyond the snapshot, through EditorPort.query).
    if (tool.binding.kind === "read") {
      const query = editor.query?.bind(editor);
      outcome.readResult = await tool.binding.run(input, query ? { ...toolCtx, query } : toolCtx);
      return;
    }

    // 3b. Kalantra Studio requests: never inside the editor's transaction.
    if (tool.binding.kind === "studio") {
      const studio = this.deps.studio;
      if (!studio) {
        throw new StepFailure(
          tantraError(
            "TOOL_UNAVAILABLE",
            "Sign in to Kalantra Studio to do this (the Tantra panel's account).",
          ),
        );
      }
      const request = tool.binding.call(input, toolCtx);
      // For the server's own check (T-12): the mode, what this does, and whether the user approved.
      const context = {
        mode: ctx.options.mode,
        actionClass: tool.actionClass,
        approved: ctx.options.approved.decision === "approve",
      };
      if (tool.actionClass === "read") {
        outcome.readResult = await studio.call(request, context);
        return;
      }
      const studioStep: PermissionStep = {
        id: step.id,
        actionClass: tool.actionClass,
        origin: step.origin,
        commands: [],
        before,
      };
      this.recheckPermission(step.id, studioStep, ctx);
      let response: unknown;
      try {
        response = await studio.call(request, context);
      } catch (error) {
        const refused = (error as { code?: unknown } | null)?.code === "PERMISSION_DENIED";
        throw new StepFailure(
          tantraError(
            refused ? "PERMISSION_DENIED" : "PRECONDITION_FAILED",
            error instanceof Error ? error.message : String(error),
          ),
        );
      }
      const after = await editor.getSnapshot();
      // It happened on Kalantra Studio: how to take it back is known before it is checked.
      outcome.studioDone = true;
      const undo = tool.studioUndo?.({ input, before, after, changes: EMPTY_CHANGES, response });
      if (undo) outcome.studioUndo = undo;
      outcome.verification = tool.verify!({ input, before, after, changes: EMPTY_CHANGES, response });
      this.assertVerified(outcome);
      if (tool.outputs) {
        outcome.outputs = tool.outputs({ input, before, after, changes: EMPTY_CHANGES, response });
        ctx.outputs.set(step.id, outcome.outputs);
      }
      outcome.readResult = response;
      ctx.executed.push(studioStep);
      return;
    }

    // 4. Compile and re-check permissions with what will really run.
    const commands = tool.binding.kind === "editor" ? tool.binding.compile(input, toolCtx) : [];
    outcome.commands = commands;
    const estimate = tool.estimate?.(input, toolCtx)?.costUsd;
    const permissionStep: PermissionStep = {
      id: step.id,
      actionClass: tool.actionClass,
      origin: step.origin,
      commands,
      before,
      ...(estimate !== undefined ? { estimatedCostUsd: estimate } : {}),
    };
    this.recheckPermission(step.id, permissionStep, ctx);

    // 5a. Media jobs.
    if (tool.binding.kind === "media_job") {
      const job = await this.runMediaJob(step, tool.binding.compile(input, toolCtx), before, ctx);
      outcome.job = job;
      // Later permission checks count what the job reported, not the plan-time estimate.
      if (job.estimatedCostUsd !== undefined && job.estimatedCostUsd !== null)
        permissionStep.estimatedCostUsd = job.estimatedCostUsd;
      const after = await editor.getSnapshot();
      const changes = EMPTY_CHANGES;
      outcome.verification = tool.verify!({ input, before, after, changes, job });
      // Media jobs only register assets, and the timeline stays open to the user while
      // they run, so clip changes in this window are the user's, not the job's.
      outcome.invariantViolations = newInvariantViolations(before, after);
      this.assertVerified(outcome);
      if (tool.outputs) {
        outcome.outputs = tool.outputs({ input, before, after, changes, job });
        ctx.outputs.set(step.id, outcome.outputs);
      }
      ctx.executed.push(permissionStep);
      return;
    }
    if (tool.binding.kind !== "editor") {
      throw new StepFailure(tantraError("UNSUPPORTED_OPERATION", `${tool.name} cannot run inside a plan.`));
    }

    // 5b. Editor commands, retrying transient failures once.
    const txId = await ctx.ensureTx();
    for (const command of commands) {
      let result: CommandResult | undefined;
      for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        result = await editor.execute(txId, command);
        if (result.status === "success" || !result.error?.retryable) break;
        if (NOT_RETRIED_IN_TX.has(result.error.code) || attempt === MAX_ATTEMPTS) break;
        await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS * attempt));
      }
      outcome.results.push(result!);
      if (result!.status !== "success") {
        throw new StepFailure(result!.error ?? tantraError("INTERNAL_ERROR", `${command.type} failed.`));
      }
    }

    // 6. Verify.
    const after = await editor.getSnapshot();
    const changes = mergeChanges(outcome.results);
    outcome.verification = tool.verify!({ input, before, after, changes });
    outcome.invariantViolations = [
      ...newInvariantViolations(before, after),
      ...unreportedChanges(diffClips(before, after), changes).map(
        (id) => `Clip ${id} changed but was not reported.`,
      ),
    ];
    this.assertVerified(outcome);
    if (tool.outputs) {
      outcome.outputs = tool.outputs({ input, before, after, changes });
      ctx.outputs.set(step.id, outcome.outputs);
    }
    ctx.executed.push(permissionStep);
  }

  /** Stops the plan if what is about to run is riskier than what was approved. */
  private recheckPermission(
    stepId: string,
    step: PermissionStep,
    ctx: { options: ExecuteOptions; executed: PermissionStep[]; start: ProjectSnapshot },
  ): void {
    const now = decide({
      mode: ctx.options.mode,
      policy: this.deps.policy,
      snapshot: ctx.start,
      steps: [...ctx.executed, step],
      ...(ctx.options.sessionSpentUsd !== undefined ? { sessionSpentUsd: ctx.options.sessionSpentUsd } : {}),
    });
    if (now.decision === "deny") {
      const reasons = now.triggered.filter((t) => t.decision === "deny").map((t) => t.reason);
      throw new StepFailure(
        tantraError("PERMISSION_DENIED", reasons.join(" ") || "Not allowed in this mode."),
      );
    }
    const approvedIds = new Set(ctx.options.approved.triggered.map((t) => t.id));
    const newRisks = now.triggered.filter((t) => t.decision !== "allow" && !approvedIds.has(t.id));
    if (isStricter(now.decision, ctx.options.approved.decision) || newRisks.length > 0) {
      throw new StepFailure(
        tantraError(
          "CONFIRMATION_DENIED",
          `Step ${stepId} needs approval: ${[...newRisks.map((t) => t.reason), ...now.limits].join(" ")}`.trim(),
        ),
        now,
      );
    }
  }

  private assertVerified(outcome: StepOutcome): void {
    const verification = outcome.verification!;
    if (verification.passed && outcome.invariantViolations.length === 0) return;
    const failed = verification.checks
      .filter((c) => !c.passed)
      .map((c) => `${c.name}: expected ${c.expected}, got ${c.observed}`);
    throw new StepFailure(
      tantraError("VERIFICATION_MISMATCH", [...failed, ...outcome.invariantViolations].join("; "), {
        checks: verification.checks,
      }),
    );
  }

  /**
   * Submits a media job and waits for a terminal state. The idempotency key is
   * planId:stepId, so a retried or resumed plan never starts a second paid job.
   */
  private async runMediaJob(
    step: ValidatedStep,
    partial: Omit<MediaJobRequest, "projectId" | "idempotencyKey">,
    before: ProjectSnapshot,
    ctx: { options: ExecuteOptions; deadline?: number; spentInPlan: () => number },
  ): Promise<MediaJobStatus> {
    const media = this.deps.media;
    if (!media) throw new StepFailure(tantraError("TOOL_UNAVAILABLE", "Media tools are not connected."));
    const limits = this.deps.policy.autopilot;
    // A plan Autopilot runs on its own may spend only what is left of the plan's and
    // the session's budget, so several jobs cannot each spend up to the whole cap
    // (audit SAF-03). A plan the user approved is not capped by Autopilot's limits.
    const autoRun = ctx.options.mode === "autopilot" && ctx.options.approved.decision === "allow";
    const spent = ctx.spentInPlan();
    const remaining = Math.min(
      limits.maxSpendUsdPerPlan - spent,
      limits.maxSpendUsdPerSession - (ctx.options.sessionSpentUsd ?? 0) - spent,
    );
    const request = {
      ...partial,
      projectId: before.project.id,
      idempotencyKey: `${ctx.options.jobKeyPrefix ?? ctx.options.planId}:${step.id}`,
      ...(autoRun ? { maxCostUsd: Number(Math.max(0, remaining).toFixed(4)) } : {}),
    } as MediaJobRequest;
    const signal = ctx.options.signal;
    // Each job's own limit; in Autopilot also what is left of the plan's.
    const untilDeadline = ctx.deadline !== undefined ? ctx.deadline - this.clock.now() : Infinity;
    const byDeadline = untilDeadline < limits.maxWallClockMs;
    const timeoutMs = Math.max(0, Math.min(limits.maxWallClockMs, untilDeadline));

    let jobId: JobId | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let expired = false;
    let unsubscribe: () => void = () => undefined;
    let onAbort: (() => void) | undefined;
    try {
      const terminal = new Promise<MediaJobStatus>((resolve, reject) => {
        unsubscribe = media.subscribe((event) => {
          if (event.status.jobId !== jobId) return;
          ctx.options.onProgress?.({
            stepId: step.id,
            state: "running",
            description: step.preview,
            ...(event.status.progress !== null ? { progress: event.status.progress } : {}),
          });
          if (isTerminalJobState(event.status.state)) resolve(event.status);
        });
        timer = setTimeout(() => {
          expired = true;
          reject(
            new StepFailure(
              byDeadline
                ? overTime(this.deps.policy)
                : tantraError("PROVIDER_TIMEOUT", "The media job took too long."),
            ),
          );
          // Then cancel it: a job left running keeps billing and could add an asset nobody reports.
          if (jobId) void media.cancel(jobId).catch(() => undefined);
        }, timeoutMs);
        onAbort = () => {
          if (jobId) void media.cancel(jobId).catch(() => undefined);
          reject(new StepFailure(tantraError("CANCELLED", "Stopped by the user.")));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
      });
      // Settled by whichever comes first; never left as an unhandled rejection.
      terminal.catch(() => undefined);

      const submitted = await media.submit(request);
      jobId = submitted.jobId;
      // Stopped (or timed out) while the job was being submitted: cancel the job now that its id is known.
      if (signal?.aborted || expired) void media.cancel(jobId).catch(() => undefined);
      // The job may have finished before its id was known to the listener.
      const current = await media.get(jobId);
      const status = isTerminalJobState(current.state) ? current : await terminal;
      if (status.state === "succeeded") return status;
      throw new StepFailure(
        status.error ??
          tantraError(
            status.state === "cancelled" ? "CANCELLED" : "JOB_FAILED",
            `Media job ${status.state}.`,
          ),
      );
    } finally {
      unsubscribe();
      if (timer) clearTimeout(timer);
      if (onAbort) signal?.removeEventListener("abort", onAbort);
    }
  }

  // ------------------------------------------------------------------ undo

  private async runUndo(
    plan: ValidatedPlan,
    options: ExecuteOptions,
    before: ProjectSnapshot,
  ): Promise<ExecutionResult> {
    const step = plan.steps[0]!;
    const binding = step.tool.binding;
    const outcome: StepOutcome = {
      stepId: step.id,
      tool: step.tool.name,
      status: "failed",
      description: step.preview,
      commands: [],
      results: [],
      invariantViolations: [],
    };
    const result = (
      status: ExecutionStatus,
      finalRevision: number,
      error?: TantraError,
    ): ExecutionResult => ({
      planId: options.planId,
      kind: "undo",
      status,
      steps: [outcome],
      ...(error ? { error } : {}),
      keptAssets: [],
      costUsd: 0,
      baseRevision: plan.baseRevision,
      finalRevision,
    });
    if (binding.kind !== "undo" || step.input === undefined) {
      return result("rejected", before.revision, tantraError("INVALID_ARGUMENT", "Invalid undo step."));
    }
    const txId = binding.transaction(step.input) as TxId;
    const record = await this.deps.ledger.findByTx(txId);
    try {
      await this.deps.editor.undo(txId);
    } catch (error) {
      outcome.error = isPortError(error) ? error.error : tantraError("INTERNAL_ERROR", String(error));
      return result("rolled_back", before.revision, outcome.error);
    }
    const after = await this.deps.editor.getSnapshot();
    const observed = timelineFingerprint(after);
    // Without a ledger record the earlier state is unknown: the editor accepted the undo,
    // whether the timeline changed is noted, and the reply says it was not checked (PER-01).
    const check = record
      ? {
          name: "timeline matches its state before that change",
          passed: observed === record.preTimelineFingerprint,
          expected: record.preTimelineFingerprint,
          observed,
        }
      : {
          name: "editor accepted the undo; no record of the earlier state to compare",
          passed: true,
          expected: "undo accepted",
          observed: observed === timelineFingerprint(before) ? "timeline unchanged" : "timeline changed",
        };
    outcome.verification = { passed: check.passed, checks: [check] };
    outcome.invariantViolations = newInvariantViolations(before, after);
    outcome.status =
      outcome.verification.passed && outcome.invariantViolations.length === 0 ? "succeeded" : "failed";
    const final: ExecutionResult = {
      reverted: { txId, timelineFingerprint: timelineFingerprint(before) },
      ...result(
        outcome.status === "succeeded" ? "committed" : "rolled_back",
        after.revision,
        outcome.status === "succeeded"
          ? undefined
          : tantraError("VERIFICATION_MISMATCH", "Undo did not restore the earlier state."),
      ),
      ...(record ? {} : { unverified: true as const }),
    };
    // The undo already happened: a storage error must not report it as failed (audit v2 N-09).
    await this.recordLedger(plan, options, { ...final, txId }, timelineFingerprint(before), "undone").catch(
      () => undefined,
    );
    return final;
  }

  // ------------------------------------------------------------------ helpers

  private async recordLedger(
    plan: ValidatedPlan,
    options: ExecuteOptions,
    result: ExecutionResult,
    preTimelineFingerprint: string,
    statusOverride?: string,
  ): Promise<void> {
    await this.deps.ledger.record({
      planId: options.planId,
      goal: plan.goal,
      status: statusOverride && result.status === "committed" ? statusOverride : result.status,
      ...(result.txId ? { txId: result.txId } : {}),
      baseRevision: result.baseRevision,
      finalRevision: result.finalRevision,
      preTimelineFingerprint,
      steps: result.steps.map((s) => ({
        stepId: s.stepId,
        tool: s.tool,
        status: s.status,
        description: s.description,
      })),
      at: this.clock.isoNow(),
    });
  }

  private finish(span: Span, result: ExecutionResult): ExecutionResult {
    span.setAttributes({ status: result.status, finalRevision: result.finalRevision });
    span.end({
      ok: result.status === "committed",
      ...(result.error ? { message: result.error.message } : {}),
    });
    return result;
  }
}

/**
 * True when the user changed a clip that steps from `fromIndex` on refer to, or
 * any clip on a track they refer to (placements and ripples depend on it).
 */
function userTouched(
  plan: ValidatedPlan,
  fromIndex: number,
  before: ProjectSnapshot,
  after: ProjectSnapshot,
): boolean {
  const diff = diffClips(before, after);
  const changedClips = [...diff.added, ...diff.removed, ...diff.modified];
  if (changedClips.length === 0) return false;
  const trackOf = (snapshot: ProjectSnapshot, clipId: string) =>
    snapshot.sequence.tracks.find((t) => t.clips.some((c) => c.id === clipId))?.id;
  const touched = new Set<string>(changedClips);
  for (const id of changedClips) {
    for (const track of [trackOf(before, id), trackOf(after, id)]) if (track) touched.add(track);
  }
  const targets = new Set<string>();
  const visit = (value: unknown): void => {
    if (typeof value === "string") {
      targets.add(value);
      for (const kind of ["clip", "track"] as const) {
        const id = plan.handles.resolve(value, kind);
        if (id) targets.add(id);
      }
    } else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") Object.values(value).forEach(visit);
  };
  for (const step of plan.steps.slice(fromIndex)) visit(step.rawInput);
  return [...targets].some((t) => touched.has(t));
}

/**
 * After the user edited the project, is a waiting plan still exactly what was
 * approved? Yes when nothing it depends on changed: the clips, tracks and assets
 * its steps name, every clip on those clips' tracks, those tracks' lock, mute
 * and visibility, and the sequence rate. Conservative on purpose: anything else
 * near the plan means it is re-planned, as before.
 */
export function planStillFits(plan: ValidatedPlan, before: ProjectSnapshot, after: ProjectSnapshot): boolean {
  const rate = (s: ProjectSnapshot) => `${s.sequence.rate.num}/${s.sequence.rate.den}`;
  if (rate(before) !== rate(after)) return false;
  const clipIds = new Set<string>();
  const trackIds = new Set<string>();
  const assetIds = new Set<string>();
  const visit = (value: unknown): void => {
    if (typeof value === "string") {
      const clip = plan.handles.resolve(value, "clip") ?? (findClipIn(before, value) ? value : undefined);
      if (clip) clipIds.add(clip);
      const track =
        plan.handles.resolve(value, "track") ??
        (before.sequence.tracks.some((t) => t.id === value) ? value : undefined);
      if (track) trackIds.add(track);
      const asset =
        plan.handles.resolve(value, "asset") ??
        (before.assets.some((a) => a.id === value) ? value : undefined);
      if (asset) assetIds.add(asset);
    } else if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === "object") Object.values(value).forEach(visit);
  };
  for (const step of plan.steps) visit(step.rawInput);
  for (const id of clipIds) {
    const track = before.sequence.tracks.find((t) => t.clips.some((c) => c.id === id));
    if (track) trackIds.add(track.id);
  }
  const trackKey = (s: ProjectSnapshot, id: string) => {
    const t = s.sequence.tracks.find((x) => x.id === id);
    return t ? JSON.stringify([t.kind, t.index, t.locked, t.muted, t.hidden, t.clips]) : "missing";
  };
  for (const id of trackIds) if (trackKey(before, id) !== trackKey(after, id)) return false;
  for (const id of clipIds) if (!findClipIn(after, id)) return false;
  const assetKey = (s: ProjectSnapshot, id: string) =>
    JSON.stringify(s.assets.find((a) => a.id === id) ?? "missing");
  for (const id of assetIds) if (assetKey(before, id) !== assetKey(after, id)) return false;
  return true;
}

const findClipIn = (s: ProjectSnapshot, id: string) =>
  s.sequence.tracks.some((t) => t.clips.some((c) => c.id === id));

/** Autopilot's whole-plan time limit was reached. */
const overTime = (policy: TantraPolicy): TantraError => {
  const ms = policy.autopilot.maxWallClockMs;
  const limit =
    ms >= 60_000 ? `${Math.round(ms / 60_000)} min` : ms >= 1000 ? `${Math.round(ms / 1000)} s` : `${ms} ms`;
  return tantraError(
    "BUDGET_EXCEEDED",
    `The plan ran past Autopilot's time limit (${limit}), so I stopped it and undid its changes.`,
  );
};

/** New plan id. */
export const newPlanId = () => createId<string>("plan");
