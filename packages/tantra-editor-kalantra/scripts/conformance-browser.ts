/**
 * Runs Tantra's EditorPort conformance checks against the real Kalantra web
 * build in headless Chrome. The adapter runs here in Node; each engine call is
 * sent into the page as `window.kalantra.execute(...)`.
 *
 *   cargo xtask web --dev && node apps/tantra-kalantra/serve.mjs     # or cargo xtask web --serve 8765
 *   pnpm exec tsx packages/tantra-editor-kalantra/scripts/conformance-browser.ts \
 *     --url http://127.0.0.1:8766/ [--chrome <path>] [--headed] [--out <dir>]
 *
 * Each check builds the reference project in a new Kalantra project
 * (browser.ts, loadProject). Writes report.json and a screenshot to --out;
 * exits non-zero when a check fails or the page reports a panic.
 */
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProjectSnapshot } from "@kalantra/tantra-contracts";
import { editorPortChecks, runChecks } from "@kalantra/tantra-conformance";
import { KalantraEditor } from "../src/index";
import { arg, loadProject, openKalantra, pageCommands, type Browser } from "./browser";

const url = arg("url", "http://127.0.0.1:8766/");
const out = arg("out", join(tmpdir(), "tantra-kalantra-conformance"));

const report: Record<string, unknown> = { url, startedAt: new Date().toISOString() };
let failed = true;
let browser: Browser | undefined;
try {
  browser = await openKalantra({ url, out });
  const page = browser;
  report.load = await page.js("window.kalantraLoad");
  const factory = async (project: ProjectSnapshot) => {
    await loadProject(page, project);
    return new KalantraEditor({ transport: pageCommands(page), pollMs: 0 });
  };
  const results = await runChecks(editorPortChecks(factory));
  report.results = results;
  for (const r of results)
    console.log(`${r.passed ? "pass" : "FAIL"}  ${r.id}${r.message ? `: ${r.message}` : ""}`);
  await page.screenshot("after-checks.png");
  failed = results.some((r) => !r.passed) || page.problems.length > 0;
  console.log(`${results.filter((r) => r.passed).length}/${results.length} checks pass on the real engine`);
} catch (error) {
  report.error = String(error);
  console.error(error);
} finally {
  report.problems = browser?.problems ?? [];
  writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
  if (browser?.problems.length) console.log(`page problems:\n${browser.problems.join("\n")}`);
  console.log(`report: ${join(out, "report.json")}`);
  await browser?.close();
  process.exit(failed ? 1 : 0);
}
