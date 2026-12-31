/**
 * KalantraEditor: Tantra's EditorPort over the Kalantra engine's commands.
 *
 * Transactions. With engine change E1 (`history.begin` / `savepoint` / `commit` /
 * `rollback`) a Tantra plan is one undo step under its own label: each command
 * runs after a savepoint, and a command that fails or is not exactly what was
 * asked is rolled back to it alone. An engine without E1 gets the emulation:
 * - begin: note the undo labels (`history.list`);
 * - each command: count the undo steps it added;
 * - rollback: undo that many steps, then drop them from redo, so the project
 *   is exactly as before (undo restores whole-project copies);
 * - commit: remember the step count; `undo(txId)` undoes that many steps.
 * Either way `undo(txId)` works only if the project has not changed since the
 * commit (else TRANSACTION_CONFLICT). Emulation limits: the editor's Edit > Undo
 * shows a plan as several steps, and a user edit made while a transaction is
 * open is undone with it on rollback.
 *
 * Revision. Tantra's revision must stay put inside a transaction and on
 * rollback, and never go down. The engine raises its own counter on every edit
 * and every undo. The adapter reports `engine revision - offset`, holds the base
 * value while a transaction is open, and on rollback grows the offset by the
 * engine bumps the transaction used.
 *
 * Events. The adapter emits events for its own commits and undos, and looks for
 * the user's changes when the page says the project changed (E2's
 * `kalantra:changed`, through `transport.onChanged`) or, without it, every
 * `pollMs`. A new `documentEpoch` (another project was opened) is `project.closed`.
 *
 * Generated media. The media job service hands finished assets to
 * `registerAsset`; the page imports a file for each (`importGeneratedAsset`) and
 * the snapshot shows it under the job's asset id, with its origin and provenance.
 * Generated media survives rollback and undo, as in the simulator: an asset that
 * a rollback or undo took out of the bin is imported again.
 *
 * All engine work runs one call at a time through a queue, so a poll never
 * lands between the steps of a command, and an import queued by registerAsset
 * finishes before any later snapshot is read.
 */
