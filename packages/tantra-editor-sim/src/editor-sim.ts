/**
 * EditorSim: an in-memory editor implementing EditorPort.
 *
 * Behaviour follows the contract in tantra-core/src/ports/editor.ts:
 * - one open transaction at a time; inside it getSnapshot() returns the
 *   in-progress state;
 * - commit makes the whole transaction one undo step; rollback restores the
 *   exact pre-transaction state;
 * - undo(txId) works only on the latest committed transaction, otherwise
 *   TRANSACTION_CONFLICT;
 * - user edits while a Tantra transaction is open are rejected with
 *   TRANSACTION_CONFLICT (the default proposed in INTEGRATION.md).
 *
 * Test helpers (not part of EditorPort): user edits, selection, playhead and
 * failure injection.
 */
import {
  EditorCommandSchema,
  structuralFingerprint,
  tantraError,
  type ActionRecord,
  type Asset,
  type ChangeSet,
  type ClipId,
  type CommandResult,
  type EditorCommand,
  type EditorEvent,
  type ErrorCode,
  type ProjectSnapshot,
  type TantraError,
  type TransactionInfo,
  type TransactionOutcome,
  type TxId,
} from "@kalantra/tantra-contracts";
import {
  PortError,
  systemClock,
  type Clock,
  type EditorPort,
  type SimulationResult,
} from "@kalantra/tantra-core";
import { CommandFailure, applyCommand, newChangeTracker, type ChangeTracker } from "./apply";

export interface EditorSimOptions {
  initial: ProjectSnapshot;
  clock?: Clock;
  /** Maximum entries kept in recentActions. */
  historyLimit?: number;
  /** Undo history saved by `exportHistory()` from an earlier run (the playground's reload). */
  history?: readonly SimHistoryEntry[];
}

/** One undoable transaction, as `exportHistory()` returns it: plain data, safe to store. */
export interface SimHistoryEntry {
  txId: string;
  label: string;
  origin: "user" | "tantra";
  before: ProjectSnapshot;
  afterFingerprint: string;
}

export interface FailureInjection {
  /** Matches commands; omit to match every command. */
  commandType?: EditorCommand["type"];
  clipId?: string;
  error: { code: ErrorCode; message?: string; retryable?: boolean };
  /** How many matching commands fail before the injection is used up. Default 1. */
  times?: number;
}

interface OpenTransaction {
  info: TransactionInfo;
  before: ProjectSnapshot;
  working: ProjectSnapshot;
  changes: ChangeTracker;
  commandCount: number;
}

interface CommittedTransaction {
  txId: TxId;
  label: string;
  origin: "user" | "tantra";
  before: ProjectSnapshot;
  afterFingerprint: string;
}

const clone = <T>(value: T): T => structuredClone(value);

/**
 * Dry run of commands on a copy of the snapshot (EditorPort.simulate). New clips
 * get preview ids ("clip_preview_N"), never ids the editor will hand out.
 * Numbering continues past preview ids already in the snapshot, because a plan
 * is dry-run one step at a time on the result of the step before.
 */
export function simulateCommands(
  snapshot: ProjectSnapshot,
  commands: readonly EditorCommand[],
): SimulationResult | undefined {
  const draft = clone(snapshot);
  const changes = newChangeTracker();
  let counter = Math.max(
    0,
    ...snapshot.sequence.tracks.flatMap((t) =>
      t.clips.map((c) => Number(/^clip_preview_(\d+)$/.exec(c.id)?.[1] ?? 0)),
    ),
  );
  try {
    for (const command of commands) {
      const parsed = EditorCommandSchema.safeParse(command);
      if (!parsed.success) return undefined;
      applyCommand(draft, parsed.data, { newClipId: () => `clip_preview_${++counter}` as ClipId }, changes);
    }
  } catch (error) {
    if (error instanceof CommandFailure) return undefined;
    throw error;
  }
  if (commands.length > 0) draft.revision = snapshot.revision + 1;
  return { after: draft, changes: toChangeSet(changes) };
}

function toChangeSet(tracker: ChangeTracker): ChangeSet {
  const created = [...tracker.created].filter((id) => !tracker.deleted.has(id));
  const deleted = [...tracker.deleted].filter((id) => !tracker.created.has(id));
  const modified = [...tracker.modified].filter((id) => !tracker.created.has(id) && !tracker.deleted.has(id));
  return {
    clipsCreated: created as ClipId[],
    clipsModified: modified as ClipId[],
    clipsDeleted: deleted as ClipId[],
    assetsCreated: [],
  };
}

