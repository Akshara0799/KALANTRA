import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import { createIndexedDbStorage } from "./indexeddb-storage";

/**
 * The part of IndexedDB the adapter uses: open with an upgrade, one object store,
 * get / put / delete / getAllKeys. Requests succeed in a microtask and a
 * transaction completes in a later task, as in browsers. Values are cloned.
 */
function fakeIndexedDb() {
  const databases = new Map<string, Map<string, unknown>>();
  let opens = 0;
  const later = <T>(req: { result?: T; onsuccess?: () => void }, value: () => T) => {
    queueMicrotask(() => {
      req.result = value();
      req.onsuccess?.();
    });
    return req;
  };
  const factory = {
    open(name: string) {
      opens++;
      const isNew = !databases.has(name);
      const data = databases.get(name) ?? new Map<string, unknown>();
      databases.set(name, data);
      const stores = new Set<string>(isNew ? [] : ["kv"]);
      const db = {
        objectStoreNames: { contains: (s: string) => stores.has(s) },
        createObjectStore: (s: string) => stores.add(s),
        transaction() {
          const tx: { oncomplete?: () => void; objectStore: () => unknown } = {
            objectStore: () => ({
              get: (key: string) => later({}, () => structuredClone(data.get(key))),
              put: (value: unknown, key: string) =>
                later({}, () => void data.set(key, structuredClone(value))),
              delete: (key: string) => later({}, () => void data.delete(key)),
              getAllKeys: () => later({}, () => [...data.keys()]),
            }),
          };
          setTimeout(() => tx.oncomplete?.(), 0);
          return tx;
        },
      };
      const req: { result?: unknown; onsuccess?: () => void; onupgradeneeded?: () => void } = {};
      queueMicrotask(() => {
        req.result = db;
        if (isNew) req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };
  return { factory: factory as unknown as IDBFactory, databases, opens: () => opens };
}

describe("IndexedDB storage (audit PER-01)", () => {
  it("keeps values and streams, and a second adapter on the same database sees them", async () => {
    const idb = fakeIndexedDb();
    const a = createIndexedDbStorage({ factory: idb.factory });
    await a.set("tantra:p:thread", { messages: ["hi"] });
    await a.append("tantra:p:ledger", { n: 1 });
    await a.append("tantra:p:ledger", { n: 2 });

    // A reload: a new adapter over the same database.
    const b = createIndexedDbStorage({ factory: idb.factory });
    expect(await b.get("tantra:p:thread")).toEqual({ messages: ["hi"] });
    expect(await b.read("tantra:p:ledger")).toEqual([{ n: 1 }, { n: 2 }]);
    expect(await b.read("tantra:p:ledger", { limit: 1 })).toEqual([{ n: 2 }]);
    expect(await b.get("missing")).toBeUndefined();
    await b.delete("tantra:p:thread");
    expect(await b.get("tantra:p:thread")).toBeUndefined();
  });

  it("opens the database once and keeps only the last records of a stream", async () => {
    const idb = fakeIndexedDb();
    const storage = createIndexedDbStorage({ factory: idb.factory, maxStreamLength: 3 });
    for (let n = 1; n <= 5; n++) await storage.append("log", n);
    expect(await storage.read("log")).toEqual([3, 4, 5]);
    expect(idb.opens()).toBe(1);
  });

  it("clears one project and leaves the others", async () => {
    const idb = fakeIndexedDb();
    const storage = createIndexedDbStorage({ factory: idb.factory });
    await storage.set("tantra:a:thread", 1);
    await storage.append("tantra:a:ledger", 1);
    await storage.set("tantra:b:thread", 2);
    await storage.clear("tantra:a:");
    expect(await storage.get("tantra:a:thread")).toBeUndefined();
    expect(await storage.read("tantra:a:ledger")).toEqual([]);
    expect(await storage.get("tantra:b:thread")).toBe(2);
  });

  it("fails cleanly where there is no IndexedDB", async () => {
    const storage = createIndexedDbStorage({ factory: undefined as unknown as IDBFactory });
    const original = globalThis.indexedDB;
    // Node has no indexedDB global; make sure of it for this test.
    Object.defineProperty(globalThis, "indexedDB", { value: undefined, configurable: true });
    try {
      await expect(storage.get("x")).rejects.toThrow(/not available/);
    } finally {
      Object.defineProperty(globalThis, "indexedDB", { value: original, configurable: true });
    }
  });
});

/**
 * The same adapter against fake-indexeddb, a spec-compliant IndexedDB (it runs
 * the W3C platform tests): real transaction lifetimes, so a request issued
 * after the transaction has finished fails instead of quietly working, as it
 * would in a browser (audit v2 N-20).
 */
describe("IndexedDB storage on a spec-compliant IndexedDB (N-20)", () => {
  const fresh = () => createIndexedDbStorage({ factory: new IDBFactory(), dbName: "tantra-test" });

  it("keeps values and streams, and deletes them", async () => {
    const store = fresh();
    await store.set("tantra:p:thread", { messages: ["hi"], nested: { at: 1 } });
    expect(await store.get("tantra:p:thread")).toEqual({ messages: ["hi"], nested: { at: 1 } });
    await store.delete("tantra:p:thread");
    expect(await store.get("tantra:p:thread")).toBeUndefined();
    expect(await store.read("tantra:p:ledger")).toEqual([]);
  });

  it("loses no entry when many appends run at once (each append reads, then writes)", async () => {
    const store = fresh();
    await Promise.all(Array.from({ length: 25 }, (_, n) => store.append("tantra:p:ledger", { n })));
    const entries = await store.read<{ n: number }>("tantra:p:ledger");
    expect(entries.map((e) => e.n).sort((a, b) => a - b)).toEqual(Array.from({ length: 25 }, (_, n) => n));
    expect(await store.read("tantra:p:ledger", { limit: 3 })).toHaveLength(3);
  });

  it("caps a stream at its maximum length, keeping the newest entries", async () => {
    const store = createIndexedDbStorage({ factory: new IDBFactory(), maxStreamLength: 3 });
    for (let n = 0; n < 5; n++) await store.append("s", { n });
    expect(await store.read<{ n: number }>("s")).toEqual([{ n: 2 }, { n: 3 }, { n: 4 }]);
  });

  it("clears one project's keys only, and a second adapter sees what the first wrote", async () => {
    const factory = new IDBFactory();
    const a = createIndexedDbStorage({ factory });
    await a.set("tantra:p1:thread", 1);
    await a.append("tantra:p1:ledger", { n: 1 });
    await a.set("tantra:p2:thread", 2);
    const b = createIndexedDbStorage({ factory });
    expect(await b.get("tantra:p1:thread")).toBe(1);
    await b.clear("tantra:p1:");
    expect(await a.get("tantra:p1:thread")).toBeUndefined();
    expect(await a.read("tantra:p1:ledger")).toEqual([]);
    expect(await a.get("tantra:p2:thread")).toBe(2);
  });
});
