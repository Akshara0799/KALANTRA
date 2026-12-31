import type { DatabaseSync } from "node:sqlite";
import type { StoragePort } from "@kalantra/tantra-core";

/**
 * SQLite-backed `StoragePort` for Tantra's persistent per-project conversation
 * history and action ledger (`createStorageRoutes` in `@kalantra/tantra-gateway`).
 */
export function createDbStoragePort(db: DatabaseSync): StoragePort {
  return {
    async get<T = unknown>(key: string): Promise<T | undefined> {
      const row = db.prepare("SELECT value_json FROM tantra_values WHERE key = ?").get(key) as
        | { value_json: string }
        | undefined;
      return row ? (JSON.parse(row.value_json) as T) : undefined;
    },

    async set<T = unknown>(key: string, value: T): Promise<void> {
      const ts = new Date().toISOString();
      db.prepare(
        `INSERT INTO tantra_values (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      ).run(key, JSON.stringify(value), ts);
    },

    async delete(key: string): Promise<void> {
      db.prepare("DELETE FROM tantra_values WHERE key = ?").run(key);
      db.prepare("DELETE FROM tantra_streams WHERE key = ?").run(key);
    },

    async append<T = unknown>(key: string, record: T): Promise<void> {
      const ts = new Date().toISOString();
      db.prepare("INSERT INTO tantra_streams (key, record_json, created_at) VALUES (?, ?, ?)").run(
        key,
        JSON.stringify(record),
        ts,
      );
    },

    async read<T = unknown>(key: string, options?: { limit?: number }): Promise<T[]> {
      const limit = options?.limit ?? 1000;
      const rows = db
        .prepare("SELECT record_json FROM tantra_streams WHERE key = ? ORDER BY seq ASC LIMIT ?")
        .all(key, limit) as Array<{ record_json: string }>;
      return rows.map((r) => JSON.parse(r.record_json) as T);
    },
  };
}
