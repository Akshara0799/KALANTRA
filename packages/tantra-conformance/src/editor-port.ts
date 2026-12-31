/**
 * EditorPort conformance (Person 1). Each check loads the reference project into
 * a fresh editor through the factory, then exercises one guarantee Tantra relies
 * on: transactions, exact rollback, one undo step per plan, honest change
 * reports, typed errors, dependent-undo conflicts, events, locked tracks.
 *
 * Usage (Vitest):
 *   for (const check of editorPortChecks((project) => loadIntoKalantra(project)))
 *     it(`${check.id}: ${check.requirement}`, () => check.run());
 */
import {
  ProjectSnapshotSchema,
  structuralFingerprint,
  type Clip,
  type ClipId,
  type EditorCommand,
  type EditorEvent,
  type ProjectSnapshot,
} from "@kalantra/tantra-contracts";
import type { EditorPort } from "@kalantra/tantra-core";
import { assert, expectPortError, type ConformanceCheck } from "./check";
import { referenceProject } from "./reference-project";

/** Loads the given project into a fresh editor and returns its port. */
export type EditorFactory = (project: ProjectSnapshot) => Promise<EditorPort>;

function clipByLabel(snapshot: ProjectSnapshot, label: string): Clip {
  for (const track of snapshot.sequence.tracks) {
    const clip = track.clips.find((c) => c.label === label);
    if (clip) return clip;
  }
  throw new Error(`The loaded project has no clip labelled "${label}".`);
}

const trimEnd = (clipId: ClipId, frames: number): EditorCommand => ({
  type: "clip.trim",
  clipId,
  trimStartFrames: 0,
  trimEndFrames: frames,
  ripple: false,
});

const volume = (clipId: ClipId, volumePercent: number): EditorCommand => ({
  type: "clip.set_volume",
  clipId,
  volumePercent,
});

async function fresh(factory: EditorFactory) {
  const port = await factory(referenceProject());
  const start = await port.getSnapshot();
  return { port, start, demo: clipByLabel(start, "Demo"), music: clipByLabel(start, "Background Music") };
}

async function commitOne(port: EditorPort, label: string, command: EditorCommand) {
  const tx = await port.beginTransaction({ label, origin: "tantra" });
  const result = await port.execute(tx.txId, command);
  assert(result.status === "success", `${command.type} failed: ${result.error?.message ?? "no error given"}`);
  await port.commit(tx.txId);
  return tx.txId;
}

