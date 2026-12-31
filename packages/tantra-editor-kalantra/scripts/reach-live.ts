/**
 * Tantra's reach in the desktop app (docs/PRODUCTION_V1.md T-02, T-03, T-10), with a real model:
 *   1. "Go to the Color page", then back to Edit          -> the page changes, the project does not;
 *   2. "Move the playhead to the start of the sequence"   -> playhead at 0 (a general ui.run command);
 *   3. "Add a marker named Check here at the playhead"    -> one more marker (editor.run_edit);
 *   4. "Trim 1 second off the end of the selected clip"   -> 1 s shorter (the typed tool still wins);
 *   5. "What markers are on the sequence?"                -> an answer naming the marker, no change;
 *   6. Assistant mode: "Show me the Audio page"           -> allowed (navigation changes nothing).
 *
 *   pnpm --filter @kalantra/tantra-kalantra build
 *   KALANTRA_TANTRA_MODEL=gateway KALANTRA_TANTRA_DEVTOOLS_PORT=9335 KALANTRA_CONTROL_TOKEN=<64 hex> ./target/debug/kalantra.exe --demo --control 9886
 *   KALANTRA_CONTROL_TOKEN=<same> pnpm exec tsx packages/tantra-editor-kalantra/scripts/reach-live.ts --attach 9335 [--control 9886]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TICKS_PER_SECOND, type KSequenceInspect } from "../src/index";
import { arg, openKalantra, sleep } from "./browser";
import { controlChannel } from "./control";
import { ask, setMode } from "./panel";

const out = arg("out", join(tmpdir(), "tantra-reach-live"));
mkdirSync(out, { recursive: true });
const TURN_MS = 240_000;

const steps: Array<{ name: string; ok: boolean; detail: unknown }> = [];
const step = (name: string, ok: boolean, detail: unknown = {}) => {
  steps.push({ name, ok, detail });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}`, JSON.stringify(detail).slice(0, 600));
};

const browser = await openKalantra({ url: "", out });
const control = await controlChannel(
  Number(arg("control", "9886")),
  process.env.KALANTRA_CONTROL_TOKEN ?? "",
);

const seq = async () =>
  (await control.execute("sequence.inspect", {})) as KSequenceInspect & Record<string, unknown>;
/** The project's clips, to show a step left them alone. */
const clipsKey = async () =>
  JSON.stringify((await seq()).video.concat((await seq()).audio).map((t) => t.items));
const page = async () => {
  const ui = (await control.call("ui.inspect", {})) as { ui?: { kalantra?: { page?: unknown } } };
  return String(ui.ui?.kalantra?.page ?? "unknown");
};
const markers = async () =>
  (await control.execute("markers.find", { target: "program" }).catch(() => [])) as
    unknown[] | { markers?: unknown[] };
const markerCount = async () => {
  const m = await markers();
  return Array.isArray(m) ? m.length : (m.markers?.length ?? -1);
};

let failed = true;
try {
  await control.call("ui.panel.show", { panel: "Tantra" });
  await browser.until(`!!document.querySelector('[aria-label="Message Tantra"]')`, 60_000);
  await setMode(browser, "Copilot");
  const before = await clipsKey();

  const toColor = await ask(browser, "Go to the Color page", { turnMs: TURN_MS });
  await sleep(1000);
  const colorPage = await page();
  step("navigates to Color", /color/i.test(colorPage), { page: colorPage, panel: toColor.text.slice(-300) });
  const toEdit = await ask(browser, "Now go back to the Edit page", { turnMs: TURN_MS });
  await sleep(1000);
  const editPage = await page();
  step("and back to Edit, project unchanged", /edit/i.test(editPage) && (await clipsKey()) === before, {
    page: editPage,
    panel: toEdit.text.slice(-300),
  });
  await control.call("ui.panel.show", { panel: "Tantra" });

  await control.execute("playhead.set", { seconds: 3 });
  const home = await ask(browser, "Move the playhead to the start of the sequence", { turnMs: TURN_MS });
  const s = await seq();
  const playhead = Number(s.playhead ?? s.time ?? NaN);
  step("moves the playhead to the start", playhead === 0, { playhead, panel: home.text.slice(-300) });

  const markersBefore = await markerCount();
  const marked = await ask(browser, "Add a marker named Check here at the playhead", { turnMs: TURN_MS });
  const markersAfter = await markerCount();
  step("adds a marker through the general edit tool", markersAfter === markersBefore + 1, {
    markersBefore,
    markersAfter,
    panel: marked.text.slice(-300),
  });

  const target = (await seq()).video.flatMap((t) => t.items)[0];
  if (!target) throw new Error("no video clip in the open project");
  await control.execute("timeline.select", { clips: [target.clip], linked: false });
  const trim = await ask(browser, "Trim 1 second off the end of the selected clip", { turnMs: TURN_MS });
  const after = (await seq()).video.flatMap((t) => t.items).find((c) => c.clip === target.clip);
  const lost = (target.duration - (after?.duration ?? 0)) / TICKS_PER_SECOND;
  step("still trims with the typed tool (1 s shorter)", Math.abs(lost - 1) < 0.05, {
    lost,
    panel: trim.text.slice(-300),
  });

  const unchanged = await clipsKey();
  const listed = await ask(browser, "What markers are on the sequence?", { turnMs: TURN_MS });
  step(
    "answers a question by reading the editor",
    /check here/i.test(listed.text) && (await clipsKey()) === unchanged,
    {
      panel: listed.text.slice(-400),
    },
  );

  await setMode(browser, "Assistant");
  const audio = await ask(browser, "Show me the Audio page", { turnMs: TURN_MS });
  await sleep(1000);
  const audioPage = await page();
  step("Assistant mode may still navigate", /audio/i.test(audioPage), {
    page: audioPage,
    panel: audio.text.slice(-300),
  });
  await control.call("ui.panel.show", { panel: "Tantra" });
  await setMode(browser, "Copilot");

  step("no page errors", browser.problems.length === 0, browser.problems);
  failed = steps.some((x) => !x.ok);
} catch (error) {
  step("ran to the end", false, String(error));
} finally {
  writeFileSync(join(out, "report.json"), JSON.stringify(steps, null, 2));
  control.close();
  await browser.close();
  console.log(failed ? `FAILED (${out})` : `PASSED (${out})`);
  process.exit(failed ? 1 : 0);
}
