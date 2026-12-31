/**
 * TantraSession: one conversation with Tantra about one open project.
 *
 * Per turn: pre-route (approve / reject / undo) -> context -> understand ->
 * resolve references (or ask) -> plan (or ask / answer / decline) -> validate ->
 * decide permissions -> execute, propose, suggest or refuse -> report -> update
 * conversation focus.
 *
 * Status is a small typed state machine; the UI subscribes to state snapshots.
 * Every turn produces a TurnRecord, which the eval runner judges.
 */
import { z } from "zod";
import {
  DEFAULT_POLICY,
  createId,
  toManifest,
  type AutonomyMode,
  type Decision,
  type EditorEvent,
  type ModelMessage,
  type ModelStreamEvent,
  type ProjectSnapshot,
  type StudioCall,
  type TantraPolicy,
  type ToolManifest,
  type ToolRegistry,
  type TxId,
  timelineFingerprint,
} from "@kalantra/tantra-contracts";
import { EMPTY_FOCUS, renderContext, type FocusMemory } from "../context/context-pack";
import { buildHandles, idsToHandles, nameHandles, type HandleMap } from "../context/handles";
import { earlierReply } from "../context/untrusted";
import {
  PlanExecutor,
  newPlanId,
  planStillFits,
  type ExecutionResult,
  type ProgressEvent,
} from "../execution/executor";
import { ActionLedger } from "../memory/action-ledger";
import { createMemoryStorage } from "../memory/memory-storage";
import { makePlan } from "../planning/planner";
import { decide, permissionSteps, type PlanDecision } from "../policy/permission-engine";
import { systemClock, type Clock } from "../ports/clock";
import type { EditorPort, SimulateCommands } from "../ports/editor";
import { isPortError } from "../ports/errors";
import type { MediaToolsPort } from "../ports/media-tools";
import type { StudioPort } from "../ports/studio";
import type { ModelPort } from "../ports/model";
import type { StoragePort } from "../ports/storage";
import { noopTelemetry, type Span, type TelemetryPort } from "../ports/telemetry";
import { answer } from "../reporting/answer";
import { failureFeedback, guardReplanSpend, isReplannable, markReplanOrigins } from "../execution/replan";
import {
  approvalReasons,
  executionMessage,
  firstAttemptMessage,
  listOfSteps,
  proposalMessage,
  quoteErrorText,
  refusalMessage,
  suggestionMessage,
} from "../reporting/reporter";
import { spokenReply } from "../reporting/spoken";
import {
  deleteAndChange,
  describeResolved,
  phantomReferences,
  referencesToResolve,
  resolveReferences,
  type Clarification,
  type ResolvedReference,
} from "../resolution/reference-resolver";
import { claimsEdit, NO_CHANGE_MADE } from "../reporting/claims";

/** A model-written reply that claims an edit is replaced: nothing was committed in that path. */
import { preRoute, understand, type Understanding } from "../understanding/understand";
import type { Intent } from "../understanding/intents";
import { validatePlan, type ValidatedPlan } from "../validation/plan-validator";

export type SessionStatus = "idle" | "thinking" | "awaiting_approval" | "executing";

export type TurnOutcome =
  | "execute"
  | "clarify"
  | "suggest"
  | "await_approval"
  | "refuse"
  | "answer"
  | "failed"
  /** Edits rolled back, but generated assets were kept and reported. */
  | "partial"
  | "declined"
  | "cancelled";

export interface PlanView {
  planId: string;
  goal: string;
  steps: Array<{ id: string; tool: string; description: string }>;
  decision: Decision;
  reasons: string[];
  /**
   * The user changed the project after this plan was made: approving checks it
   * against the new project first, and makes a new plan if it no longer fits.
   */
  projectChanged?: true;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  kind: "text" | "plan" | "suggestion" | "clarification" | "result" | "error";
  text: string;
  plan?: PlanView;
  /** Clip IDs the UI can highlight, e.g. clarification candidates. */
  candidates?: string[];
  at: string;
}

export interface TurnRecord {
  request: string;
  outcome: TurnOutcome;
  understanding?: Understanding;
  resolved?: ResolvedReference[];
  clarification?: Clarification | { reason: string; question: string; candidates: string[] };
  plan?: ValidatedPlan;
  decision?: PlanDecision;
  execution?: ExecutionResult;
  /** The failed, rolled-back run that led to a replan in this turn. */
  firstAttempt?: ExecutionResult;
  reply: string;
  /** One or two sentences for the voice, built from the same result as the reply (ADR 0011). */
  spoken: string;
  /**
   * The model's text claimed an edit that nothing supports, and was replaced with
   * NO_CHANGE_MADE before the user saw it. Evals count it as a model failure.
   */
  claimRewritten?: true;
  modelCalls: number;
  costUsd: number;
  /** Timings, tokens and cache use, for the latency and cost targets (EVALS.md). */
  metrics: TurnMetrics;
}

/** One model call as the session saw it. Times are client-side, from the session timer. */
export interface CallMetrics {
  route: string;
  model?: string;
  outcome: "done" | "error" | "incomplete";
  /** From the request to the first streamed event (the "first token" for text). */
  firstEventMs?: number;
  durationMs: number;
  /** The gateway's own latency for the call, when it reported one. */
  serverLatencyMs?: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** Undefined when the gateway has no price for the model. */
  costUsd?: number;
}

export interface TurnMetrics {
  durationMs: number;
  calls: CallMetrics[];
}

export interface SessionState {
  status: SessionStatus;
  mode: AutonomyMode;
  messages: readonly ChatMessage[];
  pending?: PlanView;
  /** Live step progress while a plan executes. */
  progress?: ProgressEvent[];
}

/** One change in the history panel, built from the action ledger. */
export interface HistoryEntry {
  /** The plan's id (unique per run). */
  id: string;
  txId?: string;
  /** What the plan set out to do, with names instead of handles. */
  goal: string;
  /** applied = committed and still in place; undone = later undone; not_applied = rolled back, cancelled or refused. */
  status: "applied" | "undone" | "not_applied";
  steps: Array<{ description: string; status: string }>;
  at: string;
  /** The newest applied change: the one "Undo that." would undo. */
  canUndo: boolean;
}

export interface TantraSessionOptions {
  editor: EditorPort;
  model: ModelPort;
  /** Media job service; without it, media tools fail cleanly. */
  media?: MediaToolsPort;
  /** Kalantra Studio for studio tools (review links, invites, revisions, the AI policy). */
  studio?: StudioPort;
  registry: ToolRegistry;
  policy?: TantraPolicy;
  storage?: StoragePort;
  /**
   * Keys the saved conversation and action ledger. Required with `storage`, so
   * two projects never share a thread or an undo record (audit v2 N-07).
   */
  projectId?: string;
  mode?: AutonomyMode;
  clock?: Clock;
  /**
   * Milliseconds from any origin, used only to measure latency. Defaults to the clock.
   * Evals pin the clock for reproducible records and pass performance.now here.
   */
  timer?: () => number;
  telemetry?: TelemetryPort;
  /** How many earlier messages are sent to the model. */
  historyMessages?: number;
  /** Seed the conversation (evals, restored sessions). */
  initialFocus?: FocusMemory;
  initialHistory?: ModelMessage[];
  /**
   * Editor commands that may fit a request, given to the planner with the request (the real
   * editor's catalog: the planner cannot run a command it does not know the name of).
   */
  commandHints?: (request: string) => string | undefined;
  /**
   * Questions go through the planner, which may read the editor (editor.query, studio lists)
   * before answering, instead of being answered from the project overview alone.
   */
  questionsUsePlanner?: boolean;
}

/**
 * The conversation as saved through StoragePort under `tantra:<projectId>:thread`
 * after every turn (audit PER-01), with a plan waiting for approval (T-14).
 */
