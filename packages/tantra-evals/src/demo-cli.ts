/**
 * pnpm demo [--replay | --live | --record] [--gateway URL] [--pace MS] [--max-calls N]
 *
 *   --replay   replays the recorded demo (default; free, deterministic, used in CI)
 *   --live     runs the demo against the gateway (real model calls, paced)
 *   --record   like --live, and saves the cassette for --replay when the demo passes
 *
 * The cassette is per prompt version: cassettes/<PROMPT_VERSION>/demo/workflows.json.
 * --cassettes <folder> uses another folder instead of "cassettes" (e.g. cassettes-openai).
 * A full run is about 20 model calls. Exit code 1 if any turn misses its expectation.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PROMPT_VERSION, type ModelPort } from "@kalantra/tantra-core";
import { HttpModelClient } from "@kalantra/tantra-model-client";
import { loadDemoScript, runDemo } from "./demo";
import { PacedModel, RecordingModel, ReplayModel, providerError, type CassetteEntry } from "./runner";

const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const mode = flag("record") ? "record" : flag("live") ? "live" : "replay";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cassetteSet = option("cassettes") ?? "cassettes";
if (!/^[A-Za-z0-9._-]+$/.test(cassetteSet) || cassetteSet.startsWith(".")) {
  console.error(
    `--cassettes takes a folder name inside packages/tantra-evals, e.g. cassettes-openai; got "${cassetteSet}".`,
  );
  process.exit(2);
}
const cassetteFile = join(root, cassetteSet, PROMPT_VERSION, "demo", "workflows.json");
const script = loadDemoScript();

let model: ModelPort;
let paced: PacedModel | undefined;
let recorder: RecordingModel | undefined;
if (mode === "replay") {
  if (!existsSync(cassetteFile)) {
    console.log(`No recorded demo for prompts ${PROMPT_VERSION}. Record it with: pnpm demo --record`);
    process.exit(0);
  }
  model = new ReplayModel(JSON.parse(readFileSync(cassetteFile, "utf8")) as CassetteEntry[]);
} else {
  const gateway = option("gateway") ?? process.env.TANTRA_GATEWAY_URL ?? "http://localhost:8787";
  const maxCalls = option("max-calls");
  paced = new PacedModel(new HttpModelClient({ baseUrl: gateway }), {
    minGapMs: Number(option("pace") ?? 5000),
    ...(maxCalls === undefined ? {} : { maxCalls: Number(maxCalls) }),
  });
  recorder = new RecordingModel(paced);
  model = recorder;
}

console.log(`${script.title} (${mode}, ${script.mode} mode, prompts ${PROMPT_VERSION})`);
const result = await runDemo(script, model, {
  now: () => performance.now(),
  ...(paced ? { between: () => paced!.settle() } : {}),
  log: (line) => console.log(line),
});

console.log("");
for (const t of result.turns) {
  const mark = t.problems.length === 0 ? "ok  " : "FAIL";
  const time = mode === "replay" ? "" : `, ${(t.durationMs / 1000).toFixed(1)} s`;
  console.log(`${mark} ${t.workflow}  ${t.outcome.padEnd(8)} ${t.modelCalls} calls${time}  ${t.say}`);
}
if (paced) console.log(`Model requests sent: ${paced.calls}`);

const lost = recorder && providerError(recorder.entries);
if (lost) {
  console.log(
    `\nStopped by a provider error (${lost.code}: ${lost.message}); nothing saved. Try again later.`,
  );
  process.exit(1);
}
if (mode === "record") {
  if (result.passed) {
    mkdirSync(dirname(cassetteFile), { recursive: true });
    writeFileSync(cassetteFile, JSON.stringify(recorder!.entries, null, 1) + "\n");
    console.log(`Saved ${cassetteFile}`);
  } else {
    console.log("\nThe demo did not pass, so no cassette was saved.");
  }
}
console.log(result.passed ? "\nDemo passed." : `\nDemo stopped at turn ${result.stoppedAt! + 1}.`);
process.exit(result.passed ? 0 : 1);