export function editorPortChecks(factory: EditorFactory): ConformanceCheck[] {
  return [
    {
      id: "editor.snapshot-contract",
      requirement:
        "getSnapshot() returns a ProjectSnapshot that matches the contract, with the loaded clips.",
      async run() {
        const port = await factory(referenceProject());
        const snapshot = await port.getSnapshot();
        const parsed = ProjectSnapshotSchema.safeParse(snapshot);
        assert(parsed.success, `snapshot does not match the contract: ${parsed.error?.message ?? ""}`);
        for (const label of ["Intro", "Demo", "Background Music", "Voice-over"]) clipByLabel(snapshot, label);
      },
    },
    {
      id: "editor.commit-applies-exactly",
      requirement:
        "A committed trim of N frames shortens the clip by exactly N frames, reports the clip as modified, and raises the revision.",
      async run() {
        const { port, start, demo } = await fresh(factory);
        const tx = await port.beginTransaction({ label: "Tantra: trim", origin: "tantra" });
        const result = await port.execute(tx.txId, trimEnd(demo.id, 30));
        assert(result.status === "success", `trim failed: ${result.error?.message ?? ""}`);
        assert(
          result.changes.clipsModified.includes(demo.id),
          `CommandResult.changes.clipsModified must list ${demo.id}`,
        );
        const outcome = await port.commit(tx.txId);
        assert(outcome.outcome === "committed", `commit returned ${outcome.outcome}`);
        const after = await port.getSnapshot();
        const trimmed = clipByLabel(after, "Demo");
        assert(
          trimmed.durationFrames === demo.durationFrames - 30,
          `expected ${demo.durationFrames - 30} frames, got ${trimmed.durationFrames}`,
        );
        assert(after.revision > start.revision, "revision must increase on commit");
      },
    },
    {
      id: "editor.in-transaction-snapshot",
      requirement: "Inside an open transaction, getSnapshot() shows the uncommitted changes.",
      async run() {
        const { port, demo } = await fresh(factory);
        const tx = await port.beginTransaction({ label: "Tantra: trim", origin: "tantra" });
        await port.execute(tx.txId, trimEnd(demo.id, 30));
        const inside = await port.getSnapshot();
        assert(
          clipByLabel(inside, "Demo").durationFrames === demo.durationFrames - 30,
          "the in-transaction snapshot must show the trim",
        );
        await port.rollback(tx.txId);
      },
    },
    {
      id: "editor.rollback-restores",
      requirement: "rollback() restores the exact pre-transaction project and revision.",
      async run() {
        const { port, start, demo, music } = await fresh(factory);
        const tx = await port.beginTransaction({ label: "Tantra: two edits", origin: "tantra" });
        await port.execute(tx.txId, trimEnd(demo.id, 30));
        await port.execute(tx.txId, volume(music.id, 30));
        const outcome = await port.rollback(tx.txId);
        assert(outcome.outcome === "rolled_back", `rollback returned ${outcome.outcome}`);
        const after = await port.getSnapshot();
        assert(
          structuralFingerprint(after) === structuralFingerprint(start),
          "project differs from before the transaction",
        );
        assert(after.revision === start.revision, "revision must not change on rollback");
      },
    },
    {
      id: "editor.revision-monotonic",
      requirement:
        "The revision never goes down: not inside a transaction, not on commit, not on rollback (audit COR-04).",
      async run() {
        const { port, start, demo, music } = await fresh(factory);
        const seen = [start.revision];
        const look = async () => seen.push((await port.getSnapshot()).revision);
        for (const finish of ["rollback", "commit"] as const) {
          const tx = await port.beginTransaction({ label: `Tantra: ${finish}`, origin: "tantra" });
          await port.execute(tx.txId, trimEnd(demo.id, 30));
          await look();
          await port.execute(tx.txId, volume(music.id, 30));
          await look();
          await port[finish](tx.txId);
          await look();
        }
        for (let i = 1; i < seen.length; i++) {
          assert(
            seen[i]! >= seen[i - 1]!,
            `revision went from ${seen[i - 1]} to ${seen[i]} (${seen.join(", ")})`,
          );
        }
        assert(seen.at(-1)! > start.revision, "revision must increase on commit");
      },
    },
    {
      id: "editor.one-undo-step",
      requirement: "A committed transaction is one undo step: undo(txId) reverts all of its commands.",
      async run() {
        const { port, start, demo, music } = await fresh(factory);
        const tx = await port.beginTransaction({ label: "Tantra: two edits", origin: "tantra" });
        await port.execute(tx.txId, trimEnd(demo.id, 30));
        await port.execute(tx.txId, volume(music.id, 30));
        await port.commit(tx.txId);
        await port.undo(tx.txId);
        assert(
          structuralFingerprint(await port.getSnapshot()) === structuralFingerprint(start),
          "undo did not restore the project as it was before the transaction",
        );
      },
    },
    {
      id: "editor.failed-command-is-typed",
      requirement:
        "A command on a missing clip returns status failed with CLIP_NOT_FOUND (not an exception), and the transaction still rolls back cleanly.",
      async run() {
        const { port, start } = await fresh(factory);
        const tx = await port.beginTransaction({ label: "Tantra: bad", origin: "tantra" });
        const result = await port.execute(tx.txId, trimEnd("clip_does_not_exist" as ClipId, 10));
        assert(result.status === "failed", `expected status failed, got ${result.status}`);
        assert(result.error?.code === "CLIP_NOT_FOUND", `expected CLIP_NOT_FOUND, got ${result.error?.code}`);
        await port.rollback(tx.txId);
        assert(
          structuralFingerprint(await port.getSnapshot()) === structuralFingerprint(start),
          "project changed after a failed command was rolled back",
        );
      },
    },
    {
      id: "editor.locked-track",
      requirement: "A command on a clip in a locked track fails with TRACK_LOCKED.",
      async run() {
        const { port } = await fresh(factory);
        const vo = clipByLabel(await port.getSnapshot(), "Voice-over");
        const tx = await port.beginTransaction({ label: "Tantra: locked", origin: "tantra" });
        const result = await port.execute(tx.txId, volume(vo.id, 50));
        await port.rollback(tx.txId);
        assert(result.status === "failed", `expected status failed, got ${result.status}`);
        assert(result.error?.code === "TRACK_LOCKED", `expected TRACK_LOCKED, got ${result.error?.code}`);
      },
    },
    {
      id: "editor.closed-transaction",
      requirement:
        "execute() on a transaction that is not open rejects with a TRANSACTION_CONFLICT PortError.",
      async run() {
        const { port, demo } = await fresh(factory);
        const tx = await port.beginTransaction({ label: "Tantra: trim", origin: "tantra" });
        await port.commit(tx.txId);
        await expectPortError(
          port.execute(tx.txId, trimEnd(demo.id, 10)),
          ["TRANSACTION_CONFLICT"],
          "execute after commit",
        );
      },
    },
    {
      id: "editor.dependent-undo-conflicts",
      requirement:
        "undo() of a transaction that a later edit depends on rejects with TRANSACTION_CONFLICT and changes nothing.",
      async run() {
        const { port, demo } = await fresh(factory);
        const first = await commitOne(port, "Tantra: first trim", trimEnd(demo.id, 30));
        await commitOne(port, "Tantra: second trim", trimEnd(demo.id, 30));
        const before = structuralFingerprint(await port.getSnapshot());
        await expectPortError(port.undo(first), ["TRANSACTION_CONFLICT"], "undo of the earlier transaction");
        assert(
          structuralFingerprint(await port.getSnapshot()) === before,
          "a rejected undo must not change the project",
        );
      },
    },
    {
      id: "editor.events",
      requirement:
        "subscribe() delivers transaction.finished (with the txId) and project.changed on commit, and stops after unsubscribe.",
      async run() {
        const { port, demo, music } = await fresh(factory);
        const events: EditorEvent[] = [];
        const unsubscribe = port.subscribe((e) => events.push(e));
        const txId = await commitOne(port, "Tantra: trim", trimEnd(demo.id, 30));
        await new Promise((r) => setTimeout(r, 0));
        assert(
          events.some(
            (e) => e.type === "transaction.finished" && e.txId === txId && e.outcome === "committed",
          ),
          "no transaction.finished event for the commit",
        );
        assert(
          events.some((e) => e.type === "project.changed"),
          "no project.changed event for the commit",
        );
        unsubscribe();
        const count = events.length;
        await commitOne(port, "Tantra: volume", volume(music.id, 40));
        await new Promise((r) => setTimeout(r, 0));
        assert(events.length === count, "events arrived after unsubscribe");
      },
    },
  ];
}