export class EditorSim implements EditorPort {
  private committed: ProjectSnapshot;
  private tx: OpenTransaction | undefined;
  private readonly history: CommittedTransaction[] = [];
  /** The transaction undo() reverted last, while a redo can still bring it back. */
  private undone:
    { entry: CommittedTransaction; after: ProjectSnapshot; undoneFingerprint: string } | undefined;
  private readonly listeners = new Set<(event: EditorEvent) => void>();
  private readonly injections: Array<FailureInjection & { remaining: number }> = [];
  private readonly clock: Clock;
  private readonly historyLimit: number;
  private clipCounter = 0;
  private txCounter = 0;
  private actionCounter = 0;

  constructor(options: EditorSimOptions) {
    this.committed = clone(options.initial);
    this.clock = options.clock ?? systemClock;
    this.historyLimit = options.historyLimit ?? 20;
    for (const entry of options.history ?? [])
      this.history.push({ ...clone(entry), txId: entry.txId as TxId });
    // A project saved from an earlier run already has sim ids: continue after them.
    const after = (prefixes: string[], ids: Iterable<string | undefined>) => {
      let max = 0;
      for (const id of ids) {
        const prefix = id && prefixes.find((p) => id.startsWith(p));
        if (prefix) max = Math.max(max, Number(id.slice(prefix.length)) || 0);
      }
      return max;
    };
    const actions = this.committed.recentActions;
    this.clipCounter = after(
      ["clip_sim_"],
      this.committed.sequence.tracks.flatMap((t) => t.clips.map((c) => c.id)),
    );
    this.txCounter = after(
      ["tx_sim_", "tx_user_"],
      actions.map((a) => a.txId),
    );
    this.actionCounter = after(
      ["act_sim_"],
      actions.map((a) => a.id),
    );
  }

  // ------------------------------------------------------------ EditorPort

  simulate(snapshot: ProjectSnapshot, commands: readonly EditorCommand[]): SimulationResult | undefined {
    return simulateCommands(snapshot, commands);
  }

  async getSnapshot(): Promise<ProjectSnapshot> {
    const snapshot = clone(this.tx ? this.tx.working : this.committed);
    snapshot.capturedAt = this.clock.isoNow();
    return snapshot;
  }

  async beginTransaction(options: { label: string; origin: "tantra" }): Promise<TransactionInfo> {
    if (this.tx) throw this.portError("TRANSACTION_CONFLICT", "Another transaction is already open.");
    const info: TransactionInfo = {
      txId: `tx_sim_${++this.txCounter}` as TxId,
      label: options.label,
      origin: options.origin,
      baseRevision: this.committed.revision,
    };
    this.tx = {
      info,
      before: clone(this.committed),
      working: clone(this.committed),
      changes: newChangeTracker(),
      commandCount: 0,
    };
    return info;
  }

  async execute(txId: TxId, command: EditorCommand): Promise<CommandResult> {
    const tx = this.requireTx(txId);
    const parsed = EditorCommandSchema.safeParse(command);
    if (!parsed.success) {
      return this.failedResult(tx.working.revision, tantraError("INVALID_ARGUMENT", parsed.error.message));
    }
    const injected = this.takeInjection(parsed.data);
    if (injected) return this.failedResult(tx.working.revision, injected);

    const draft = clone(tx.working);
    const changes = newChangeTracker();
    try {
      applyCommand(draft, parsed.data, { newClipId: () => this.newClipId() }, changes);
    } catch (error) {
      if (error instanceof CommandFailure) return this.failedResult(tx.working.revision, error.error);
      throw error;
    }
    // The revision moves only on commit, so it never goes back on rollback (audit COR-04).
    draft.revision = tx.working.revision;
    tx.working = draft;
    tx.commandCount++;
    for (const key of ["created", "modified", "deleted"] as const) {
      for (const id of changes[key]) tx.changes[key].add(id);
    }
    return { status: "success", revision: draft.revision, changes: toChangeSet(changes) };
  }

  async commit(txId: TxId): Promise<TransactionOutcome> {
    const tx = this.requireTx(txId);
    this.tx = undefined;
    if (tx.commandCount === 0) {
      this.emit({
        type: "transaction.finished",
        txId,
        outcome: "committed",
        revision: this.committed.revision,
      });
      return { txId, outcome: "committed", revision: this.committed.revision };
    }
    const changeSet = toChangeSet(tx.changes);
    const after = tx.working;
    after.revision = this.committed.revision + 1;
    this.recordAction(after, {
      origin: tx.info.origin,
      label: tx.info.label,
      txId,
      affectedClipIds: [...changeSet.clipsCreated, ...changeSet.clipsModified, ...changeSet.clipsDeleted],
    });
    this.committed = after;
    this.history.push({
      txId,
      label: tx.info.label,
      origin: tx.info.origin,
      before: tx.before,
      afterFingerprint: structuralFingerprint(after),
    });
    this.emit({ type: "transaction.finished", txId, outcome: "committed", revision: after.revision });
    this.emit({ type: "project.changed", revision: after.revision, origin: tx.info.origin });
    return { txId, outcome: "committed", revision: after.revision };
  }