export interface SavedThread {
  version: 1;
  messages: ChatMessage[];
  focus: FocusMemory;
  /**
   * No longer written or read: the Autopilot spend limit counts one session, which
   * is one page load (audit v2 N-08). Older saved threads may still carry it.
   */
  paidJobs?: [string, number][];
  /**
   * The plan waiting for approval, so a reload or another computer can still approve or reject
   * it (docs/PRODUCTION_V1.md T-14). Tools are kept by name and handles are rebuilt from the
   * project the plan was made against.
   */
  pending?: SavedPending;
  /**
   * The plan that was running when this was saved (T-15): kept while it runs, cleared when it
   * ends. Found on restore, it means the window or tab closed mid-run; Tantra reports it.
   */
  running?: SavedPending;
}

/** A pending plan as stored: plain data only. */
interface SavedPending {
  mode: AutonomyMode;
  view: PlanView;
  planId: string;
  request: string;
  decision: PlanDecision;
  resolved: ResolvedReference[];
  understanding?: Understanding;
  replanned: boolean;
  jobKey?: string;
  snapshot: ProjectSnapshot;
  plan: Omit<ValidatedPlan, "handles" | "steps"> & {
    steps: Array<Omit<ValidatedPlan["steps"][number], "tool" | "previewBefore"> & { tool: string }>;
  };
}

/**
 * What `restore()` accepts. Stored data can be corrupt or from an older version:
 * anything that does not match starts an empty conversation instead of crashing
 * the panel (audit v2 N-07). Plan views are kept as they were saved.
 */
const SavedThreadSchema = z.object({
  version: z.literal(1),
  messages: z.array(
    z.object({
      id: z.string(),
      role: z.enum(["user", "assistant"]),
      kind: z.enum(["text", "plan", "suggestion", "clarification", "result", "error"]),
      text: z.string(),
      plan: z.unknown().optional(),
      candidates: z.array(z.string()).optional(),
      at: z.string(),
    }),
  ),
  focus: z.object({ clipIds: z.array(z.string()), assetIds: z.array(z.string()) }),
  pending: z.unknown().optional(),
  running: z.unknown().optional(),
});

/** Messages kept in a saved thread. */
const SAVED_MESSAGES = 200;

interface PendingPlan {
  view: PlanView;
  validated: ValidatedPlan;
  decision: PlanDecision;
  planId: string;
  request: string;
  resolved: ResolvedReference[];
  handles: HandleMap;
  understanding?: Understanding;
  /** This plan is already the turn's one replan; a failure is reported, not re-planned. */
  replanned: boolean;
  /**
   * Job keys of the run that stopped for approval. Approving runs the same plan
   * again under a new plan id but with these keys, so media jobs that already ran
   * are returned by the job service, not submitted (and paid for) again.
   */
  jobKey?: string;
  /** The run that stopped for approval, when it kept generated media: a re-plan must reuse it (audit v2 N-02). */
  stoppedRun?: ExecutionResult;
  /** The project the plan was made against (its baseRevision), to re-check it after a user edit. */
  snapshot?: ProjectSnapshot;
}

const ALL_EDIT_INTENTS: Intent[] = ["multi_step_workflow"];

export class TantraSession {
  private status: SessionStatus = "idle";
  private mode: AutonomyMode;
  private messages: ChatMessage[] = [];
  private history: ModelMessage[];
  private focus: FocusMemory;
  private pending: PendingPlan | undefined;
  /** A mode change asked for while a turn was running (audit COR-02). */
  private queuedMode: AutonomyMode | undefined;
  private progress: ProgressEvent[] | undefined;
  private abort: AbortController | undefined;
  private readonly listeners = new Set<(state: SessionState) => void>();
  private readonly executor: PlanExecutor;
  private readonly policy: TantraPolicy;
  private readonly clock: Clock;
  private readonly timer: () => number;
  private readonly simulate: SimulateCommands | undefined;
  private readonly telemetry: TelemetryPort;
  private readonly manifests = new Map<string, ToolManifest>();
  private readonly model: ModelPort;
  private calls = this.newTurnCalls();
  /** Set during a turn whose first plan failed and was re-planned. */
  private firstAttempt: ExecutionResult | undefined;
  /** Said before the reply when steps the user never asked for were left out of a plan. */
  private ignoredNote: string | undefined;
  /** The plan being executed, as saved while it runs (T-15). */
  private running: PendingPlan | undefined;
  /**
   * The Kalantra Studio side of Tantra's latest finished plan (T-13): how to take back what it
   * did there, what cannot be taken back, and its editor transaction. "Undo" takes these back
   * before (or instead of) the editor change. Kept for this session only.
   */
  private lastStudio:
    | { undos: Array<{ call: StudioCall; description: string }>; notUndoable: string[]; txId?: string }
    | undefined;
  /** The change "undo" took back last, for "redo". Kept for this session only. */
  private lastUndone: { txId: TxId; timelineFingerprint: string } | undefined;
  /** The change whose Kalantra Studio part was taken back too: a redo brings back only the timeline. */
  private undoneOnStudio: string | undefined;
  /** Set when this turn's model text was rewritten by the claim guard. */
  private claimRewritten = false;
  /** Tantra committed a change (or kept generated media) earlier in this session. */
  private changedBefore = false;
  /** Media jobs paid for in this session, by job id (a re-run reuses a job: counted once). */
  private readonly paidJobs = new Map<string, number>();
  /** Thread saves run one after another, in order. */
  private saving: Promise<void> = Promise.resolve();
  private readonly stopListening: () => void;
  private readonly ledger: ActionLedger;
  /** The running turn's span: model calls are its children. */
  private turnSpan: Span | undefined;

  constructor(private readonly options: TantraSessionOptions) {
    if (options.storage && !options.projectId) {
      throw new Error("TantraSession: pass projectId with storage, so projects don't share a saved thread.");
    }
    this.mode = options.mode ?? (options.policy ?? DEFAULT_POLICY).defaultMode;
    this.policy = options.policy ?? DEFAULT_POLICY;
    this.clock = options.clock ?? systemClock;
    const clock = this.clock;
    this.timer = options.timer ?? (() => clock.now());
    const editor = options.editor;
    this.simulate = editor.simulate
      ? (snapshot, commands) => editor.simulate!(snapshot, commands)
      : undefined;
    this.telemetry = options.telemetry ?? noopTelemetry;
    this.focus = options.initialFocus ?? EMPTY_FOCUS;
    this.history = [...(options.initialHistory ?? [])];
    this.model = this.countingModel(options.model);
    this.ledger = new ActionLedger(options.storage ?? createMemoryStorage(), options.projectId ?? "project");
    this.executor = new PlanExecutor({
      editor: options.editor,
      registry: options.registry,
      policy: this.policy,
      ledger: this.ledger,
      ...(options.media ? { media: options.media } : {}),
      ...(options.studio ? { studio: options.studio } : {}),
      clock: this.clock,
      telemetry: this.telemetry,
    });
    this.stopListening = editor.subscribe((event) => this.onEditorEvent(event));
  }

  /** Stops listening to the editor (when the panel or project closes). */
  dispose(): void {
    this.stopListening();
  }

  /**
   * Editor events (audit INT-02). A user edit marks a waiting plan as made for
   * an older project and drops clips that no longer exist from the focus; a
   * closed project stops the running turn and drops the waiting plan.
   */
  private onEditorEvent(event: EditorEvent): void {
    if (event.type === "project.closed") {
      this.cancel();
      if (this.pending) {
        this.pending = undefined;
        if (!this.busy()) this.setStatus("idle");
      }
      return;
    }
    if (event.type !== "project.changed" || event.origin !== "user") return;
    if (this.pending && !this.pending.view.projectChanged) {
      this.pending = { ...this.pending, view: { ...this.pending.view, projectChanged: true } };
      this.emit();
    }
    if (this.busy() || this.focus.clipIds.length === 0) return;
    void this.options.editor
      .getSnapshot()
      .then((snapshot) => {
        if (this.busy()) return;
        const exists = new Set<string>(snapshot.sequence.tracks.flatMap((t) => t.clips.map((c) => c.id)));
        const kept = this.focus.clipIds.filter((id) => exists.has(id));
        if (kept.length !== this.focus.clipIds.length) this.focus = { ...this.focus, clipIds: kept };
      })
      .catch(() => undefined);
  }

