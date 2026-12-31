/**
 * Prompt-cache stability (Phase 5): the gateway caches each request's system
 * prompt (instructions and tool list) and sends the project context after it.
 * A single byte that varies per project, per request or per run (a timestamp,
 * an ID, an unsorted list) silently turns every call into a cache miss, which
 * costs latency and money. These tests pin the cached prefix.
 */
import { describe, expect, it } from "vitest";
import { toManifest, type ModelRequest, type ToolRegistry } from "@kalantra/tantra-contracts";
import { IntentSchema, TantraSession, planSystem, toolsForIntents } from "@kalantra/tantra-core";
import { EditorSim } from "@kalantra/tantra-editor-sim";
import { ScriptedModel } from "@kalantra/tantra-model-client";
import { createToolRegistry } from "@kalantra/tantra-tools";
import { buildSnapshot } from "./compact-project";
import { FIXED_CLOCK } from "./harness";
import { loadFixture } from "./load";

const registry = createToolRegistry();

const toManifestFor = (r: ToolRegistry) => (name: string) => toManifest(r.get(name)!);

describe("the cached prefix", () => {
  it("is the same text for the same intents, whatever order the intents come in", () => {
    const intents = IntentSchema.options;
    for (const intent of intents) {
      const a = planSystem(toolsForIntents(registry, [intent, "timeline_edit"], toManifestFor(registry)));
      const b = planSystem(toolsForIntents(registry, ["timeline_edit", intent], toManifestFor(registry)));
      expect(a, intent).toBe(b);
    }
  });

  it("holds no timestamps or generated ids", () => {
    const system = planSystem(toolsForIntents(registry, IntentSchema.options, toManifestFor(registry)));
    expect(system).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:/);
    expect(system).not.toMatch(/\b(tx|plan|msg|job)_[a-z0-9]{6,}/i);
  });

  it("does not change with the project, the request or the time of day", async () => {
    const run = async (fixture: string, request: string, startMs: number) => {
      const model = ScriptedModel.fromQueues({
        understand: [{ object: { kind: "edit", intents: ["timeline_edit"], references: [], summary: "s" } }],
        plan: [
          {
            object: {
              kind: "answer",
              goal: "g",
              steps: [],
              question: "",
              reason: "none",
              candidates: [],
              answer: "ok",
            },
          },
        ],
      });
      const clock = { now: () => startMs, isoNow: () => new Date(startMs).toISOString() };
      const sim = new EditorSim({ initial: buildSnapshot(loadFixture(fixture)), clock: FIXED_CLOCK });
      await new TantraSession({ editor: sim, model, registry, mode: "copilot", clock }).send(request);
      return model.requests;
    };
    const a = await run("two-scenes", "Trim the intro by a second.", Date.UTC(2026, 0, 1));
    const b = await run("interview", "Shorten the second clip.", Date.UTC(2026, 11, 31, 23, 59));
    const prefix = (requests: ModelRequest[]) =>
      requests.map((r) => `${r.route}|${r.promptVersion}|${r.system}`);
    expect(prefix(a)).toEqual(prefix(b));
    // ...while the per-turn context really did differ (it goes after the cached prefix).
    expect(a[0]!.context).not.toBe(b[0]!.context);
  });
});
