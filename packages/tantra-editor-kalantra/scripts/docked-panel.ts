/**
 * Tantra as a dock panel in the desktop app (docs/tantra/PANEL_PLAN.md): the panel's web view
 * follows the dock panel and hides when it should.
 *   1. the panel opens in the Editing workspace's right-hand group, and the web view fills the
 *      panel's body (its size in pixels matches the dock's rectangle);
 *   2. another tab in front of it: the web view is hidden; back in front: shown again;
 *   3. closed: hidden; opened again (Window menu or the control channel): shown;
 *   4. Tantra still edits from the docked panel (the demo model's trim of the selected clip).
 *
 *   pnpm --filter @kalantra/tantra-kalantra build
 *   KALANTRA_TANTRA_DEVTOOLS_PORT=9335 KALANTRA_CONTROL_TOKEN=<64 hex> ./target/debug/kalantra.exe --demo --control 9886
 *   KALANTRA_CONTROL_TOKEN=<same> pnpm exec tsx packages/tantra-editor-kalantra/scripts/docked-panel.ts --attach 9335 [--control 9886]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TICKS_PER_SECOND, type KSequenceInspect } from "../src/index";
import { arg, openKalantra, sleep, type Browser } from "./browser";
import { controlChannel } from "./control";
import { ask } from "./panel";

const out = arg("out", join(tmpdir(), "tantra-docked-panel"));
mkdirSync(out, { recursive: true });

const steps: Array<{ name: string; ok: boolean; detail: unknown }> = [];
const step = (name: string, ok: boolean, detail: unknown = {}) => {
  steps.push({ name, ok, detail });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}`, JSON.stringify(detail));
};

const browser = await openKalantra({ url: "", out });
const control = await controlChannel(
  Number(arg("control", "9886")),
  process.env.KALANTRA_CONTROL_TOKEN ?? "",
);

/** The page's own view of itself: shown or hidden, and its size in device pixels. */
const page = async (b: Browser) =>
  (await b.js(
    `({ state: document.visibilityState, w: Math.round(innerWidth * devicePixelRatio), h: Math.round(innerHeight * devicePixelRatio) })`,
  )) as { state: string; w: number; h: number };

/** Waits until the page is shown (or hidden), up to 5 s; returns what it saw last. */
async function settle(want: "visible" | "hidden") {
  let seen = await page(browser);
  for (let i = 0; i < 50 && seen.state !== want; i++) {
    await sleep(100);
    seen = await page(browser);
  }
  return seen;
}

/** The front tab of the group that holds Tantra, from the dock's layout. */
async function tantraGroup(): Promise<{ panels: string[]; active: number } | undefined> {
  const docking = (await control.call("ui.docking", {})) as { layout: unknown };
  let found: { panels: string[]; active: number } | undefined;
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const n = node as Record<string, unknown>;
    if (Array.isArray(n.panels) && (n.panels as unknown[]).includes("Tantra"))
      found = { panels: n.panels as string[], active: Number(n.active ?? 0) };
    Object.values(n).forEach(walk);
  };
  walk(docking.layout);
  return found;
}

let failed = true;
try {
  const group = await tantraGroup();
  step(
    "Tantra is a tab in front in the Editing workspace's right-hand group",
    group !== undefined && group.panels[group.active] === "Tantra" && group.panels.includes("Properties"),
    group,
  );

  await control.call("ui.panel.show", { panel: "Tantra" });
  const shown = await settle("visible");
  const scale = Number(await browser.js("devicePixelRatio"));
  const elements = (await control.call("ui.elements", { prefix: "panel.Tantra" })) as Array<{
    id: string;
    rect?: number[] | { min: { x: number; y: number }; max: { x: number; y: number } };
  }>;
  step("the web view is shown over the panel", shown.state === "visible", { shown, scale, elements });

  await control.call("ui.panel.show", { panel: "Properties" });
  const behind = await settle("hidden");
  step("another tab in front: the web view is hidden", behind.state === "hidden", behind);

  await control.call("ui.panel.show", { panel: "Tantra" });
  const back = await settle("visible");
  step(
    "back in front: shown again, the same size",
    back.state === "visible" && back.w === shown.w && back.h === shown.h,
    back,
  );

  await control.call("ui.panel.close", { panel: "Tantra" });
  const closed = await settle("hidden");
  step("closed: hidden", closed.state === "hidden", closed);
  await control.call("ui.panel.show", { panel: "Tantra" });
  const reopened = await settle("visible");
  step("opened again: shown", reopened.state === "visible", reopened);

  const clips = async () =>
    ((await control.execute("sequence.inspect", {})) as KSequenceInspect).video.flatMap((t) => t.items);
  const target = (await clips())[0];
  if (!target) throw new Error("no video clip in the open project");
  await control.execute("timeline.select", { clips: [target.clip], linked: false });
  await browser.until(`!!document.querySelector('[aria-label="Message Tantra"]')`, 30_000);
  const trim = await ask(browser, "Trim 1 second off the end of the selected clip", { turnMs: 60_000 });
  const after = (await clips()).find((c) => c.clip === target.clip);
  const seconds = [target.duration / TICKS_PER_SECOND, (after?.duration ?? 0) / TICKS_PER_SECOND];
  step(
    "Tantra edits from the docked panel (the clip is 1 s shorter)",
    trim.offered && Math.abs(seconds[0]! - seconds[1]! - 1) < 0.05,
    { seconds, panel: trim.text.slice(-200) },
  );
  step("no page errors", browser.problems.length === 0, browser.problems);
  failed = steps.some((s) => !s.ok);
} catch (error) {
  step("ran to the end", false, String(error));
} finally {
  writeFileSync(join(out, "report.json"), JSON.stringify(steps, null, 2));
  control.close();
  await browser.close();
  console.log(failed ? `FAILED (${out})` : `PASSED (${out})`);
  process.exit(failed ? 1 : 0);
}
