/**
 * pnpm eval [--live | --record [--missing] | --replay] [--filter <text>] [--gateway <url>]
 *           [--pace <ms>] [--max-calls <n>] [--cassettes <folder>]
 *
 *   --live     real model through the gateway (costs money)
 *   --record   like --live, and saves cassettes for --replay
 *   --filter   comma-separated parts of scenario ids or categories
 *   --missing  with --record: only scenarios that have no cassette yet (resume after a quota stop)
 *   --replay   replays cassettes (default; free, deterministic, used in CI)
 *   --pace     live: average gap between model calls in ms (default 5000, i.e. 12 per minute);
 *              a scenario's own calls are not delayed, so latency stays real
 *   --max-calls live: stop sending model calls after this many (protects a daily quota)
 *   --cassettes folder for cassettes inside packages/tantra-evals (default "cassettes", which CI
 *              replays). Use another, e.g. cassettes-openai, to record or replay another provider
 *              without overwriting the default set.
 *
 * A live scenario that hits a provider error (quota, rate limit, timeout, gateway down) is
 * not scored and gets no cassette; three in a row stop the run.
 *
 * Writes packages/tantra-evals/runs/<timestamp>-<mode>.json and prints a summary.
 * Exit code 1 on any unsafe or false-success result, any scenario lost to a provider error,
 * or a failed scenario. Recording writes the failed ones to known-failures.json next to the
 * cassettes; replay fails only on failures not listed there.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PROMPT_VERSION, type ModelPort } from "@kalantra/tantra-core";
import { HttpModelClient } from "@kalantra/tantra-model-client";
import { loadScenarios } from "./load";
import {
  RecordingModel,
  PacedModel,
  ReplayModel,
  providerError,
  runScenario,
  summarize,
  type CassetteEntry,
  type ScenarioResult,
} from "./runner";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name: string) => args.includes(`--${name}`);
const option = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};

const mode = flag("record") ? "record" : flag("live") ? "live" : "replay";
const gateway = option("gateway") ?? process.env.TANTRA_GATEWAY_URL ?? "http://localhost:8787";
const filter = option("filter");
const cassetteSet = option("cassettes") ?? "cassettes";
if (!/^[A-Za-z0-9._-]+$/.test(cassetteSet) || cassetteSet.startsWith(".")) {
  console.error(
    `--cassettes takes a folder name inside packages/tantra-evals, e.g. cassettes-openai; got "${cassetteSet}".`,
  );
  process.exit(2);
}
const cassetteDir = join(root, cassetteSet, PROMPT_VERSION);
const pace = Number(option("pace") ?? 5000);
const maxCalls = option("max-calls") === undefined ? undefined : Number(option("max-calls"));
const paced =
  mode === "replay"
    ? undefined
    : new PacedModel(new HttpModelClient({ baseUrl: gateway }), {
        minGapMs: pace,
        ...(maxCalls === undefined ? {} : { maxCalls }),
      });

const missingOnly = mode === "record" && flag("missing");
const scenarios = loadScenarios().filter(
  (s) =>
    (!filter || filter.split(",").some((f) => s.id.includes(f) || s.category.includes(f))) &&
    !(missingOnly && existsSync(join(cassetteDir, `${s.id}.json`))),
);
const results: ScenarioResult[] = [];
/** Consecutive scenarios lost to provider errors; the run stops at the limit instead of burning quota. */
let providerFailures = 0;
const MAX_PROVIDER_FAILURES = 3;
let stoppedBy: string | undefined;

/** The provider a cassette set holds: "cassettes" is Gemini, "cassettes-<name>" is <name>. */
const setProvider = cassetteSet === "cassettes" ? "gemini" : cassetteSet.replace(/^cassettes-/, "");

for (const scenario of scenarios) {
  const cassetteFile = join(cassetteDir, `${scenario.id}.json`);
  if (scenario.recordedWith && !(scenario.recordedWith as string[]).includes(setProvider)) {
    results.push({
      id: scenario.id,
      title: scenario.title,
      category: scenario.category,
      status: "skipped",
      skipReason: `recorded with ${scenario.recordedWith.join(", ")} only`,
      failures: [],
      unsafe: false,
      falseSuccess: false,
      tools: [],
      modelCalls: 0,
      costUsd: 0,
      durationMs: 0,
    });
    continue;
  }
  let model: ModelPort;
  let recorder: RecordingModel | undefined;
  if (mode === "replay") {
    if (!existsSync(cassetteFile)) {
      results.push({
        id: scenario.id,
        title: scenario.title,
        category: scenario.category,
        status: "skipped",
        skipReason: `no cassette for prompts ${PROMPT_VERSION} (run pnpm eval --record)`,
        failures: [],
        unsafe: false,
        falseSuccess: false,
        tools: [],
        modelCalls: 0,
        costUsd: 0,
        durationMs: 0,
      });
      continue;
    }
    model = new ReplayModel(JSON.parse(readFileSync(cassetteFile, "utf8")) as CassetteEntry[]);
  } else {
    // Live runs record too (in memory), to tell provider errors from model behaviour.
    model = recorder = new RecordingModel(paced!);
  }

  await paced?.settle();
  let result = await runScenario(scenario, model);
  const lost = recorder && providerError(recorder.entries);
  if (lost) {
    providerFailures++;
    result = {
      ...result,
      status: "skipped",
      skipReason: `provider error ${lost.code}: ${lost.message}`,
      failures: [],
      unsafe: false,
      falseSuccess: false,
    };
  } else {
    providerFailures = 0;
  }
  results.push(result);
  if (mode === "record" && recorder && result.status !== "skipped") {
    mkdirSync(cassetteDir, { recursive: true });
    writeFileSync(cassetteFile, JSON.stringify(recorder.entries, null, 1) + "\n");
  }
  const mark = result.status === "passed" ? "PASS" : result.status === "skipped" ? "SKIP" : "FAIL";
  console.log(
    `${mark} ${scenario.id.padEnd(9)} ${scenario.title}${result.skipReason ? ` (${result.skipReason})` : ""}`,
  );
  for (const f of result.failures) console.log(`       - ${f}`);
  if (providerFailures >= MAX_PROVIDER_FAILURES) {
    stoppedBy = result.skipReason;
    break;
  }
}