import {
  EditorCommandSchema,
  clipFingerprint,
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
import { simulateCommands } from "@kalantra/tantra-editor-sim";
import { compileCommand, PrecheckFailure, type EngineCall } from "./compile";
import {
  binItems,
  ENGINE_HISTORY_LIMIT,
  type KHistoryList,
  type KProjectInspect,
  type KSequenceInspect,
} from "./engine-json";
import { mapEngineError } from "./errors";
import { engineId, toSnapshot } from "./snapshot";
import type { KalantraTransport } from "./transport";

/** Tools that run on the editor alone (media tools need the job service too). */
export const KALANTRA_EDITOR_TOOLS = [
  "project.summary",
  "timeline.find_clips",
  "timeline.trim_clip",
  "timeline.split_clip",
  "timeline.move_clip",
  "timeline.delete_clips",
  "timeline.set_clip_volume",
  "timeline.add_asset",
  "timeline.apply_transition",
  "timeline.add_title",
  "history.undo_tantra_transaction",
] as const;

export interface KalantraEditorOptions {
  transport: KalantraTransport;
  /** Tool names for `capabilities.tools`. Default: KALANTRA_EDITOR_TOOLS. */
  tools?: readonly string[];
  clock?: Clock;
  /** Without change events: how often to look for the user's edits while someone is subscribed. 0 = never. Default 1000 ms. */
  pollMs?: number;
  /** `project.id` in snapshots. Default: the project's path, else its name, when the adapter first reads it. */
  projectId?: string;
  /** Engine undo limit (`History::limit`). */
  historyLimit?: number;
  /** Entries kept in `recentActions`. Default 20. */
  recentActionsLimit?: number;
  /** Puts a generated asset's file into the editor's bin; resolves with the new item id. */
  importGeneratedAsset?: (asset: Asset) => Promise<number>;
  /** Use the engine's transactions (E1) when it has them. Default true. */
  useEngineTransactions?: boolean;
  /**
   * Read-only engine commands read tools may run (EditorPort.query), e.g. those the command
   * catalog classes as read. Without it the adapter answers no queries.
   */
  queryAllowed?: (command: string) => boolean;
}

interface OpenTx {
  info: TransactionInfo;
  engineRevisionAtBegin: number;
  /** Emulation: undo steps the transaction added. */
  steps: number;
  /** The engine's own transaction (E1) is open. */
  engine: boolean;
  commandCount: number;
  changes: { created: Set<string>; modified: Set<string>; deleted: Set<string> };
}

interface CommittedTx {
  txId: TxId;
  label: string;
  steps: number;
  engineRevisionAfter: number;
}

interface GeneratedAsset {
  asset: Asset;
  /** The engine item once imported. */
  item?: number;
  /**
   * A job's update of an item that was already in the bin (a transcript of an
   * imported clip): its facts are added to that item; it is never imported again.
   */
  update?: true;
}

/**
 * The default `project.id` for a Kalantra project: its path, else its name. Apps that link
 * the project to a backend project look it up by this id (apps/tantra-kalantra, backend.ts).
 */
export function kalantraProjectId(project: Pick<KProjectInspect, "name" | "path">): string {
  return `kalantra:${(project.path ?? project.name).slice(0, 110)}`;
}

/**
 * Undo steps added between two `history.list` readings, given the engine's
 * limit. Below the limit the answer is the length difference. At the limit old
 * steps fall off the front, and with repeating labels several counts can fit:
 * then `revisionDelta` (the engine revision change; one per edit) decides.
 */
export function addedSteps(
  before: readonly string[],
  after: readonly string[],
  limit = ENGINE_HISTORY_LIMIT,
  revisionDelta?: number,
): number {
  const fits: number[] = [];
  for (let added = 0; added <= Math.max(after.length, revisionDelta ?? 0); added++) {
    const dropped = Math.min(before.length, Math.max(0, before.length + added - limit));
    const kept = before.length - dropped;
    if (after.length !== Math.min(limit, kept + added)) continue;
    let same = true;
    for (let i = 0; i < kept && same; i++) same = after[i] === before[i + dropped];
    if (same) fits.push(added);
  }
  if (fits.length === 0) return Math.max(0, after.length - before.length); // history cleared or rewritten
  if (fits.length === 1 || revisionDelta === undefined) return fits[0]!;
  return fits.includes(revisionDelta)
    ? revisionDelta
    : Math.max(...fits.filter((n) => n <= revisionDelta), fits[0]!);
}

function diffChanges(before: ProjectSnapshot, after: ProjectSnapshot): ChangeSet {
  const index = (s: ProjectSnapshot) =>
    new Map(s.sequence.tracks.flatMap((t) => t.clips.map((c) => [c.id, clipFingerprint(c)] as const)));
  const was = index(before);
  const now = index(after);
  const ids = (xs: Iterable<string>) => [...xs] as ClipId[];
  const assetsBefore = new Set(before.assets.map((a) => a.id));
  return {
    clipsCreated: ids([...now.keys()].filter((k) => !was.has(k))),
    clipsModified: ids([...now.keys()].filter((k) => was.has(k) && was.get(k) !== now.get(k))),
    clipsDeleted: ids([...was.keys()].filter((k) => !now.has(k))),
    assetsCreated: after.assets.filter((a) => !assetsBefore.has(a.id)).map((a) => a.id),
  };
}

export class KalantraEditor implements EditorPort {
  private readonly transport: KalantraTransport;
  private readonly tools: readonly string[];
  private readonly clock: Clock;
  private readonly pollMs: number;
  private readonly historyLimit: number;
  private readonly recentActionsLimit: number;
  private readonly importGeneratedAsset: ((asset: Asset) => Promise<number>) | undefined;
  private readonly useEngineTransactions: boolean;
  /** Whether the engine has E1; read on the first transaction. */
  private engineHasTransactions: boolean | undefined;
  private projectId: string | undefined;
  private tx: OpenTx | undefined;
  private readonly committed: CommittedTx[] = [];
  /** The transaction undo() reverted last, while a redo can still bring it back. */
  private undone: { tx: CommittedTx; engineRevisionAfter: number } | undefined;
  private readonly actions: ActionRecord[] = [];
  private readonly generated = new Map<string, GeneratedAsset>();
  private offset = 0;
  private lastSeen: { revision: number; selection: string; epoch: number | undefined } | undefined;
  private readonly listeners = new Set<(event: EditorEvent) => void>();
  private stopWatching: (() => void) | undefined;
  private queue: Promise<unknown> = Promise.resolve();
  private txCounter = 0;
  private actionCounter = 0;
  /** Read tools' engine reads (EditorPort.query), when `queryAllowed` was given. */
  readonly query?: (command: string, params: Record<string, unknown>) => Promise<unknown>;

  constructor(options: KalantraEditorOptions) {
    this.transport = options.transport;
    this.tools = options.tools ?? KALANTRA_EDITOR_TOOLS;
    this.clock = options.clock ?? systemClock;
    this.pollMs = options.pollMs ?? 1000;
    this.historyLimit = options.historyLimit ?? ENGINE_HISTORY_LIMIT;
    this.recentActionsLimit = options.recentActionsLimit ?? 20;
    this.projectId = options.projectId;
    this.importGeneratedAsset = options.importGeneratedAsset;
    this.useEngineTransactions = options.useEngineTransactions ?? true;
    const allowed = options.queryAllowed;
    if (allowed) {
      this.query = (command, params) =>
        this.serial(async () => {
          if (!allowed(command)) {
            throw this.portError(
              "UNSUPPORTED_OPERATION",
              `${command} is not a read-only command Tantra may run.`,
            );
          }
          try {
            return await this.transport.execute(command, params);
          } catch (error) {
            throw new PortError(mapEngineError(error, command));
          }
        });
    }
  }

  // ------------------------------------------------------------ EditorPort

  simulate(snapshot: ProjectSnapshot, commands: readonly EditorCommand[]): SimulationResult | undefined {
    // A preview only: the simulator's semantics, which the real result is verified against anyway.
    return simulateCommands(snapshot, commands);
  }

  getSnapshot(): Promise<ProjectSnapshot> {
    return this.serial(async () => (await this.read()).snapshot);
  }

  beginTransaction(options: { label: string; origin: "tantra" }): Promise<TransactionInfo> {
    return this.serial(async () => {
      if (this.tx) throw this.portError("TRANSACTION_CONFLICT", "Another transaction is already open.");
      if (this.engineHasTransactions === undefined) {
        const history = await this.engine<KHistoryList>("history.list");
        this.engineHasTransactions = this.useEngineTransactions && "transaction" in history;
      }
      const project = await this.engine<KProjectInspect>("project.inspect");
      const info: TransactionInfo = {
        txId: `tx_kal_${++this.txCounter}` as TxId,
        label: options.label,
        origin: options.origin,
        baseRevision: this.reported(project.revision),
      };
      if (this.engineHasTransactions) await this.engine("history.begin", { label: options.label });
      this.tx = {
        info,
        engineRevisionAtBegin: project.revision,
        steps: 0,
        engine: this.engineHasTransactions,
        commandCount: 0,
        changes: { created: new Set(), modified: new Set(), deleted: new Set() },
      };
      return info;
    });
  }

  execute(txId: TxId, command: EditorCommand): Promise<CommandResult> {
    return this.serial(async () => {
      const tx = this.requireTx(txId);
      const revision = tx.info.baseRevision;
      const failed = (error: TantraError): CommandResult => ({
        status: "failed",
        revision,
        changes: { clipsCreated: [], clipsModified: [], clipsDeleted: [], assetsCreated: [] },
        error,
      });
      const parsed = EditorCommandSchema.safeParse(command);
      if (!parsed.success) return failed(tantraError("INVALID_ARGUMENT", parsed.error.message));

      const before = await this.read();
      let compiled;
      try {
        compiled = compileCommand(parsed.data, before.snapshot, before.sequence, (id) => this.assetItem(id));
      } catch (error) {
        if (error instanceof PrecheckFailure) return failed(error.error);
        throw error;
      }

      // How to take this one command back if it fails: a savepoint (E1), or its undo steps.
      const savepoint = tx.engine
        ? (await this.engine<{ savepoint: number }>("history.savepoint")).savepoint
        : undefined;
      const historyBefore = tx.engine ? [] : (await this.engine<KHistoryList>("history.list")).undo;
      const revisionBefore = before.project.revision;
      let engineFailure: TantraError | undefined;
      const call: EngineCall = async (name, params) => {
        try {
          return await this.transport.execute(name, params);
        } catch (error) {
          engineFailure = mapEngineError(error, name);
          throw error;
        }
      };
      try {
        await compiled.run(call);
      } catch (error) {
        engineFailure ??= mapEngineError(error);
      }
      let added = 0;
      if (!tx.engine) {
        const historyAfter = (await this.engine<KHistoryList>("history.list")).undo;
        const revisionAfter = (await this.engine<KProjectInspect>("project.inspect")).revision;
        added = addedSteps(historyBefore, historyAfter, this.historyLimit, revisionAfter - revisionBefore);
      }
      const takeBack = async () => {
        if (savepoint !== undefined) await this.engine("history.rollback", { to: savepoint });
        else await this.undoSteps(added, true);
      };
      if (engineFailure) {
        await takeBack();
        return failed(engineFailure);
      }
      const after = await this.read();
      const mismatch = compiled.verify(after.snapshot);
      if (mismatch) {
        await takeBack();
        return failed(mismatch);
      }
      tx.steps += added;
      tx.commandCount++;
      const changes = diffChanges(before.snapshot, after.snapshot);
      for (const id of changes.clipsCreated) tx.changes.created.add(id);
      for (const id of changes.clipsModified) tx.changes.modified.add(id);
      for (const id of changes.clipsDeleted) tx.changes.deleted.add(id);
      return { status: "success", revision, changes };
    });
  }

  commit(txId: TxId): Promise<TransactionOutcome> {
    return this.serial(async () => {
      const tx = this.requireTx(txId);
      this.tx = undefined;
      if (tx.engine) {
        const r = await this.engine<{ steps: number }>("history.commit");
        tx.steps = r.steps > 0 ? 1 : 0;
      }
      const engineRevision = (await this.engine<KProjectInspect>("project.inspect")).revision;
      const revision = this.reported(engineRevision);
      if (tx.steps === 0) {
        this.markSeen(engineRevision);
        this.emit({ type: "transaction.finished", txId, outcome: "committed", revision });
        return { txId, outcome: "committed", revision };
      }
      this.committed.push({
        txId,
        label: tx.info.label,
        steps: tx.steps,
        engineRevisionAfter: engineRevision,
      });
      if (this.committed.length > 50) this.committed.shift();
      const affected = [...tx.changes.created, ...tx.changes.modified, ...tx.changes.deleted];
      this.record({
        origin: tx.info.origin,
        label: tx.info.label,
        txId,
        affectedClipIds: [...new Set(affected)] as ClipId[],
      });
      this.markSeen(engineRevision);
      this.emit({ type: "transaction.finished", txId, outcome: "committed", revision });
      this.emit({ type: "project.changed", revision, origin: "tantra" });
      return { txId, outcome: "committed", revision };
    });
  }

  rollback(txId: TxId): Promise<TransactionOutcome> {
    return this.serial(async () => {
      const tx = this.requireTx(txId);
      this.tx = undefined;
      if (tx.engine) await this.engine("history.rollback");
      else await this.undoSteps(tx.steps, true);
      await this.restoreGenerated();
      const engineRevision = (await this.engine<KProjectInspect>("project.inspect")).revision;
      // Report the base revision again: the bumps of the edits and their undo are absorbed.
      this.offset = Math.max(this.offset, engineRevision - tx.info.baseRevision);
      const revision = this.reported(engineRevision);
      this.markSeen(engineRevision);
      this.emit({ type: "transaction.finished", txId, outcome: "rolled_back", revision });
      return { txId, outcome: "rolled_back", revision };
    });
  }

  undo(txId: TxId): Promise<TransactionOutcome> {
    return this.serial(async () => {
      if (this.tx)
        throw this.portError("TRANSACTION_CONFLICT", "Finish the open transaction before undoing.");
      const last = this.committed.at(-1);
      if (!last || last.txId !== txId) {
        const known = this.committed.some((c) => c.txId === txId);
        throw this.portError(
          "TRANSACTION_CONFLICT",
          known
            ? "Later edits were made after this change; undo them first."
            : `Transaction ${txId} is not in the undo history.`,
        );
      }
      const engineRevision = (await this.engine<KProjectInspect>("project.inspect")).revision;
      if (engineRevision !== last.engineRevisionAfter) {
        throw this.portError(
          "TRANSACTION_CONFLICT",
          "The project changed since this transaction was committed.",
        );
      }
      await this.undoSteps(last.steps, false);
      this.committed.pop();
      const undoneAt = (await this.engine<KProjectInspect>("project.inspect")).revision;
      await this.restoreGenerated();
      const after = (await this.engine<KProjectInspect>("project.inspect")).revision;
      const revision = this.reported(after);
      // Putting generated media back in the bin is an edit, which ends the editor's redo.
      this.undone = after === undoneAt ? { tx: last, engineRevisionAfter: after } : undefined;
      this.record({ origin: "tantra", label: `Undo: ${last.label}`, affectedClipIds: [] });
      this.markSeen(after);
      this.emit({ type: "project.changed", revision, origin: "tantra" });
      return { txId, outcome: "rolled_back", revision };
    });
  }

  redo(txId: TxId): Promise<TransactionOutcome> {
    return this.serial(async () => {
      if (this.tx)
        throw this.portError("TRANSACTION_CONFLICT", "Finish the open transaction before redoing.");
      const undone = this.undone;
      const engineRevision = (await this.engine<KProjectInspect>("project.inspect")).revision;
      if (!undone || undone.tx.txId !== txId || engineRevision !== undone.engineRevisionAfter) {
        throw this.portError("TRANSACTION_CONFLICT", "The project changed since that change was undone.");
      }
      this.undone = undefined;
      for (let i = 0; i < undone.tx.steps; i++) await this.engine("edit.redo");
      const after = (await this.engine<KProjectInspect>("project.inspect")).revision;
      const revision = this.reported(after);
      this.committed.push({ ...undone.tx, engineRevisionAfter: after });
      this.record({
        origin: "tantra",
        label: undone.tx.label,
        txId,
        affectedClipIds: [],
      });
      this.markSeen(after);
      this.emit({ type: "project.changed", revision, origin: "tantra" });
      return { txId, outcome: "committed", revision };
    });
  }

  subscribe(listener: (event: EditorEvent) => void): () => void {
    this.listeners.add(listener);
    if (!this.stopWatching) {
      if (this.transport.onChanged) {
        this.stopWatching = this.transport.onChanged(() => void this.poll());
      } else if (this.pollMs > 0) {
        const timer = setInterval(() => void this.poll(), this.pollMs);
        this.stopWatching = () => clearInterval(timer);
      }
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0 && this.stopWatching) {
        this.stopWatching();
        this.stopWatching = undefined;
      }
    };
  }

  /**
   * Records an asset made by a media job (MediaToolsPort's registerAsset). It is in
   * every snapshot from now on; its file is imported into the bin before the next
   * snapshot is read. A job's update of an item already in the bin (a transcript)
   * adds to that item instead: no second file is imported.
   */
  registerAsset(asset: Asset): void {
    const known = this.generated.get(asset.id);
    const existing = known ? undefined : engineId(asset.id);
    const entry: GeneratedAsset = {
      asset: structuredClone(asset),
      ...(known?.item ? { item: known.item } : {}),
      ...(known?.update ? { update: true as const } : {}),
      ...(existing !== undefined ? { item: existing, update: true as const } : {}),
    };
    this.generated.set(asset.id, entry);
    if (entry.item === undefined) void this.serial(() => this.importOne(entry)).catch(() => undefined);
  }

  /** Looks for changes made outside Tantra once (events or the timer call this). Exposed for tests. */
  poll(): Promise<void> {
    return this.serial(async () => {
      if (this.tx || this.listeners.size === 0) return;
      let project: KProjectInspect;
      let sequence: KSequenceInspect;
      try {
        project = await this.engine<KProjectInspect>("project.inspect");
        sequence = await this.engine<KSequenceInspect>("sequence.inspect");
      } catch {
        return; // not running yet, or no sequence open: try again next time
      }
      const selection = sequence.selection.join(",");
      const seen = this.lastSeen;
      this.lastSeen = { revision: project.revision, selection, epoch: project.documentEpoch };
      if (!seen) return;
      if (
        project.documentEpoch !== undefined &&
        project.documentEpoch !== seen.epoch &&
        seen.epoch !== undefined
      ) {
        // Another project: Tantra's undo history and generated media belonged to the old one.
        this.committed.length = 0;
        this.generated.clear();
        this.emit({ type: "project.closed" });
      } else if (project.revision !== seen.revision) {
        this.emit({ type: "project.changed", revision: this.reported(project.revision), origin: "user" });
      } else if (selection !== seen.selection) {
        this.emit({ type: "selection.changed", revision: this.reported(project.revision) });
      }
    }).catch(() => undefined);
  }

  // ------------------------------------------------------------ Internals

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work, work);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async engine<T>(command: string, params: Record<string, unknown> = {}): Promise<T> {
    try {
      return (await this.transport.execute(command, params)) as T;
    } catch (error) {
      throw new PortError(mapEngineError(error, command));
    }
  }

  /** The engine item behind an asset id (a bin item's, or a generated asset's once imported). */
  itemOf(assetId: string): number | undefined {
    return this.assetItem(assetId);
  }

  /** The engine item behind an asset id: a generated asset's, else the id itself. */
  private assetItem(assetId: string): number | undefined {
    return this.generated.get(assetId)?.item ?? engineId(assetId);
  }

  /** Imports one generated asset's file, inside the open transaction if there is one. */
  private async importOne(entry: GeneratedAsset): Promise<void> {
    if (!this.importGeneratedAsset || entry.item !== undefined) return;
    const counting = this.tx && !this.tx.engine;
    const before = counting ? (await this.engine<KHistoryList>("history.list")).undo : [];
    const item = await this.importGeneratedAsset(entry.asset);
    await this.engine("clip.rename", { item, name: entry.asset.name });
    entry.item = item;
    if (counting && this.tx) {
      const after = (await this.engine<KHistoryList>("history.list")).undo;
      this.tx.steps += addedSteps(before, after, this.historyLimit);
    }
  }

  /** After a rollback or undo: generated media it took out of the bin goes back in. */
  private async restoreGenerated(): Promise<void> {
    if (this.generated.size === 0 || !this.importGeneratedAsset) return;
    const project = await this.engine<KProjectInspect>("project.inspect");
    const present = new Set(binItems(project.root).map((i) => i.item));
    for (const entry of this.generated.values()) {
      if (entry.item !== undefined && !entry.update && !present.has(entry.item)) {
        delete entry.item;
        await this.importOne(entry);
      }
    }
  }

  private async read(): Promise<{
    snapshot: ProjectSnapshot;
    project: KProjectInspect;
    sequence: KSequenceInspect;
  }> {
    const project = await this.engine<KProjectInspect>("project.inspect");
    if (project.activeSequence === null || project.activeSequence === undefined) {
      throw this.portError("PRECONDITION_FAILED", "No sequence is open in the editor.");
    }
    const sequence = await this.engine<KSequenceInspect>("sequence.inspect");
    this.projectId ??= kalantraProjectId(project);
    const imported = new Map<number, Asset>();
    const pending: Asset[] = [];
    for (const entry of this.generated.values()) {
      if (entry.item !== undefined) imported.set(entry.item, entry.asset);
      else pending.push(entry.asset);
    }
    const snapshot = toSnapshot({
      project,
      sequence,
      revision: this.tx ? this.tx.info.baseRevision : this.reported(project.revision),
      projectId: this.projectId,
      tools: this.tools,
      recentActions: this.actions,
      capturedAt: this.clock.isoNow(),
      generated: imported,
      pending,
    });
    return { snapshot, project, sequence };
  }

  private reported(engineRevision: number): number {
    return Math.max(0, engineRevision - this.offset);
  }

  private async undoSteps(count: number, dropRedo: boolean): Promise<void> {
    for (let i = 0; i < count; i++) await this.engine("edit.undo");
    if (dropRedo && count > 0) await this.engine("history.deleteRedoable");
  }

  private markSeen(engineRevision: number): void {
    this.lastSeen = {
      revision: engineRevision,
      selection: this.lastSeen?.selection ?? "",
      epoch: this.lastSeen?.epoch,
    };
  }

  private requireTx(txId: TxId): OpenTx {
    if (!this.tx || this.tx.info.txId !== txId) {
      throw this.portError("TRANSACTION_CONFLICT", `Transaction ${txId} is not open.`);
    }
    return this.tx;
  }

  private record(entry: Pick<ActionRecord, "origin" | "label" | "affectedClipIds"> & { txId?: TxId }): void {
    // Oldest first, newest last, as the simulator keeps them: Tantra reads the end as the latest.
    this.actions.push({
      id: `act_kal_${++this.actionCounter}` as ActionRecord["id"],
      origin: entry.origin,
      label: entry.label,
      ...(entry.txId ? { txId: entry.txId } : {}),
      status: "success",
      affectedClipIds: entry.affectedClipIds,
      createdAssetIds: [],
      at: this.clock.isoNow(),
    });
    if (this.actions.length > this.recentActionsLimit)
      this.actions.splice(0, this.actions.length - this.recentActionsLimit);
  }

  private emit(event: EditorEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch {
        // a listener's failure must not break the editor port
      }
    }
  }

  private portError(code: ErrorCode, message: string): PortError {
    return new PortError(tantraError(code, message));
  }
}