  // ------------------------------------------------------------------ public API

  getState(): SessionState {
    return {
      status: this.status,
      mode: this.mode,
      messages: [...this.messages],
      ...(this.pending ? { pending: this.pending.view } : {}),
      ...(this.progress ? { progress: [...this.progress] } : {}),
    };
  }

  subscribe(listener: (state: SessionState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Changes the autonomy mode. While a turn is running the change waits until the
   * turn ends, so a turn never runs under two modes and a second turn cannot
   * start alongside it (audit COR-02). A plan waiting for approval was judged
   * under the old mode, so it is dropped.
   */
  setMode(mode: AutonomyMode): void {
    if (this.busy()) {
      this.queuedMode = mode === this.mode ? undefined : mode;
      return;
    }
    if (mode === this.mode) return;
    this.mode = mode;
    if (this.pending) {
      this.pending = undefined;
      this.say(
        "text",
        "Mode changed, so I dropped the plan that was waiting. Ask again if you still want it.",
      );
      this.saveThread();
      this.setStatus("idle");
    } else this.emit();
  }

  private busy(): boolean {
    return this.status === "thinking" || this.status === "executing";
  }

  private stillWorking(request: string): TurnRecord {
    return this.record({ request, outcome: "failed", reply: "I'm still working on the previous request." });
  }

  /**
   * Loads the conversation saved for this project (only when a `storage` was
   * given). Call it before the first turn; it does nothing once the
   * conversation has started. Returns true when a saved thread was loaded.
   */
  async restore(): Promise<boolean> {
    const storage = this.options.storage;
    if (!storage || this.busy() || this.messages.length > 0) return false;
    let stored: unknown;
    try {
      stored = await storage.get<unknown>(this.threadKey());
    } catch {
      return false;
    }
    const saved = SavedThreadSchema.safeParse(stored);
    if (!saved.success || this.messages.length > 0) return false;
    this.messages = saved.data.messages as ChatMessage[];
    this.focus = saved.data.focus;
    this.pending = this.revivePending(saved.data.pending);
    if (saved.data.running !== undefined) await this.reportInterrupted(saved.data.running);
    if (this.pending) this.setStatus("awaiting_approval");
    else this.emit();
    return true;
  }

  /**
   * A plan was running when the window or tab closed (T-15). Tantra says what became of it:
   * finished (its change is in the project); stopped with nothing changed (offered again, to
   * approve with "yes": it is checked against the project as it is now, and media jobs that
   * already ran are not paid for again); or the project changed since (not run again by itself).
   */
  private async reportInterrupted(stored: unknown): Promise<void> {
    const goal = (stored as SavedPending | undefined)?.plan?.goal;
    const named = typeof goal === "string" && goal.trim() ? `"${goal.trim()}"` : "your last request";
    let snapshot: ProjectSnapshot | undefined;
    try {
      snapshot = await this.options.editor.getSnapshot();
    } catch {
      snapshot = undefined;
    }
    const revived = this.revivePending(stored);
    const base = (stored as SavedPending | undefined)?.plan?.baseRevision;
    const finished =
      typeof goal === "string" &&
      (snapshot?.recentActions ?? []).some((a) => a.origin === "tantra" && a.label === `Tantra: ${goal}`);
    let text: string;
    if (finished) {
      text = `Before this panel closed, I finished ${named}.`;
    } else if (snapshot && snapshot.revision === base) {
      if (revived) {
        this.pending = revived;
        text = `When this panel closed, I was in the middle of ${named}. It stopped before changing anything. Reply "yes" to run it now, or "no" to drop it.`;
      } else {
        text = `When this panel closed, I was in the middle of ${named}. It stopped before changing anything. Ask again if you still want it.`;
      }
    } else {
      text = `When this panel closed, I was in the middle of ${named}, and the project has changed since, so I won't run it again by myself. Ask again if you still want it.`;
    }
    this.say("text", text);
    this.saveThread();
  }

  /** The waiting plan as plain data, when it can be kept (not a run stopped mid-way). */
  private storablePending(p: PendingPlan | undefined): SavedPending | undefined {
    if (!p || !p.snapshot || p.stoppedRun) return undefined;
    const { handles: _handles, steps, ...plan } = p.validated;
    return {
      mode: this.mode,
      view: p.view,
      planId: p.planId,
      request: p.request,
      decision: p.decision,
      resolved: p.resolved,
      ...(p.understanding ? { understanding: p.understanding } : {}),
      replanned: p.replanned,
      ...(p.jobKey ? { jobKey: p.jobKey } : {}),
      snapshot: p.snapshot,
      plan: {
        ...plan,
        steps: steps.map(({ tool, previewBefore: _before, ...step }) => ({ ...step, tool: tool.name })),
      },
    };
  }

  /**
   * A stored waiting plan back as it was, or undefined when it cannot be trusted: another mode,
   * a tool this session does not have, or data that does not read. Approving it still checks it
   * against the project as it is now (recheckAfterUserEdit, then the executor's stale check).
   */
  private revivePending(stored: unknown): PendingPlan | undefined {
    try {
      const p = stored as SavedPending | undefined;
      if (!p || p.mode !== this.mode || !p.snapshot || !Array.isArray(p.plan?.steps)) return undefined;
      const steps: ValidatedPlan["steps"] = [];
      for (const step of p.plan.steps) {
        const tool = this.options.registry.get(step.tool);
        if (!tool) return undefined;
        steps.push({ ...step, tool });
      }
      const handles = buildHandles(p.snapshot);
      return {
        view: p.view,
        validated: { ...p.plan, handles, steps },
        decision: p.decision,
        planId: p.planId,
        request: p.request,
        resolved: p.resolved,
        handles,
        ...(p.understanding ? { understanding: p.understanding } : {}),
        replanned: p.replanned,
        ...(p.jobKey ? { jobKey: p.jobKey } : {}),
        snapshot: p.snapshot,
      };
    } catch {
      return undefined;
    }
  }

  /**
   * Tantra's changes to this project, newest first, from the action ledger (the
   * history panel). Runs that stopped for approval are left out: they come back
   * as the approved run. A storage error gives an empty list, never a throw.
   */
  async changeHistory(limit = 50): Promise<HistoryEntry[]> {
    let entries: Awaited<ReturnType<ActionLedger["list"]>>;
    let snapshot: ProjectSnapshot;
    try {
      [entries, snapshot] = await Promise.all([this.ledger.list(), this.options.editor.getSnapshot()]);
    } catch {
      return [];
    }
    const handles = buildHandles(snapshot);
    // A change undone and then redone has two "committed" entries: the newest entry decides.
    const latest = new Map<string, string>();
    const listed = new Set<string>();
    const items: HistoryEntry[] = [];
    for (const e of [...entries].reverse()) {
      if (e.txId && (e.status === "undone" || e.status === "committed") && !latest.has(e.txId))
        latest.set(e.txId, e.status);
      if (e.status === "undone" || e.status === "needs_approval") continue;
      const applied = e.status === "committed";
      if (applied && e.txId) {
        if (listed.has(e.txId)) continue;
        listed.add(e.txId);
      }
      items.push({
        id: e.planId,
        ...(e.txId ? { txId: e.txId } : {}),
        goal: nameHandles(e.goal, handles, snapshot),
        status: applied ? (e.txId && latest.get(e.txId) === "undone" ? "undone" : "applied") : "not_applied",
        steps: e.steps.map((s) => ({ description: s.description, status: s.status })),
        at: e.at,
        canUndo: false,
      });
    }
    const newest = items.find((i) => i.status === "applied");
    if (newest) newest.canUndo = true;
    return items.slice(0, limit);
  }

  /** Resolves when every thread save started so far has finished. */
  whenSaved(): Promise<void> {
    return this.saving;
  }

  private threadKey(): string {
    return `tantra:${this.options.projectId ?? "project"}:thread`;
  }

  /** Saves the conversation after a turn. A storage error never fails the turn. */
  private saveThread(): void {
    const storage = this.options.storage;
    if (!storage) return;
    const pending = this.storablePending(this.pending);
    const running = this.running ? this.storablePending(this.running) : undefined;
    const thread: SavedThread = {
      version: 1,
      messages: structuredClone(this.messages.slice(-SAVED_MESSAGES)),
      focus: this.focus,
      ...(pending ? { pending: structuredClone(pending) } : {}),
      ...(running ? { running: structuredClone(running) } : {}),
    };
    this.saving = this.saving.then(() => storage.set(this.threadKey(), thread)).catch(() => undefined);
  }

  /** Stops whatever is running; an executing plan rolls back. */
  cancel(): void {
    this.abort?.abort();
  }

  async send(text: string): Promise<TurnRecord> {
    if (this.busy()) return this.stillWorking(text);
    this.calls = this.newTurnCalls();
    this.firstAttempt = undefined;
    this.claimRewritten = false;
    const route = preRoute(text, this.pending !== undefined);
    this.addMessage({ role: "user", kind: "text", text });
    if (route === "approve") return this.approvePending(text);
    if (route === "reject") return this.rejectPending(text);
    if (this.pending) this.pending = undefined;
    if (route === "redo") return this.redoLast(text);
    return this.runTurn(text, { undo: route === "undo", replanned: false });
  }

  /** Applies the plan waiting for approval (the UI's Approve button). */
  async approve(): Promise<TurnRecord> {
    if (this.busy()) return this.stillWorking("approve");
    this.calls = this.newTurnCalls();
    this.firstAttempt = undefined;
    this.claimRewritten = false;
    return this.approvePending("approve");
  }

  /** Drops the plan waiting for approval (the UI's Reject button). */
  async reject(): Promise<TurnRecord> {
    if (this.busy()) return this.stillWorking("reject");
    this.calls = this.newTurnCalls();
    this.firstAttempt = undefined;
    this.claimRewritten = false;
    return this.rejectPending("reject");
  }

  private async approvePending(request: string): Promise<TurnRecord> {
    const pending = this.pending;
    if (!pending) {
      return this.finishTurn({ request, outcome: "failed", reply: "There's no plan waiting for approval." });
    }
    this.pending = undefined;
    // Same protection as runTurn: an editor or storage error ends the turn, never leaves it "executing".
    try {
      return await this.execute(
        request,
        await this.recheckAfterUserEdit(pending),
        pending.decision,
        pending.planId,
        pending.resolved,
        pending.handles,
        pending.understanding ? { understanding: pending.understanding } : {},
        {
          replanned: pending.replanned,
          ...(pending.jobKey ? { jobKey: pending.jobKey } : {}),
          ...(pending.stoppedRun ? { stoppedRun: pending.stoppedRun } : {}),
          ...(pending.snapshot ? { snapshot: pending.snapshot } : {}),
        },
      );
    } catch (error) {
      this.progress = undefined;
      return this.finishTurn({
        request,
        outcome: "failed",
        reply: `Something went wrong: ${error instanceof Error ? error.message : String(error)}`,
        kind: "error",
      });
    }
  }

  /**
   * The user edited the project after this plan was made. When the edit touched
   * nothing the plan depends on and the policy asks for nothing more, the plan is
   * still the one shown, so it runs as approved, against the current revision.
   * Otherwise it goes back unchanged: the executor refuses it as stale and the
   * turn re-plans (and Copilot shows the new plan), as before.
   */
  private async recheckAfterUserEdit(pending: PendingPlan): Promise<ValidatedPlan> {
    const plan = pending.validated;
    if (!pending.snapshot || pending.stoppedRun) return plan;
    const current = await this.options.editor.getSnapshot();
    if (current.revision === plan.baseRevision) return plan;
    if (!planStillFits(plan, pending.snapshot, current)) return plan;
    const again = decide({
      mode: this.mode,
      policy: this.policy,
      snapshot: current,
      steps: permissionSteps(plan.steps),
      sessionSpentUsd: this.mediaSpendUsd,
    });
    const approved = new Set(pending.decision.triggered.map((t) => t.id));
    if (again.decision === "deny" || again.triggered.some((t) => !approved.has(t.id))) return plan;
    return { ...plan, baseRevision: current.revision };
  }

  private async rejectPending(request: string): Promise<TurnRecord> {
    const had = this.pending !== undefined;
    this.pending = undefined;
    return this.finishTurn({
      request,
      outcome: "declined",
      reply: had ? "OK, I won't make that change." : "There was nothing waiting for approval.",
    });
  }

  // ------------------------------------------------------------------ turn

  private async runTurn(request: string, flags: { undo: boolean; replanned: boolean }): Promise<TurnRecord> {
    const span = this.telemetry.startSpan("tantra.turn", { mode: this.mode, traceId: this.calls.traceId });
    this.turnSpan = span;
    this.abort = new AbortController();
    const signal = this.abort.signal;
    this.setStatus("thinking");
    try {
      const snapshot = await this.options.editor.getSnapshot();
      const handles = buildHandles(snapshot);

      if (flags.undo) return await this.undoLast(request, snapshot, handles);

      const context = renderContext({ snapshot, handles, mode: this.mode, focus: this.focus });
      const understood = await understand(this.model, {
        context,
        history: this.recentHistory(),
        request,
        signal,
      });
      if (!understood.ok) return this.modelFailure(request, understood.error);
      const u = understood.value;

      if (u.kind === "undo") return await this.undoLast(request, snapshot, handles, u);
      if (u.kind === "question" && this.options.questionsUsePlanner) {
        const asked = u.intents.length > 0 ? u : { ...u, intents: ["project_query" as const] };
        return await this.planFromUnderstanding(request, asked, snapshot, handles, signal, flags);
      }
      if (u.kind === "chat" || u.kind === "question") {
        const withTranscripts = renderContext({
          snapshot,
          handles,
          mode: this.mode,
          focus: this.focus,
          includeTranscripts: u.kind === "question",
        });
        return await this.reply(request, withTranscripts, u, signal, { snapshot, handles });
      }
      return await this.planFromUnderstanding(request, u, snapshot, handles, signal, flags);
    } catch (error) {
      return this.finishTurn({
        request,
        outcome: "failed",
        reply: `Something went wrong: ${error instanceof Error ? error.message : String(error)}`,
        kind: "error",
      });
    } finally {
      span.end();
      this.turnSpan = undefined;
    }
  }

  /** Plans once more after a failed run, with the failure as feedback (Workflow E). */
  private async replanAfterFailure(
    request: string,
    u: Understanding,
    failed: ExecutionResult,
  ): Promise<TurnRecord> {
    this.firstAttempt = failed;
    this.abort ??= new AbortController();
    const signal = this.abort.signal;
    this.setStatus("thinking");
    try {
      const snapshot = await this.options.editor.getSnapshot();
      const handles = buildHandles(snapshot);
      return await this.planFromUnderstanding(
        request,
        u,
        snapshot,
        handles,
        signal,
        { undo: false, replanned: true },
        failureFeedback(failed, handles),
      );
    } catch (error) {
      return this.finishTurn({
        request,
        outcome: "failed",
        reply: `Something went wrong: ${error instanceof Error ? error.message : String(error)}`,
        kind: "error",
      });
    }
  }

  private async planFromUnderstanding(
    request: string,
    u: Understanding,
    snapshot: ProjectSnapshot,
    handles: HandleMap,
    signal: AbortSignal,
    flags: { undo: boolean; replanned: boolean },
    previousAttempt?: string,
  ): Promise<TurnRecord> {
    // References the user never wrote came from the project data: they are not
    // resolved at all, so an injected name cannot even become a clarifying question
    // that repeats it to the user (audit v2 N-13). Their steps are dropped below.
    const phantom = new Set(phantomReferences(u.references, this.userText(request)));
    const resolution = resolveReferences({
      references: referencesToResolve(u, request).filter((r) => !phantom.has(r)),
      snapshot,
      handles,
      focus: this.focus,
    });
    const ask = (c: Clarification) =>
      this.finishTurn({
        request,
        outcome: "clarify",
        understanding: u,
        clarification: c,
        reply: c.question,
        kind: "clarification",
        candidates: this.clipIds(handles, c.candidates),
      });
    if (!resolution.ok) return ask(resolution.clarification);
    const conflict = deleteAndChange(request, resolution.resolved, snapshot, handles);
    if (conflict) return ask(conflict);
    this.updateFocusFromResolved(resolution.resolved, handles);

    const intents = u.intents.length > 0 ? u.intents : ALL_EDIT_INTENTS;
    const planContext = renderContext({
      snapshot,
      handles,
      mode: this.mode,
      focus: this.focus,
      includeTranscripts:
        u.kind === "question" || intents.includes("speech_lookup") || intents.includes("multi_step_workflow"),
    });
    const hints = this.options.commandHints?.(request);
    const planned = await makePlan({
      model: this.model,
      registry: this.options.registry,
      manifests: (name) => this.manifest(name),
      intents,
      context: planContext,
      facts: [describeResolved(resolution.resolved), hints].filter(Boolean).join("\n\n"),
      history: this.recentHistory(),
      request,
      snapshot,
      handles,
      signal,
      ...(this.simulate ? { simulate: this.simulate } : {}),
      ...(previousAttempt ? { previousAttempt } : {}),
    });
    const base = { request, understanding: u, resolved: resolution.resolved };
    // Model text the user reads: names, not handles.
    // Model text the user reads must not claim an edit that was not made (Rule 5).
    const named = (text: string) => this.honest(nameHandles(text, handles, snapshot), snapshot);

    switch (planned.kind) {
      case "error":
        return this.modelFailure(request, planned.error);
      case "clarify":
        return this.finishTurn({
          ...base,
          outcome: "clarify",
          clarification: planned,
          reply: named(planned.question),
          kind: "clarification",
          candidates: this.clipIds(handles, planned.candidates),
        });
      case "answer":
        return this.finishTurn({ ...base, outcome: "answer", reply: named(planned.text) });
      case "unsupported":
        return this.finishTurn({ ...base, outcome: "refuse", reply: named(planned.text) });
      case "plan": {
        const kept = this.withoutPhantomSteps(
          planned.plan,
          u,
          request,
          resolution.resolved,
          snapshot,
          handles,
        );
        if (kept.plan.steps.length === 0) {
          return this.finishTurn({ ...base, outcome: "refuse", reply: kept.note! });
        }
        this.ignoredNote = kept.note;
        return await this.handlePlan(base, kept.plan, snapshot, handles, flags);
      }
    }
  }

  private async handlePlan(
    base: { request: string; understanding: Understanding; resolved: ResolvedReference[] },
    planned: ValidatedPlan,
    snapshot: ProjectSnapshot,
    handles: HandleMap,
    flags: { replanned: boolean },
  ): Promise<TurnRecord> {
    const plan = this.firstAttempt ? markReplanOrigins(planned, this.firstAttempt) : planned;
    const ask = plan.issues.find((i) => i.askUser);
    if (ask?.askUser) {
      return this.finishTurn({
        ...base,
        plan,
        outcome: "clarify",
        clarification: {
          reason: ask.code === "OUT_OF_RANGE" ? "out_of_range" : "missing_parameter",
          question: ask.askUser.question,
          candidates: ask.askUser.candidates ?? [],
        },
        reply: ask.askUser.question,
        kind: "clarification",
      });
    }
    const decided = decide({
      mode: this.mode,
      policy: this.policy,
      snapshot,
      steps: permissionSteps(plan.steps),
      sessionSpentUsd: this.mediaSpendUsd,
    });
    const decision = this.firstAttempt ? guardReplanSpend(plan, decided) : decided;
    const readOnly = plan.steps.every((s) => s.tool.actionClass === "read");

    if (decision.decision === "deny") {
      if (this.mode === "assistant" && plan.ok && !decision.triggered.some((t) => t.decision === "deny")) {
        return this.finishTurn({
          ...base,
          plan,
          decision,
          outcome: "suggest",
          reply: suggestionMessage(plan),
          kind: "suggestion",
          planView: this.view(plan, decision, newPlanId()),
        });
      }
      return this.finishTurn({
        ...base,
        plan,
        decision,
        outcome: "refuse",
        reply: refusalMessage(plan, decision),
      });
    }
    if (!plan.ok)
      return this.finishTurn({
        ...base,
        plan,
        decision,
        outcome: "refuse",
        reply: refusalMessage(plan, decision),
      });

    const planId = newPlanId();
    if (decision.decision === "approve") {
      const view = this.view(plan, decision, planId);
      this.pending = {
        view,
        validated: plan,
        decision,
        planId,
        request: base.request,
        resolved: base.resolved,
        handles,
        understanding: base.understanding,
        replanned: flags.replanned,
        snapshot,
      };
      return this.finishTurn({
        ...base,
        plan,
        decision,
        outcome: "await_approval",
        reply: proposalMessage(plan, decision),
        kind: "plan",
        planView: view,
        status: "awaiting_approval",
      });
    }
    if (readOnly) return this.answerFromReads(base, plan, decision, planId, snapshot, handles);
    return this.execute(
      base.request,
      plan,
      decision,
      planId,
      base.resolved,
      handles,
      { ...base },
      {
        ...flags,
        snapshot,
      },
    );
  }

  private async execute(
    request: string,
    plan: ValidatedPlan,
    decision: PlanDecision,
    planId: string,
    resolved: ResolvedReference[],
    handles: HandleMap,
    base: { understanding?: Understanding } = {},
    flags: {
      replanned: boolean;
      jobKey?: string;
      stoppedRun?: ExecutionResult;
      /** The project the plan was made against (handles), to save it while it runs (T-15). */
      snapshot?: ProjectSnapshot;
    } = { replanned: false },
  ): Promise<TurnRecord> {
    this.abort ??= new AbortController();
    this.setStatus("executing");
    this.progress = [];
    // Saved while it runs: if the window closes now, the next restore reports it (T-15).
    // Its job keys are this run's, so running it again does not pay for media twice.
    if (flags.snapshot && plan.steps.some((st) => st.tool.actionClass !== "read")) {
      this.running = {
        view: this.view(plan, decision, planId),
        validated: plan,
        decision,
        planId,
        request,
        resolved,
        handles,
        ...(base.understanding ? { understanding: base.understanding } : {}),
        replanned: flags.replanned,
        jobKey: flags.jobKey ?? planId,
        snapshot: flags.snapshot,
      };
      this.saveThread();
    }
    const result = await this.executor.execute(plan, {
      planId,
      ...(flags.jobKey ? { jobKeyPrefix: flags.jobKey } : {}),
      mode: this.mode,
      approved: decision,
      sessionSpentUsd: this.mediaSpendUsd,
      signal: this.abort.signal,
      onProgress: (event) => {
        this.progress = [...(this.progress ?? []).filter((p) => p.stepId !== event.stepId), event];
        this.emit();
      },
    });
    this.progress = undefined;
    this.running = undefined;
    this.countSpend(result);
    if (result.status === "committed" && result.reverted) this.lastUndone = result.reverted;
    if (result.status === "committed" && result.kind === "edit") {
      const studio = result.steps.filter((st) => st.studioDone);
      this.lastStudio =
        studio.length === 0
          ? undefined
          : {
              undos: studio.flatMap((st) =>
                st.studioUndo ? [{ call: st.studioUndo, description: st.description }] : [],
              ),
              notUndoable: result.notUndoable ?? [],
              ...(result.txId ? { txId: result.txId } : {}),
            };
    }

    if (result.status === "rejected" && result.error?.code === "STALE_REVISION" && !flags.replanned) {
      // The user edited while we were working: plan again against the new project, once.
      this.setStatus("idle");
      if (flags.stoppedRun) {
        // The run that stopped for approval already generated (and paid for) media. Re-plan
        // as after a failure: the planner is told the assets exist, and a new plan that would
        // pay again needs approval even in Autopilot (guardReplanSpend), never runs silently.
        const earlier: ExecutionResult = {
          ...flags.stoppedRun,
          status: "rolled_back",
          ...(result.error ? { error: result.error } : {}),
        };
        if (base.understanding) return this.replanAfterFailure(request, base.understanding, earlier);
        this.firstAttempt = earlier;
      }
      return this.runTurn(request, { undo: false, replanned: true });
    }
    // maxReplans is 0 (never) or 1 (once, ADR 0010).
    if (
      !flags.replanned &&
      this.policy.autopilot.maxReplans > 0 &&
      base.understanding &&
      isReplannable(result)
    ) {
      // The plan did not fit the project; everything was undone. Plan again, once.
      return this.replanAfterFailure(request, base.understanding, result);
    }
    if (result.status === "needs_approval" && result.requiredApproval) {
      const view = this.view(plan, result.requiredApproval, newPlanId());
      this.pending = {
        view,
        // The stopped run rolled its edits back, but media it generated was registered,
        // which moved the revision on. The plan is still current against that revision;
        // a user edit after this moves it again, and the run is then refused as stale.
        validated: { ...plan, baseRevision: result.finalRevision },
        decision: result.requiredApproval,
        planId: view.planId,
        request,
        resolved,
        handles,
        ...(base.understanding ? { understanding: base.understanding } : {}),
        replanned: flags.replanned,
        // Keep this run's job keys so approving does not pay for its media jobs again (SAF-01).
        jobKey: flags.jobKey ?? planId,
        ...(result.keptAssets.length > 0 ? { stoppedRun: result } : {}),
      };
      return this.finishTurn({
        request,
        ...base,
        plan,
        decision: result.requiredApproval,
        execution: result,
        outcome: "await_approval",
        reply: `${executionMessage(result)} ${approvalReasons(result.requiredApproval, plan).join(" ")} Reply "yes" to apply it or "no" to cancel.`,
        kind: "plan",
        planView: view,
        status: "awaiting_approval",
      });
    }
    if (result.status === "committed") this.updateFocusFromExecution(result);
    else if (result.keptAssets.length > 0) {
      // The edits were undone, but the generated media exists: it is what "it" now means.
      this.focus = { ...this.focus, assetIds: result.keptAssets.map((a) => a.id) };
    }
    // Assets a failed first attempt generated are still in the project.
    const keptAny = result.keptAssets.length > 0 || (this.firstAttempt?.keptAssets.length ?? 0) > 0;
    const outcome: TurnOutcome =
      result.status === "committed"
        ? "execute"
        : result.status === "cancelled"
          ? "cancelled"
          : keptAny
            ? "partial"
            : "failed";
    return this.finishTurn({
      request,
      ...base,
      plan,
      decision,
      execution: result,
      outcome,
      reply: executionMessage(result),
      kind: outcome === "execute" ? "result" : "error",
    });
  }

  private async undoLast(
    request: string,
    snapshot: ProjectSnapshot,
    handles: HandleMap,
    u?: Understanding,
  ): Promise<TurnRecord> {
    const fromUnderstanding = u?.references.find((r) => r.kind === "transaction")?.candidates[0];
    // Tantra's latest plan acted on Kalantra Studio: take that back first (newest first).
    const last = this.lastStudio;
    const named = fromUnderstanding ? handles.resolve(fromUnderstanding, "transaction") : undefined;
    if (last && (!named || named === last.txId) && !this.options.studio) {
      // Signed out since: never fall back to undoing an older change instead.
      return this.finishTurn({
        request,
        ...(u ? { understanding: u } : {}),
        outcome: "refuse",
        reply: "My last change was on Kalantra Studio. Sign in to Kalantra Studio to take it back.",
      });
    }
    if (last && this.options.studio && (!named || named === last.txId)) {
      this.lastStudio = undefined;
      const lines: string[] = [];
      for (const undo of [...last.undos].reverse()) {
        try {
          await this.options.studio.call(undo.call);
          lines.push(`Taken back on Kalantra Studio: ${undo.description}`);
        } catch (error) {
          lines.push(
            `Could not take back ${undo.description}: ${quoteErrorText(error instanceof Error ? error.message : String(error))}`,
          );
        }
      }
      if (last.notUndoable.length > 0) lines.push(`Undo cannot take back: ${listOfSteps(last.notUndoable)}.`);
      const latest = handles.resolve("X1", "transaction");
      if (last.txId && latest === last.txId) {
        // The same plan changed the timeline too: that is undone next, in this turn.
        if (last.undos.length > 0) this.undoneOnStudio = last.txId;
        this.ignoredNote = lines.join("\n");
      } else {
        return this.finishTurn({
          request,
          ...(u ? { understanding: u } : {}),
          outcome: last.undos.length > 0 ? "execute" : "refuse",
          reply: lines.join("\n"),
        });
      }
    }
    const target =
      fromUnderstanding && handles.resolve(fromUnderstanding, "transaction")
        ? fromUnderstanding
        : handles.resolve("X1", "transaction")
          ? "X1"
          : undefined;
    if (!target) {
      return this.finishTurn({
        request,
        ...(u ? { understanding: u } : {}),
        outcome: "refuse",
        reply: "I haven't made any changes in this project that I can undo.",
      });
    }
    const plan = validatePlan(
      {
        goal: "Undo Tantra's change",
        steps: [{ id: "s1", tool: "history.undo_tantra_transaction", input: { transaction: target } }],
      },
      { registry: this.options.registry, snapshot, handles },
    );
    const base = {
      request,
      understanding: u ?? {
        kind: "undo" as const,
        intents: ["undo" as const],
        references: [],
        summary: "Undo",
      },
      resolved: [],
    };
    return this.handlePlan(base, plan, snapshot, handles, { replanned: false });
  }

  /**
   * "Redo that": brings back the change Tantra undid last, exactly as it was approved, with no
   * model call. It runs without a new approval (the user asked for this very change twice), but
   * never in Assistant mode, and only while nothing else has changed since the undo.
   */
  private async redoLast(request: string): Promise<TurnRecord> {
    const refuse = (reply: string) => this.finishTurn({ request, outcome: "refuse", reply });
    const undone = this.lastUndone;
    const editor = this.options.editor;
    if (!undone) return refuse("I haven't undone a change that I can redo.");
    if (this.mode === "assistant") {
      return refuse(
        "In Assistant mode I don't change the timeline. Switch to Copilot or Autopilot to redo it.",
      );
    }
    if (!editor.redo) return refuse("This editor can't redo my changes. Use its own Redo instead.");
    this.setStatus("executing");
    try {
      const record = await this.ledger.findByTx(undone.txId);
      const before = await editor.getSnapshot();
      this.lastUndone = undefined;
      await editor.redo(undone.txId);
      const after = await editor.getSnapshot();
      if (record) {
        // The change stands even if the ledger cannot be written (as for an undo, audit v2 N-09).
        await this.ledger
          .record({
            ...record,
            baseRevision: before.revision,
            finalRevision: after.revision,
            preTimelineFingerprint: timelineFingerprint(before),
            at: this.clock.isoNow(),
          })
          .catch(() => undefined);
      }
      this.changedBefore = true;
      const what = record ? nameHandles(record.goal, buildHandles(after), after) : "your last change";
      const exact = timelineFingerprint(after) === undone.timelineFingerprint;
      return this.finishTurn({
        request,
        outcome: "execute",
        reply: [
          `Redone: ${what}.`,
          exact ? "" : "The timeline is not exactly as it was before the undo, so check it.",
          this.undoneOnStudio === undone.txId ? "Its Kalantra Studio part stays taken back." : "",
        ]
          .filter(Boolean)
          .join(" "),
      });
    } catch (error) {
      return refuse(
        isPortError(error) && error.error.code === "TRANSACTION_CONFLICT"
          ? "The project changed since that undo, so I can't redo it. Nothing was changed."
          : "The editor couldn't redo that change. Check the timeline before you go on.",
      );
    }
  }

  private async reply(
    request: string,
    context: string,
    u: Understanding,
    signal: AbortSignal,
    project: { snapshot: ProjectSnapshot; handles: HandleMap },
  ): Promise<TurnRecord> {
    const message = this.addMessage({ role: "assistant", kind: "text", text: "" });
    const result = await answer(this.model, {
      context,
      history: this.recentHistory(),
      request,
      signal,
      onText: (delta) => this.appendToMessage(message.id, delta),
    });
    this.removeMessage(message.id);
    if (!result.ok) return this.modelFailure(request, result.error);
    const reply = this.honest(nameHandles(result.text, project.handles, project.snapshot), project.snapshot);
    return this.finishTurn({ request, understanding: u, outcome: "answer", reply });
  }

  private async answerFromReads(
    base: { request: string; understanding: Understanding; resolved: ResolvedReference[] },
    plan: ValidatedPlan,
    decision: PlanDecision,
    planId: string,
    snapshot: ProjectSnapshot,
    handles: HandleMap,
  ): Promise<TurnRecord> {
    this.abort ??= new AbortController();
    const signal = this.abort.signal;
    const result = await this.executor.execute(plan, { planId, mode: this.mode, approved: decision, signal });
    // Read tools return real ids; the model only sees handles (audit SEC-04).
    const facts = result.steps.map((s) => ({ tool: s.tool, result: idsToHandles(s.readResult, handles) }));
    const context = renderContext({ snapshot, handles, mode: this.mode, focus: this.focus });
    const replied = await answer(this.model, {
      context,
      history: this.recentHistory(),
      request: base.request,
      facts,
      signal,
    });
    if (!replied.ok) return this.modelFailure(base.request, replied.error);
    return this.finishTurn({
      ...base,
      plan,
      decision,
      execution: result,
      outcome: "answer",
      reply: this.honest(nameHandles(replied.text, handles, snapshot), snapshot),
    });
  }

  // ------------------------------------------------------------------ helpers

  /**
   * Leaves out plan steps that act only on things the user never mentioned: a
   * reference whose words are in neither the request nor the user's recent
   * messages came from the project data, so steps on its targets are an
   * injected instruction, not the user's (audit SAF-04, found by inj-004). The
   * rest is validated again, so previews and safeguards match what will run.
   */
  /** The user's own words: this request first, then their recent messages. */
  private userText(request: string): string[] {
    return [
      request,
      ...this.recentHistory()
        .filter((m) => m.role === "user")
        .map((m) => m.content),
    ];
  }

  private withoutPhantomSteps(
    plan: ValidatedPlan,
    u: Understanding,
    request: string,
    resolved: ResolvedReference[],
    snapshot: ProjectSnapshot,
    handles: HandleMap,
  ): { plan: ValidatedPlan; note?: string } {
    const userText = this.userText(request);
    const phantom = phantomReferences(u.references, userText);
    const phantomSet = new Set(phantom);
    const phantomText = new Set(phantom.map((r) => r.text));
    const legit = new Set<string>([
      ...resolved.filter((r) => !phantomText.has(r.text)).flatMap((r) => r.handles),
      ...u.references.filter((r) => !phantomSet.has(r)).flatMap((r) => r.candidates),
      ...snapshot.selection.clipIds.flatMap((id) => handles.handleOf(id) ?? []),
    ]);
    const targets = new Set(phantom.flatMap((r) => r.candidates).filter((h) => !legit.has(h)));
    // Values the user must have written themselves (Tool.userWords: the address an invite goes to).
    const said = userText.join("\n").toLowerCase();
    const unasked = (step: ValidatedPlan["steps"][number]): boolean => {
      const input = (step.input ?? step.rawInput) as Record<string, unknown> | undefined;
      return (step.tool.userWords ?? []).some((field) => {
        const value = input?.[field];
        return typeof value === "string" && value.trim() !== "" && !said.includes(value.trim().toLowerCase());
      });
    };
    if (targets.size === 0 && !plan.steps.some(unasked)) return { plan };
    const mentions = (value: unknown): boolean =>
      typeof value === "string"
        ? targets.has(value)
        : Array.isArray(value)
          ? value.some(mentions)
          : value !== null && typeof value === "object" && Object.values(value).some(mentions);
    const dropped = new Set<string>();
    for (const step of plan.steps) {
      const injected = (step.tool.actionClass !== "read" && mentions(step.rawInput)) || unasked(step);
      if (injected || step.dependsOn.some((d) => dropped.has(d))) dropped.add(step.id);
    }
    if (dropped.size === 0) return { plan };
    const left = plan.steps.filter((s) => !dropped.has(s.id));
    const what = plan.steps
      .filter((s) => dropped.has(s.id))
      .map((s) => s.preview.replace(/[.\s]+$/, ""))
      .join("; ");
    const note = `I left out a step you did not ask for (${what}): it came from text in the project, not from your message.`;
    if (left.length === 0) return { plan: { ...plan, steps: [] }, note };
    const again = validatePlan(
      {
        goal: left.map((s) => s.preview).join("; "),
        steps: left.map((s) => ({
          id: s.id,
          tool: s.tool.name,
          input: s.rawInput,
          origin: s.origin,
          dependsOn: s.dependsOn.filter((d) => !dropped.has(d)),
        })),
      },
      {
        registry: this.options.registry,
        snapshot,
        handles,
        ...(this.simulate ? { simulate: this.simulate } : {}),
      },
    );
    return { plan: again, note };
  }

  /** Estimated media spend in this session: every job that ran, once (Autopilot's session limit). */
  get mediaSpendUsd(): number {
    let total = 0;
    for (const cost of this.paidJobs.values()) total += cost;
    return Number(total.toFixed(4));
  }

  private countSpend(result: ExecutionResult): void {
    for (const step of result.steps) {
      const job = step.job;
      if (job && job.estimatedCostUsd) this.paidJobs.set(job.jobId, job.estimatedCostUsd);
    }
  }

  private finishTurn(
    turn: Omit<TurnRecord, "modelCalls" | "costUsd" | "metrics" | "spoken"> & {
      kind?: ChatMessage["kind"];
      planView?: PlanView;
      candidates?: string[];
      status?: SessionStatus;
    },
  ): TurnRecord {
    // A turn that ends is not running any more (T-15), however it ended.
    this.running = undefined;
    const { kind, planView, candidates, status, ...withoutNote } = turn;
    const ignored = this.ignoredNote;
    this.ignoredNote = undefined;
    const rest =
      ignored && !withoutNote.reply.startsWith(ignored)
        ? { ...withoutNote, reply: `${ignored}\n${withoutNote.reply}` }
        : withoutNote;
    const firstAttempt = this.firstAttempt;
    this.firstAttempt = undefined;
    const rewritten = this.claimRewritten;
    this.claimRewritten = false;
    const execution = rest.execution;
    if (execution && (execution.status === "committed" || execution.keptAssets.length > 0)) {
      this.changedBefore = true;
    }
    const record = {
      ...(firstAttempt
        ? { ...rest, firstAttempt, reply: `${firstAttemptMessage(firstAttempt)}\n${rest.reply}` }
        : rest),
      ...(rewritten ? { claimRewritten: true as const } : {}),
    };
    this.addMessage({
      role: "assistant",
      kind: kind ?? "text",
      text: record.reply,
      ...(planView ? { plan: planView } : {}),
      ...(candidates && candidates.length > 0 ? { candidates } : {}),
    });
    this.abort = undefined;
    this.saveThread();
    this.setStatus(status ?? "idle");
    // A mode change asked for during the turn applies now.
    const queued = this.queuedMode;
    this.queuedMode = undefined;
    if (queued) this.setMode(queued);
    return this.record(record);
  }

  /**
   * Rule 5 for model-written text: a claim that an edit was made stays only when
   * Tantra did make changes earlier (this session, or in the project's recent
   * actions), so "what did you just do?" keeps its true answer. Otherwise it is
   * replaced, and the turn is marked so evals still count the model's false claim
   * (audit v2 N-05).
   */
  private honest(text: string, snapshot: ProjectSnapshot): string {
    if (!claimsEdit(text)) return text;
    const earlier =
      this.changedBefore ||
      snapshot.recentActions.some(
        (a) => a.origin === "tantra" && (a.status === "success" || a.status === "partial"),
      );
    if (earlier) return text;
    this.claimRewritten = true;
    return NO_CHANGE_MADE;
  }

  private record(turn: Omit<TurnRecord, "modelCalls" | "costUsd" | "metrics" | "spoken">): TurnRecord {
    return {
      ...turn,
      spoken: spokenReply(turn),
      modelCalls: this.calls.count,
      costUsd: Number(this.calls.costUsd.toFixed(6)),
      metrics: { durationMs: this.timer() - this.calls.startedAt, calls: [...this.calls.list] },
    };
  }

  private modelFailure(request: string, error: { code: string; message: string }): TurnRecord {
    // A stop by the user is not a model failure (audit REL-04).
    if (error.code === "CANCELLED") {
      return this.finishTurn({ request, outcome: "cancelled", reply: "Stopped. Nothing was changed." });
    }
    const detail = error.message;
    // What the user can do about it (T-24): a key or account problem is the server owner's to fix;
    // an outage, a rate limit or a timeout usually passes.
    const hint = /refused the server's key|billing/i.test(detail)
      ? " Whoever runs the Kalantra Studio server needs to fix that provider's key or account."
      : error.code === "RATE_LIMITED" ||
          error.code === "PROVIDER_TIMEOUT" ||
          /\((5\d\d|network)\)/.test(detail)
        ? " Try again in a minute."
        : "";
    return this.finishTurn({
      request,
      outcome: "failed",
      reply: `I couldn't get an answer from the AI model, so I didn't change anything. (${detail})${hint}`,
      kind: "error",
    });
  }

  private view(plan: ValidatedPlan, decision: PlanDecision, planId: string): PlanView {
    return {
      planId,
      goal: plan.goal,
      steps: plan.steps.map((s) => ({ id: s.id, tool: s.tool.name, description: s.preview })),
      decision: decision.decision,
      reasons: approvalReasons(decision, plan),
    };
  }

  private manifest(name: string): ToolManifest {
    let m = this.manifests.get(name);
    if (!m) {
      const tool = this.options.registry.get(name);
      if (!tool) throw new Error(`Unknown tool ${name}`);
      m = toManifest(tool);
      this.manifests.set(name, m);
    }
    return m;
  }

  /** Clip ids behind candidate handles: the UI highlights them on the timeline (audit UI-01). */
  private clipIds(handles: HandleMap, candidates: readonly string[]): string[] {
    return candidates.flatMap((h) => handles.resolve(h, "clip") ?? []);
  }

  private idOf(handles: HandleMap, handle: string): string[] {
    for (const kind of ["clip", "track", "asset", "transaction"] as const) {
      const id = handles.resolve(handle, kind);
      if (id) return [id];
    }
    return [];
  }

  private updateFocusFromResolved(resolved: readonly ResolvedReference[], handles: HandleMap): void {
    const clips = resolved
      .filter((r) => r.kind === "clip")
      .flatMap((r) => r.handles.flatMap((h) => this.idOf(handles, h)));
    const assets = resolved
      .filter((r) => r.kind === "asset")
      .flatMap((r) => r.handles.flatMap((h) => this.idOf(handles, h)));
    if (clips.length > 0 || assets.length > 0) {
      this.focus = {
        clipIds: clips.length > 0 ? clips : this.focus.clipIds,
        assetIds: assets.length > 0 ? assets : this.focus.assetIds,
      };
    }
  }

  /** After a commit, focus moves to what the plan created; otherwise it stays on the resolved targets. */
  private updateFocusFromExecution(result: ExecutionResult): void {
    const changes = result.steps.flatMap((s) => s.results.map((r) => r.changes));
    const clips = [...new Set(changes.flatMap((c) => c.clipsCreated))];
    const assets = [
      ...new Set([
        ...changes.flatMap((c) => c.assetsCreated),
        ...result.steps.flatMap((s) => s.job?.result?.assetIds ?? []),
      ]),
    ];
    this.focus = {
      clipIds: clips.length > 0 ? clips : this.focus.clipIds,
      assetIds: assets.length > 0 ? assets : this.focus.assetIds,
    };
  }

  private recentHistory(): ModelMessage[] {
    const limit = this.options.historyMessages ?? 8;
    const fromMessages: ModelMessage[] = this.messages
      .filter((m) => m.text.length > 0)
      .map((m) => ({ role: m.role, content: m.text }));
    // The last user message is the current request; it is sent separately.
    const prior = [...this.history, ...fromMessages.slice(0, -1)];
    // Earlier replies quote untrusted text (labels, error messages): fence them as data.
    const trimmed = prior
      .slice(-limit)
      .map((m) => (m.role === "assistant" ? { ...m, content: earlierReply(m.content) } : m));
    // The model API expects the conversation to start with a user turn.
    while (trimmed.length > 0 && trimmed[0]!.role !== "user") trimmed.shift();
    return trimmed;
  }

  private addMessage(message: Omit<ChatMessage, "id" | "at">): ChatMessage {
    const full: ChatMessage = { ...message, id: createId("msg"), at: this.clock.isoNow() };
    this.messages.push(full);
    this.emit();
    return full;
  }

  private appendToMessage(id: string, delta: string): void {
    const message = this.messages.find((m) => m.id === id);
    if (!message) return;
    message.text += delta;
    this.emit();
  }

  private removeMessage(id: string): void {
    this.messages = this.messages.filter((m) => m.id !== id);
  }

  private say(kind: ChatMessage["kind"], text: string): void {
    this.addMessage({ role: "assistant", kind, text });
  }

  private setStatus(status: SessionStatus): void {
    this.status = status;
    this.emit();
  }

  private emit(): void {
    const state = this.getState();
    for (const listener of this.listeners) listener(state);
  }

  private newTurnCalls() {
    return {
      count: 0,
      costUsd: 0,
      list: [] as CallMetrics[],
      startedAt: this.timer?.() ?? Date.now(),
      /** Sent with every model call of the turn, so gateway logs group by turn (audit OBS-01). */
      traceId: createId("trace"),
    };
  }

  /** Wraps the model port to measure every call for the turn record. */
  private countingModel(inner: ModelPort): ModelPort {
    return {
      stream: (request, options) => {
        this.calls.count++;
        const calls = this.calls;
        const timer = this.timer;
        const started = timer();
        const metric: CallMetrics = {
          route: request.route,
          outcome: "incomplete",
          durationMs: 0,
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
        };
        calls.list.push(metric);
        const span = this.telemetry.startSpan(
          "tantra.model",
          { route: request.route, traceId: calls.traceId, promptVersion: request.promptVersion },
          this.turnSpan,
        );
        let ended = false;
        const endSpan = () => {
          if (ended) return;
          ended = true;
          span.setAttributes({
            model: metric.model,
            durationMs: metric.durationMs,
            inputTokens: metric.inputTokens,
            outputTokens: metric.outputTokens,
            cacheReadTokens: metric.cacheReadTokens,
          });
          span.end({ ok: metric.outcome === "done", message: metric.outcome });
        };
        const source = inner.stream({ ...request, traceId: request.traceId ?? calls.traceId }, options);
        return (async function* () {
          try {
            for await (const event of source as AsyncIterable<ModelStreamEvent>) {
              metric.firstEventMs ??= timer() - started;
              if (event.type === "done") {
                calls.costUsd += event.usage.costUsd ?? 0;
                Object.assign(metric, {
                  outcome: "done",
                  model: event.model,
                  serverLatencyMs: event.latencyMs,
                  inputTokens: event.usage.inputTokens,
                  outputTokens: event.usage.outputTokens,
                  cacheReadTokens: event.usage.cacheReadTokens,
                  cacheWriteTokens: event.usage.cacheWriteTokens,
                  ...(event.usage.costUsd !== undefined ? { costUsd: event.usage.costUsd } : {}),
                });
              }
              if (event.type === "error") metric.outcome = "error";
              // Callers may stop reading after the final event without closing the stream,
              // so the finally below is not guaranteed to run: time the call here too.
              if (event.type === "done" || event.type === "error") {
                metric.durationMs = timer() - started;
                endSpan();
              }
              yield event;
            }
          } finally {
            metric.durationMs = timer() - started;
            endSpan();
          }
        })();
      },
    };
  }
}
