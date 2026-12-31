import type {
  ChangeSet,
  CommandResult,
  EditorCommand,
  EditorEvent,
  ProjectSnapshot,
  TransactionInfo,
  TransactionOutcome,
  TxId,
} from "@kalantra/tantra-contracts";

/**
 * EditorPort: how Tantra reads and changes the project. Implemented by
 * Person 1's command bus (packages/tantra-editor-kalantra, at integration) and by
 * the in-memory simulator (packages/tantra-editor-sim, Phase 1).
 *
 * Contract:
 * - getSnapshot() returns the committed state plus selection and playhead.
 *   Inside an open transaction it returns the in-transaction state, so Tantra can
 *   verify each step before committing.
 * - All mutations go through execute() inside a transaction opened by Tantra.
 *   commit() makes the whole transaction ONE undo step in the editor history;
 *   rollback() restores the exact pre-transaction state (ENG-011).
 * - undo(txId) reverts a committed Tantra transaction. If later edits depend on
 *   it, the editor rejects with TRANSACTION_CONFLICT instead of guessing.
 * - redo(txId) is optional: it reapplies the transaction undo() reverted last, as one
 *   undo step under the same id. Anything changed since rejects with
 *   TRANSACTION_CONFLICT and changes nothing.
 * - Methods reject with PortError (ports/errors.ts).
 * - simulate() is optional: a pure dry run of commands on a copy of a snapshot,
 *   used to preview plans whose later steps use an earlier step's result
 *   (for example "split, then delete the right half"). It never changes the
 *   project and returns undefined when a command would fail.
 */
export interface SimulationResult {
  after: ProjectSnapshot;
  changes: ChangeSet;
}

export type SimulateCommands = (
  snapshot: ProjectSnapshot,
  commands: readonly EditorCommand[],
) => SimulationResult | undefined;

/**
 * A read-only engine command and its answer (for example `effects.list`, `color.inspect`):
 * what read tools see beyond the snapshot. The editor refuses commands that change anything.
 */
export type QueryEditor = (command: string, params: Record<string, unknown>) => Promise<unknown>;

export interface EditorPort {
  getSnapshot(): Promise<ProjectSnapshot>;
  beginTransaction(options: { label: string; origin: "tantra" }): Promise<TransactionInfo>;
  execute(txId: TxId, command: EditorCommand): Promise<CommandResult>;
  commit(txId: TxId): Promise<TransactionOutcome>;
  rollback(txId: TxId): Promise<TransactionOutcome>;
  undo(txId: TxId): Promise<TransactionOutcome>;
  redo?(txId: TxId): Promise<TransactionOutcome>;
  subscribe(listener: (event: EditorEvent) => void): () => void;
  simulate?: SimulateCommands;
  query?: QueryEditor;
}
