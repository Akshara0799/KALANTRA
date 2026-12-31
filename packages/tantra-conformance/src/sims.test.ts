/**
 * The simulators are the reference implementations of the ports: they must pass
 * every check that the real adapters will be held to.
 */
import { describe, expect, it } from "vitest";
import { EditorSim } from "@kalantra/tantra-editor-sim";
import { MediaSim } from "@kalantra/tantra-media-sim";
import { editorPortChecks, mediaToolsPortChecks, referenceProject, runChecks } from "./index";

const editorFactory = async (project: ReturnType<typeof referenceProject>) =>
  new EditorSim({ initial: project });

const mediaFactory = async () => {
  const project = referenceProject();
  const sim = new EditorSim({ initial: project });
  const port = new MediaSim({
    registerAsset: (a) => sim.registerAsset(a),
    getSnapshot: () => sim.getSnapshot(),
    latencyMs: 5,
  });
  return {
    port,
    projectId: project.project.id,
    assetIds: async () => (await sim.getSnapshot()).assets.map((a) => a.id),
  };
};

describe("EditorSim conforms to EditorPort", () => {
  for (const check of editorPortChecks(editorFactory)) {
    it(`${check.id}: ${check.requirement}`, () => check.run());
  }
});

describe("MediaSim conforms to MediaToolsPort", () => {
  for (const check of mediaToolsPortChecks(mediaFactory, { timeoutMs: 5_000 })) {
    it(`${check.id}: ${check.requirement}`, () => check.run());
  }
});

describe("the checks catch broken adapters", () => {
  it("an editor whose rollback keeps the changes fails rollback-restores", async () => {
    const leaky = async (project: ReturnType<typeof referenceProject>) => {
      const sim = new EditorSim({ initial: project });
      // Rollback that commits instead: the exact bug the check exists for.
      sim.rollback = (txId) => sim.commit(txId).then((o) => ({ ...o, outcome: "rolled_back" as const }));
      return sim;
    };
    const results = await runChecks(editorPortChecks(leaky));
    const rollback = results.find((r) => r.id === "editor.rollback-restores")!;
    expect(rollback.passed).toBe(false);
    expect(rollback.message).toContain("project differs from before the transaction");
  });

  it("a job service that ignores idempotency keys fails idempotent-submit", async () => {
    const forgetful = async () => {
      const fixture = await mediaFactory();
      const inner = fixture.port;
      return {
        ...fixture,
        port: Object.assign(Object.create(inner) as MediaSim, {
          submit: (r: Parameters<MediaSim["submit"]>[0]) =>
            inner.submit({ ...r, idempotencyKey: `${r.idempotencyKey}:${Math.random()}` }),
        }),
      };
    };
    const results = await runChecks(mediaToolsPortChecks(forgetful, { timeoutMs: 5_000 }));
    expect(results.find((r) => r.id === "media.idempotent-submit")!.passed).toBe(false);
  });
});
