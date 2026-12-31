/**
 * The demo model with the sentences from the 17 Dec voice test, as transcribed
 * (numbers in words, "of" for "off", questions), through the real session.
 */
import { describe, expect, it } from "vitest";
import { TantraSession } from "@kalantra/tantra-core";
import { EditorSim } from "@kalantra/tantra-editor-sim";
import { buildSnapshot, type CompactProject } from "@kalantra/tantra-evals/compact-project";
import twoScenes from "@kalantra/tantra-evals/fixtures/two-scenes.json";
import { createToolRegistry } from "@kalantra/tantra-tools";
import { createDemoModel, normalizeRequest } from "./demo-model";

function session() {
  const sim = new EditorSim({ initial: buildSnapshot(twoScenes as CompactProject) });
  return new TantraSession({
    editor: sim,
    model: createDemoModel(),
    registry: createToolRegistry(),
    mode: "copilot",
  });
}

describe("demo model with spoken requests", () => {
  it("reads numbers in words", () => {
    expect(normalizeRequest("Trim two seconds of the end of the demo.")).toBe(
      "trim 2 seconds of the end of the demo",
    );
    expect(normalizeRequest("Set the music to twenty five percent.")).toBe("set the music to 25%");
    expect(normalizeRequest("Split at 4.5 seconds.")).toBe("split at 4.5 seconds");
  });

  it("plans the edits from the voice test", async () => {
    const cases: Array<[string, string]> = [
      [
        "Trim two seconds of the end of the demo.",
        "Here's the plan: Trim 2 s from the end of Demo (15 s -> 13 s). Say apply or cancel.",
      ],
      ["Split the intro at four seconds.", "Here's the plan: Split Intro at 4 s. Say apply or cancel."],
      [
        "Can you trim the last five seconds of demo clip?",
        "Here's the plan: Trim 5 s from the end of Demo (15 s -> 10 s). Say apply or cancel.",
      ],
    ];
    for (const [said, spoken] of cases) {
      const turn = await session().send(said);
      expect(turn.outcome, said).toBe("await_approval");
      expect(turn.spoken, said).toBe(spoken);
    }
  });

  it("treats 'explain this project' as a question, not a reference to a selected clip", async () => {
    const turn = await session().send("Can you explain this project?");
    expect(turn.outcome).toBe("answer");
    expect(turn.reply).toContain("AI model via gateway");
  });
});
