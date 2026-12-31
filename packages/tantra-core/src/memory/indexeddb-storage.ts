/**
 * StoragePort over the browser's IndexedDB (audit PER-01): the conversation
 * thread, the action ledger and the session's media spend survive a reload.
 *
 * One object store, out-of-line keys: `v:<key>` holds a value, `s:<stream>` an
 * append-only list (kept to the last `maxStreamLength` records). Only `open`,
 * `get`, `put`, `delete` and `getAllKeys` are used, so any IndexedDB works,
 * including the small fake in the tests.
 */
import type { StoragePort } from "../ports/storage";

export interface IndexedDbStorageOptions {
  /** Defaults to the global `indexedDB`. */
  factory?: IDBFactory;
  /** Database name. Default "tantra". */
  dbName?: string;
  /** Records kept per stream; older ones are dropped. Default 500. */
  maxStreamLength?: number;
}

export interface BrowserStorage extends StoragePort {
  /** Removes every value and stream whose key starts with `prefix` (e.g. "tantra:<projectId>:"). */
  clear(prefix: string): Promise<void>;
}

const STORE = "kv";

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error("IndexedDB request failed"));
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction aborted"));
  });
}

export function createIndexedDbStorage(options: IndexedDbStorageOptions = {}): BrowserStorage {
  const max = options.maxStreamLength ?? 500;
  let opened: Promise<IDBDatabase> | undefined;
  const db = (): Promise<IDBDatabase> => {
    opened ??= new Promise((resolve, reject) => {
      const factory = options.factory ?? globalThis.indexedDB;
      if (!factory) return reject(new Error("IndexedDB is not available here."));
      const req = factory.open(options.dbName ?? "tantra", 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error("Could not open IndexedDB."));
    });
    // A failed open is retried on the next call.
    opened.catch(() => (opened = undefined));
    return opened;
  };
  const read = async <T>(key: string): Promise<T | undefined> => {
    const tx = (await db()).transaction(STORE, "readonly");
    return (await request(tx.objectStore(STORE).get(key))) as T | undefined;
  };
  const write = async (fn: (store: IDBObjectStore) => Promise<void> | void): Promise<void> => {
    const tx = (await db()).transaction(STORE, "readwrite");
    const finished = done(tx);
    await fn(tx.objectStore(STORE));
    await finished;
  };

  return {
    get: <T>(key: string) => read<T>(`v:${key}`),
    set: (key, value) => write((store) => void store.put(value, `v:${key}`)),
    delete: (key) => write((store) => void store.delete(`v:${key}`)),
    append: (stream, record) =>
      write(async (store) => {
        const list = ((await request(store.get(`s:${stream}`))) as unknown[] | undefined) ?? [];
        list.push(record);
        store.put(list.slice(-max), `s:${stream}`);
      }),
    async read<T>(stream: string, readOptions?: { limit?: number }) {
      const all = (await read<T[]>(`s:${stream}`)) ?? [];
      return readOptions?.limit === undefined ? all : all.slice(-readOptions.limit);
    },
    clear: (prefix) =>
      write(async (store) => {
        const keys = (await request(store.getAllKeys())) as IDBValidKey[];
        for (const key of keys) {
          if (typeof key === "string" && (key.startsWith(`v:${prefix}`) || key.startsWith(`s:${prefix}`)))
            store.delete(key);
        }
      }),
  };
}
