/**
 * StoragePort: persistence for Tantra-owned data (conversation threads, action
 * ledger, focus memory). Adapters: in memory (tests, evals) and IndexedDB (browser, audit PER-01); Person 2's
 * backend later. Values are JSON-serialisable. Keys are namespaced by project.
 */
export interface StoragePort {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<void>;
  /** Append-only log, e.g. the action ledger. */
  append<T>(stream: string, record: T): Promise<void>;
  read<T>(stream: string, options?: { limit?: number }): Promise<T[]>;
}
