import type { StoragePort } from "../ports/storage";

/** In-memory StoragePort for tests, evals and the playground. Values are deep-copied. */
export function createMemoryStorage(): StoragePort {
  const values = new Map<string, unknown>();
  const streams = new Map<string, unknown[]>();
  const copy = <T>(v: T): T => structuredClone(v);
  return {
    async get<T>(key: string) {
      return values.has(key) ? copy(values.get(key) as T) : undefined;
    },
    async set<T>(key: string, value: T) {
      values.set(key, copy(value));
    },
    async delete(key: string) {
      values.delete(key);
    },
    async append<T>(stream: string, record: T) {
      // In place: appending does not copy the whole stream (audit PERF-03).
      const list = streams.get(stream) ?? [];
      if (!streams.has(stream)) streams.set(stream, list);
      list.push(copy(record));
    },
    async read<T>(stream: string, options?: { limit?: number }) {
      const all = (streams.get(stream) ?? []) as T[];
      return copy(options?.limit === undefined ? all : all.slice(-options.limit));
    },
  };
}