  async rollback(txId: TxId): Promise<TransactionOutcome> {
    this.requireTx(txId);
    this.tx = undefined;
    this.emit({
      type: "transaction.finished",
      txId,
      outcome: "rolled_back",
      revision: this.committed.revision,
    });
    return { txId, outcome: "rolled_back", revision: this.committed.revision };
  }

  async undo(txId: TxId): Promise<TransactionOutcome> {
    if (this.tx) throw this.portError("TRANSACTION_CONFLICT", "Finish the open transaction before undoing.");
    const last = this.history.at(-1);
    if (!last || last.txId !== txId) {
      const known = this.history.some((h) => h.txId === txId);
      throw this.portError(
        "TRANSACTION_CONFLICT",
        known
          ? "Later edits were made after this change; undo them first."
          : `Transaction ${txId} is not in the undo history.`,
      );
    }
    if (structuralFingerprint(this.committed) !== last.afterFingerprint) {
      throw this.portError(
        "TRANSACTION_CONFLICT",
        "The project changed since this transaction was committed.",
      );
    }
    this.history.pop();
    const restored = clone(last.before);
    restored.revision = this.committed.revision + 1;
    restored.selection = structuredClone(this.committed.selection);
    restored.playheadFrame = this.committed.playheadFrame;
    restored.recentActions = this.committed.recentActions;
    restored.selection.clipIds = restored.selection.clipIds.filter((id) =>
      restored.sequence.tracks.some((t) => t.clips.some((c) => c.id === id)),
    );
    this.recordAction(restored, { origin: last.origin, label: `Undo: ${last.label}`, affectedClipIds: [] });
    this.undone = { entry: last, after: this.committed, undoneFingerprint: structuralFingerprint(restored) };
    this.committed = restored;
    this.emit({ type: "project.changed", revision: restored.revision, origin: last.origin });
    return { txId, outcome: "rolled_back", revision: restored.revision };
  }

  async redo(txId: TxId): Promise<TransactionOutcome> {
    if (this.tx) throw this.portError("TRANSACTION_CONFLICT", "Finish the open transaction before redoing.");
    const undone = this.undone;
    if (
      !undone ||
      undone.entry.txId !== txId ||
      structuralFingerprint(this.committed) !== undone.undoneFingerprint
    ) {
      throw this.portError("TRANSACTION_CONFLICT", "The project changed since that change was undone.");
    }
    this.undone = undefined;
    const redone = clone(undone.after);
    redone.revision = this.committed.revision + 1;
    redone.selection = structuredClone(this.committed.selection);
    redone.selection.clipIds = redone.selection.clipIds.filter((id) =>
      redone.sequence.tracks.some((t) => t.clips.some((c) => c.id === id)),
    );
    redone.playheadFrame = this.committed.playheadFrame;
    redone.recentActions = this.committed.recentActions;
    this.recordAction(redone, {
      origin: undone.entry.origin,
      label: undone.entry.label,
      txId,
      affectedClipIds: [],
    });
    this.committed = redone;
    this.history.push({ ...undone.entry, afterFingerprint: structuralFingerprint(redone) });
    this.emit({ type: "project.changed", revision: redone.revision, origin: undone.entry.origin });
    return { txId, outcome: "committed", revision: redone.revision };
  }

