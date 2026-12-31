/**
 * End-to-end smoke test of Tantra's panel in the real Kalantra web app. Types
 * requests into the panel, applies the plan, and checks the result in the engine:
 *   1. "Trim 2 seconds off the end of Intro"  -> Intro is 60 frames shorter;
 *   2. "Undo that."                           -> Intro is back;
 *   with --model gateway (a real AI model through the gateway) also:
 *   3. "Lower the background music to 30% and add a 1 second cross dissolve
 *      between Intro and Demo"                 -> music at 30%, a 30-frame dissolve;
 *   4. "Set the voice-over volume to 50%"     -> refused (its track is locked), unchanged;
 *   last, the engine refuses "Split the intro at 4 seconds" (an injected
 *   "track is locked" error) -> Tantra reports it, the project is unchanged.
 *
 *   node apps/tantra-kalantra/serve.mjs       # editor build + panel on :8766
 *   pnpm exec tsx packages/tantra-editor-kalantra/scripts/panel-smoke.ts [--model demo|gateway] [--url ...] [--out <dir>] [--headed]
 * The gateway must allow the page's origin (TANTRA_ALLOWED_ORIGINS=http://127.0.0.1:8766).
 */
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { referenceProject } from "@kalantra/tantra-conformance";
import { arg, loadProject, openKalantra, sleep, type Browser } from "./browser";
import { ask, clipNamed, sequence } from "./panel";

const live = arg("model", "demo") === "gateway";
const url = arg("url", "http://127.0.0.1:8766/") + (live ? "?tantraModel=gateway" : "");
/** A real model on the flex tier can take a while per call. */
const TURN_MS = live ? 240_000 : 60_000;
const out = arg("out", join(tmpdir(), "tantra-kalantra-panel-smoke"));

async function clip(browser: Browser, name: string) {
  return clipNamed(browser, name);
}

async function askText(browser: Browser, text: string): Promise<string> {
  return (await ask(browser, text, { turnMs: TURN_MS })).text;
}

const report: Record<string, unknown> = { url, steps: [] };
const steps = report.steps as Array<Record<string, unknown>>;
let failed = true;
let browser: Browser | undefined;
try {
  browser = await openKalantra({ url, out });
  await browser.until(`!!document.querySelector('[aria-label="Message Tantra"]')`, 60_000);
  await loadProject(browser, referenceProject());
  await sleep(1500);
  const start = await clip(browser, "Intro");
  if (!start) throw new Error("the reference project did not load");

  const trimmed = await askText(browser, "Trim 2 seconds off the end of Intro");
  const afterTrim = await clip(browser, "Intro");
  steps.push({
    request: "trim",
    panel: trimmed,
    durationFrames: afterTrim?.durationFrames,
    ok: afterTrim?.durationFrames === start.durationFrames - 60,
  });
  await browser.screenshot("1-trim.png");

  const undone = await askText(browser, "Undo that.");
  const afterUndo = await clip(browser, "Intro");
  steps.push({
    request: "undo",
    panel: undone,
    durationFrames: afterUndo?.durationFrames,
    ok: afterUndo?.durationFrames === start.durationFrames,
  });
  await browser.screenshot("2-undo.png");

  if (live) {
    const mixed = await askText(
      browser,
      "Lower the background music to 30% and add a 1 second cross dissolve between Intro and Demo",
    );
    const music = await clip(browser, "Background Music");
    const intro = await clip(browser, "Intro");
    const demo = await clip(browser, "Demo");
    const v1 = (await sequence(browser)).video[0];
    const dissolve = v1?.transitions.find((t) => t.from === intro?.clip && t.to === demo?.clip);
    steps.push({
      request: "two-step plan (volume + cross dissolve)",
      panel: mixed,
      gainDb: music?.gainDb,
      transition: dissolve,
      ok:
        music !== undefined &&
        Math.abs(music.gainDb - 20 * Math.log10(0.3)) < 0.01 &&
        dissolve?.effect === "cross_dissolve" &&
        dissolve.duration === 254_016_000_000,
    });
    await browser.screenshot("3-two-step.png");

    const voBefore = await clip(browser, "Voice-over");
    const refused = await askText(browser, "Set the voice-over volume to 50%");
    const voAfter = await clip(browser, "Voice-over");
    steps.push({
      request: "locked track refused",
      panel: refused,
      gainDb: voAfter?.gainDb,
      ok: voAfter?.gainDb === voBefore?.gainDb && /lock/i.test(refused),
    });
    await browser.screenshot("4-locked.png");
  }

  // Injected failure: the engine refuses the split while it runs (as it would on a track locked
  // after the plan was checked). Tantra must report it, and the project must be unchanged.
  await browser.js(`(() => {
    const api = window.kalantra, execute = api.execute.bind(api);
    api.execute = (command, params) =>
      command === "timeline.razor" ? Promise.reject(new Error("edit failed: track is locked")) : execute(command, params);
  })()`);
  const introBefore = await clip(browser, "Intro");
  const failedSplit = await askText(browser, "Split the intro at 4 seconds");
  const introAfter = await clip(browser, "Intro");
  steps.push({
    request: "injected engine failure",
    panel: failedSplit,
    durationFrames: introAfter?.durationFrames,
    ok: introAfter?.durationFrames === introBefore?.durationFrames && /lock/i.test(failedSplit),
  });
  await browser.screenshot("5-failure.png");

  for (const s of steps)
    console.log(
      `${s.ok ? "pass" : "FAIL"}  ${s.request}\n      ${String(s.panel).replaceAll("\n", "\n      ")}`,
    );
  failed = steps.some((s) => !s.ok) || browser.problems.length > 0;
} catch (error) {
  report.error = String(error);
  console.error(error);
  await browser?.screenshot("error.png").catch(() => undefined);
} finally {
  report.problems = browser?.problems ?? [];
  writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
  if (browser?.problems.length) console.log(`page problems:\n${browser.problems.join("\n")}`);
  console.log(`report: ${join(out, "report.json")}`);
  await browser?.close();
  process.exit(failed ? 1 : 0);
}
