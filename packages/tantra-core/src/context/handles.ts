/**
 * Short per-turn handles for project objects (ADR 0006).
 *
 * C1.. clips (track order, then time), T1.. tracks, M1.. media assets
 * (not "A": editors name audio tracks A1, A2),
 * X1.. Tantra transactions (X1 = most recent). The model only ever sees
 * handles; the validator maps them back. Handles are rebuilt every turn from
 * the snapshot, so they are deterministic for a given project state.
 */
import type { ProjectSnapshot, RefKind } from "@kalantra/tantra-contracts";

export type HandleKind = "clip" | "track" | "asset" | "transaction";

const PREFIX: Record<HandleKind, string> = { clip: "C", track: "T", asset: "M", transaction: "X" };

export interface HandleMap {
  /** Real ID for a handle of the given kind, or undefined. */
  resolve(handle: string, kind: HandleKind): string | undefined;
  /** Handle for a real ID, or undefined if the object has none this turn. */
  handleOf(id: string): string | undefined;
  readonly size: number;
}

export function buildHandles(snapshot: ProjectSnapshot): HandleMap {
  const toId = new Map<string, string>();
  const toHandle = new Map<string, string>();
  const add = (kind: HandleKind, ids: string[]) => {
    ids.forEach((id, i) => {
      const handle = `${PREFIX[kind]}${i + 1}`;
      toId.set(handle, id);
      if (!toHandle.has(id)) toHandle.set(id, handle);
    });
  };
  add(
    "track",
    snapshot.sequence.tracks.map((t) => t.id),
  );
  add(
    "clip",
    snapshot.sequence.tracks.flatMap((t) =>
      [...t.clips].sort((a, b) => a.startFrame - b.startFrame).map((c) => c.id),
    ),
  );
  add(
    "asset",
    snapshot.assets.map((a) => a.id),
  );
  const tantraTx = [...snapshot.recentActions]
    .reverse()
    .filter((a) => a.origin === "tantra" && a.txId)
    .map((a) => a.txId as string);
  add("transaction", [...new Set(tantraTx)]);

  return {
    resolve(handle, kind) {
      return handle.startsWith(PREFIX[kind]) ? toId.get(handle) : undefined;
    },
    handleOf: (id) => toHandle.get(id),
    get size() {
      return toId.size;
    },
  };
}

/** The handle kind behind a tool ref kind ("clips" -> "clip"). */
export function handleKindFor(ref: RefKind): HandleKind {
  return ref === "clips" ? "clip" : ref;
}

/**
 * Replaces handles the model wrote in user-facing text (a plan's goal, an answer)
 * with what the user sees: "Opening shot" for a clip, V1 for a track, the file
 * name for a media asset. Handles are internal and change between turns.
 * Unknown handles and X (earlier changes) are left as they are, and so is a
 * token used as an ordinary word: after "a" or "an" ("an M1 Mac"), or joined to
 * the next word or number ("M1-based", "T2.5") (audit COR-08).
 */
export function nameHandles(text: string, handles: HandleMap, snapshot: ProjectSnapshot): string {
  return text.replace(/\b([CTM])(\d+)\b/g, (match, _kind, _n, offset: number) => {
    const before = text.slice(0, offset);
    const after = text.slice(offset + match.length);
    if (/\b(?:a|an)\s+$/i.test(before) || /^[-.]\w/.test(after) || /[-.]$/.test(before)) return match;
    const clipId = handles.resolve(match, "clip");
    if (clipId) {
      const clip = snapshot.sequence.tracks.flatMap((t) => t.clips).find((c) => c.id === clipId);
      if (clip?.label) return `"${clip.label}"`;
      // No label: the clip's file name, as the editor shows it.
      const file = clip && snapshot.assets.find((a) => a.id === clip.assetId)?.name;
      return file ?? match;
    }
    const trackId = handles.resolve(match, "track");
    if (trackId) return snapshot.sequence.tracks.find((t) => t.id === trackId)?.name ?? match;
    const assetId = handles.resolve(match, "asset");
    if (assetId) return snapshot.assets.find((a) => a.id === assetId)?.name ?? match;
    return match;
  });
}

/**
 * Replaces every string that is a real id known to the handle map with its
 * handle, deep in a value (read-tool results, audit SEC-04), so the model only
 * ever sees handles (ADR 0006).
 */
export function idsToHandles(value: unknown, handles: HandleMap): unknown {
  if (typeof value === "string") return handles.handleOf(value) ?? value;
  if (Array.isArray(value)) return value.map((v) => idsToHandles(v, handles));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, idsToHandles(v, handles)]));
  }
  return value;
}