  subscribe(listener: (event: EditorEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  // ------------------------------------------------------------ Test helpers

  /** A manual edit by the user, committed as its own undo step. */
  async applyUserCommand(command: EditorCommand, label = "User edit"): Promise<CommandResult> {
    if (this.tx) {
      return this.failedResult(
        this.committed.revision,
        tantraError("TRANSACTION_CONFLICT", "Tantra is applying changes; try again when it finishes."),
      );
    }
    const draft = clone(this.committed);
    const changes = newChangeTracker();
    try {
      applyCommand(draft, EditorCommandSchema.parse(command), { newClipId: () => this.newClipId() }, changes);
    } catch (error) {
      if (error instanceof CommandFailure) return this.failedResult(this.committed.revision, error.error);
      throw error;
    }
    const txId = `tx_user_${++this.txCounter}` as TxId;
    draft.revision = this.committed.revision + 1;
    const changeSet = toChangeSet(changes);
    this.recordAction(draft, {
      origin: "user",
      label,
      txId,
      affectedClipIds: [...changeSet.clipsCreated, ...changeSet.clipsModified, ...changeSet.clipsDeleted],
    });
    this.history.push({
      txId,
      label,
      origin: "user",
      before: this.committed,
      afterFingerprint: structuralFingerprint(draft),
    });
    this.committed = draft;
    this.emit({ type: "project.changed", revision: draft.revision, origin: "user" });
    return { status: "success", revision: draft.revision, changes: changeSet };
  }

  /**
   * Registers an earlier committed transaction whose content change is unknown
   * (eval scenarios describe past changes only by label). Undoing it restores the
   * current content, so undo flows can be exercised end to end.
   */
  seedTransaction(txId: string, label: string, origin: "user" | "tantra" = "tantra"): void {
    this.history.push({
      txId: txId as TxId,
      label,
      origin,
      before: clone(this.committed),
      afterFingerprint: structuralFingerprint(this.committed),
    });
  }

  /**
   * Adds or replaces an asset, as the job service does when a generation or
   * processing job finishes. Assets live outside edit transactions: they appear in
   * the open transaction too and survive its rollback (they may have cost money).
   */
  registerAsset(asset: Asset): void {
    const upsert = (snapshot: ProjectSnapshot) => {
      const i = snapshot.assets.findIndex((a) => a.id === asset.id);
      if (i >= 0) snapshot.assets[i] = clone(asset);
      else snapshot.assets.push(clone(asset));
    };
    upsert(this.committed);
    this.committed.revision++;
    if (this.tx) {
      upsert(this.tx.working);
      upsert(this.tx.before);
    }
    this.emit({ type: "project.changed", revision: this.committed.revision, origin: "system" });
  }

  setSelection(clipIds: string[]): void {
    this.committed.selection.clipIds = clipIds as ClipId[];
    this.emit({ type: "selection.changed", revision: this.committed.revision });
  }

  setPlayhead(frame: number): void {
    this.committed.playheadFrame = frame;
  }

  /** Makes matching commands fail, to test rollback and error handling. */
  injectFailure(injection: FailureInjection): void {
    this.injections.push({ ...injection, remaining: injection.times ?? 1 });
  }

  get isTransactionOpen(): boolean {
    return this.tx !== undefined;
  }

  get undoDepth(): number {
    return this.history.length;
  }

  /**
   * The undo history as plain data, newest last, at most `limit` entries. Saved
   * with the project, it lets undo work after a reload (audit v2 N-10): pass it
   * back as `history` together with the project it belongs to.
   */
  exportHistory(limit = 20): SimHistoryEntry[] {
    return this.history.slice(-limit).map((h) => clone(h));
  }

  // ------------------------------------------------------------ Internals

  private requireTx(txId: TxId): OpenTransaction {
    if (!this.tx || this.tx.info.txId !== txId) {
      throw this.portError("TRANSACTION_CONFLICT", `Transaction ${txId} is not open.`);
    }
    return this.tx;
  }

  private takeInjection(command: EditorCommand): TantraError | undefined {
    const clipIds =
      "clipId" in command ? [command.clipId] : "clipIds" in command ? command.clipIds : ([] as string[]);
    const match = this.injections.find(
      (i) =>
        i.remaining > 0 &&
        (!i.commandType || i.commandType === command.type) &&
        (!i.clipId || clipIds.includes(i.clipId as ClipId)),
    );
    if (!match) return undefined;
    match.remaining--;
    const error = tantraError(
      match.error.code,
      match.error.message ?? `Injected failure: ${match.error.code}`,
    );
    return match.error.retryable === undefined ? error : { ...error, retryable: match.error.retryable };
  }

  private failedResult(revision: number, error: TantraError): CommandResult {
    return {
      status: "failed",
      revision,
      changes: { clipsCreated: [], clipsModified: [], clipsDeleted: [], assetsCreated: [] },
      error,
    };
  }

  private newClipId(): ClipId {
    return `clip_sim_${++this.clipCounter}` as ClipId;
  }

  private recordAction(
    snapshot: ProjectSnapshot,
    action: { origin: "user" | "tantra"; label: string; txId?: TxId; affectedClipIds: string[] },
  ): void {
    const record: ActionRecord = {
      id: `act_sim_${++this.actionCounter}` as ActionRecord["id"],
      origin: action.origin,
      label: action.label,
      ...(action.txId ? { txId: action.txId } : {}),
      status: "success",
      affectedClipIds: action.affectedClipIds as ClipId[],
      createdAssetIds: [],
      at: this.clock.isoNow(),
    };
    snapshot.recentActions = [...snapshot.recentActions, record].slice(-this.historyLimit);
  }

  private portError(code: ErrorCode, message: string): PortError {
    return new PortError(tantraError(code, message));
  }

  private emit(event: EditorEvent): void {
    for (const listener of this.listeners) listener(event);
  }
}