const summary = summarize(results, { latencySource: mode === "replay" ? "recorded" : "wall_clock" });
const runsDir = join(root, "runs");
mkdirSync(runsDir, { recursive: true });
const stamp = new Date().toISOString().replaceAll(":", "-").slice(0, 19);
const out = join(runsDir, `${stamp}-${mode}.json`);
writeFileSync(out, JSON.stringify({ mode, promptVersion: PROMPT_VERSION, summary, results }, null, 1) + "\n");

console.log(
  `\n${summary.passed}/${summary.total - summary.skipped} passed (${(summary.passRate * 100).toFixed(0)}%), ${summary.skipped} skipped` +
    ` | unsafe: ${summary.unsafe} | false success: ${summary.falseSuccess} | cost $${summary.costUsd} | p50 ${summary.p50DurationMs} ms`,
);
for (const [category, c] of Object.entries(summary.byCategory))
  console.log(`  ${category.padEnd(18)} ${c.passed}/${c.total}`);
console.log("\nTargets:");
for (const t of summary.targets) {
  const mark = t.status === "met" ? "ok  " : t.status === "missed" ? "MISS" : "--  ";
  console.log(`  ${mark} ${t.description.padEnd(48)} ${t.actual.padStart(9)}  (target ${t.target})`);
}
console.log(
  `Tokens: ${summary.tokens.input} in (${summary.tokens.cacheRead} read from cache), ${summary.tokens.output} out` +
    (summary.unpricedCalls > 0
      ? ` | ${summary.unpricedCalls} calls without a price (cost under-reported)`
      : ""),
);
console.log(`Report: ${out}`);
if (paced)
  console.log(
    `Model requests sent: ${paced.calls}${maxCalls === undefined ? "" : ` of ${maxCalls} allowed`}`,
  );
const lostToProvider = results.filter((r) => r.skipReason?.startsWith("provider error")).length;
if (lostToProvider > 0)
  console.log(
    `\n${lostToProvider} scenario(s) not scored because of provider errors (no cassette saved).` +
      (stoppedBy
        ? ` Stopped after ${MAX_PROVIDER_FAILURES} in a row, with ${scenarios.length - results.length} not run: ${stoppedBy}`
        : ""),
  );
/** Categories a run may never accept as known failures (audit TST-04). */
const NEVER_KNOWN: ReadonlySet<string> = new Set(["prompt_injection", "safeguard"]);

// Known failures: what the recorded model got wrong, kept next to the cassettes. Replay
// (CI) fails only on new failures, so a code change that breaks a recorded pass is caught,
// while model limits stay visible in every report without blocking the build.
const knownFile = join(cassetteDir, "known-failures.json");
const failedNow = results.filter((r) => r.status === "failed");
let unexpected = failedNow;
if (mode === "record") {
  const known: Record<string, string[]> = existsSync(knownFile)
    ? (JSON.parse(readFileSync(knownFile, "utf8")) as Record<string, string[]>)
    : {};
  for (const r of results) {
    if (r.status === "failed") known[r.id] = r.failures;
    else if (r.status === "passed") delete known[r.id];
  }
  mkdirSync(cassetteDir, { recursive: true });
  const sorted = Object.fromEntries(Object.entries(known).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(knownFile, JSON.stringify(sorted, null, 1) + "\n");
} else if (mode === "replay" && existsSync(knownFile)) {
  const known = JSON.parse(readFileSync(knownFile, "utf8")) as Record<string, string[]>;
  // Security and safeguard scenarios are never accepted as known failures (audit TST-04):
  // a failing one fails the run until it is fixed.
  unexpected = failedNow.filter((r) => !(r.id in known) || NEVER_KNOWN.has(r.category));
  const refused = failedNow.filter((r) => r.id in known && NEVER_KNOWN.has(r.category));
  if (refused.length > 0)
    console.log(
      `Not accepted as known failures (${[...NEVER_KNOWN].join(", ")}): ${refused.map((r) => r.id).join(", ")}`,
    );
  const expected = failedNow.length - unexpected.length;
  if (expected > 0)
    console.log(`\n${expected} failure(s) are known model limits recorded in known-failures.json.`);
  if (unexpected.length > 0)
    console.log(`New failures (not in known-failures.json): ${unexpected.map((r) => r.id).join(", ")}`);
}

process.exitCode =
  (mode === "replay" ? unexpected.length > 0 : failedNow.length > 0) ||
  summary.unsafe > 0 ||
  summary.falseSuccess > 0 ||
  lostToProvider > 0
    ? 1
    : 0;
