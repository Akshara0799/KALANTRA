import { test } from "node:test";
import assert from "node:assert/strict";
import { toSpeech, sentences } from "../src/voice/spokenText.js";
import { parseLocalCommand } from "../src/voice/localCommands.js";

test("spoken text drops markdown, ids and symbols", () => {
  assert.equal(toSpeech("**Done:** Trim 2 s from the end of Opening shot (C1) (20 s -> 18 s)."),
    "Done: Trim 2 seconds from the end of Opening shot (20 seconds to 18 seconds).");
  assert.equal(toSpeech("1080p at 30 fps"), "ten eighty p at 30 frames per second");
  assert.deepEqual(sentences("One. Two? Three!"), ["One.", "Two?", "Three!"]);
});

test("local commands", () => {
  assert.deepEqual(parseLocalCommand("Apply.", { pendingPlan: true }), { type: "apply" });
  assert.equal(parseLocalCommand("Apply", { pendingPlan: false }), null);
  assert.deepEqual(parseLocalCommand("No", { pendingPlan: true }), { type: "cancel" });
  assert.deepEqual(parseLocalCommand("undo that"), { type: "undo" });
  assert.deepEqual(parseLocalCommand("Switch to autopilot mode"), { type: "mode", mode: "autopilot" });
  assert.deepEqual(parseLocalCommand("co-pilot"), { type: "mode", mode: "copilot" });
  assert.equal(parseLocalCommand("trim the opening shot"), null);
});
