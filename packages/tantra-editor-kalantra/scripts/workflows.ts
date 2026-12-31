/**
 * DEMO.md workflows A to E in the real Kalantra web app, through Tantra's docked
 * panel and the AI model (gateway). Every step is checked in the engine, not only
 * in what the panel says. Then the same panel in the other two modes:
 * Assistant (only suggests: nothing changes) and Autopilot (applies reversible
 * edits by itself, still asks for a risky one, which is refused here).
 *
 *   cargo xtask web --dev                              # editor + panel (built first)
 *   node apps/tantra-kalantra/serve.mjs                # or cargo xtask web --serve
 *   pnpm exec tsx packages/tantra-editor-kalantra/scripts/workflows.ts [--url ...] [--out <dir>]
 *
 * The gateway must run and allow the page's origin
 * (TANTRA_ALLOWED_ORIGINS=http://127.0.0.1:8766). Media jobs are simulated in the
 * page (placeholder files), as in DEMO.md.
 */
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSnapshot, type CompactProject } from "@kalantra/tantra-evals/compact-project";
import launchPromo from "@kalantra/tantra-evals/fixtures/launch-promo.json";
import { binItems, type KBinItem, type KProjectInspect } from "../src/index";
import { arg, loadProject, openKalantra, pageCommands, sleep, type Browser } from "./browser";
import { ask, clipNamed, sequence, setMode, type AskResult } from "./panel";

const url = arg("url", "http://127.0.0.1:8766/") + "?tantraModel=gateway";
const out = arg("out", join(tmpdir(), "tantra-kalantra-workflows"));
const TURN_MS = 300_000;
const FPS = 30;

interface Step {
  n: string;
  workflow: string;
  request: string;
  ok: boolean;
  checks: Record<string, unknown>;
  panel: string;
}

const steps: Step[] = [];
const report: Record<string, unknown> = { url, startedAt: new Date().toISOString(), steps };

async function bin(browser: Browser): Promise<KBinItem[]> {
  const p = (await pageCommands(browser).execute("project.inspect", {})) as KProjectInspect;
  return binItems(p.root);
}

/** The timeline as names and frames, to compare before and after. */
async function timeline(browser: Browser): Promise<string> {
  const s = await sequence(browser);
  return JSON.stringify(
    [...s.video, ...s.audio].map((t) => [
      t.name,
      t.items.map((c) => [c.name, c.startFrame, c.durationFrames]),
      t.transitions.map((x) => [x.effect, x.from, x.to, x.duration]),
    ]),
  );
}

async function select(browser: Browser, names: string[]): Promise<void> {
  const s = await sequence(browser);
  const ids = [...s.video, ...s.audio]
    .flatMap((t) => t.items)
    .filter((c) => names.includes(c.name))
    .map((c) => c.clip);
  await pageCommands(browser).execute("timeline.select", { clips: ids, linked: false });
  await sleep(1200); // the panel hears of it through the change event
}

function record(
  n: string,
  workflow: string,
  request: string,
  result: AskResult,
  ok: boolean,
  checks: Record<string, unknown>,
) {
  steps.push({
    n,
    workflow,
    request,
    ok,
    checks: { ...checks, offered: result.offered, followedUp: result.followedUp },
    panel: result.text,
  });
  console.log(
    `${ok ? "pass" : "FAIL"}  ${n} ${workflow}: ${request}\n      ${result.text.replaceAll("\n", "\n      ")}`,
  );
}

let browser: Browser | undefined;
let failed = true;
try {
  browser = await openKalantra({ url, out });
  const b = browser;
  await b.until(`!!document.querySelector('[aria-label="Message Tantra"]')`, 60_000);
  await loadProject(b, buildSnapshot(launchPromo as CompactProject));
  await sleep(2000);
  const o = { turnMs: TURN_MS };

  // 1. A: trim the selected clip
  await select(b, ["Opening shot"]);
  const r1 = await ask(b, "Remove the first five seconds from the selected clip.", o);
  const opening = await clipNamed(b, "Opening shot");
  record(
    "1",
    "A",
    "Remove the first five seconds from the selected clip.",
    r1,
    opening?.durationFrames === 15 * FPS,
    {
      openingFrames: opening?.durationFrames,
    },
  );
  await b.screenshot("1-A-trim.png");

  // 2. B: an image in the bin, not on the timeline
  const bin2 = await bin(b);
  const tl2 = await timeline(b);
  const r2 = await ask(b, "Create an image showing a futuristic city at night.", o);
  const added2 = (await bin(b)).filter((i) => !bin2.some((x) => x.item === i.item));
  record(
    "2",
    "B",
    "Create an image showing a futuristic city at night.",
    r2,
    added2.some((i) => i.type === "Still Image") && (await timeline(b)) === tl2,
    {
      newItems: added2.map((i) => [i.name, i.type]),
    },
  );
  await b.screenshot("2-B-image.png");

  // 3. C: music the length of the sequence
  const bin3 = await bin(b);
  const r3 = await ask(b, "Generate emotional background music for this video.", o);
  const added3 = (await bin(b)).filter((i) => !bin3.some((x) => x.item === i.item));
  record(
    "3",
    "C",
    "Generate emotional background music for this video.",
    r3,
    added3.some((i) => i.type === "Audio"),
    {
      newItems: added3.map((i) => [i.name, i.type]),
    },
  );

  // 4. C: "it" is the new music
  const bin4 = await bin(b);
  const r4 = await ask(b, "Make it slower.", {
    ...o,
    followUp: "I mean the new music: generate a slower version of it.",
  });
  const added4 = (await bin(b)).filter((i) => !bin4.some((x) => x.item === i.item));
  record(
    "4",
    "C",
    "Make it slower.",
    r4,
    added4.some((i) => i.type === "Audio"),
    {
      newItems: added4.map((i) => [i.name, i.type]),
    },
  );
  await b.screenshot("4-C-slower.png");

  // 5. D: a cleaned copy; the original clip unchanged
  await select(b, ["Voice-over"]);
  const vo5 = await clipNamed(b, "Voice-over");
  const bin5 = await bin(b);
  const r5 = await ask(b, "Remove the background noise from this voice recording.", o);
  const added5 = (await bin(b)).filter((i) => !bin5.some((x) => x.item === i.item));
  const vo5b = await clipNamed(b, "Voice-over");
  record(
    "5",
    "D",
    "Remove the background noise from this voice recording.",
    r5,
    added5.some((i) => i.type === "Audio") && JSON.stringify(vo5) === JSON.stringify(vo5b),
    {
      newItems: added5.map((i) => [i.name, i.type]),
    },
  );
  await b.screenshot("5-D-cleanup.png");

  // 6. E: assemble a promo in one transaction
  await select(b, []);
  const tl6 = await timeline(b);
  const r6 = await ask(
    b,
    "Create a short promotional video using the available clips, suitable music, captions and a professional ending.",
    { ...o, followUp: "Use the slower music, and go ahead without captions." },
  );
  const s6 = await sequence(b);
  const v1 = s6.video[0]!;
  const a1 = s6.audio[0]!;
  const lastV1 = [...v1.items].sort((x, y) => y.start - x.start)[0];
  const fadeOut = v1.transitions.some((t) => t.from === lastV1?.clip && t.to === null);
  const promoChanged = (await timeline(b)) !== tl6;
  // Required: a promo plan applied (music on A1, a fade-out at the end). Whether the model also
  // uses the unused bin clips varies from run to run (DEMO.md: the least reliable workflow).
  const unusedClipsPlaced = ["team-at-work.mp4", "city-broll.mp4"].every((n) =>
    v1.items.some((c) => c.name === n),
  );
  record(
    "6",
    "E",
    "Create a short promotional video ...",
    r6,
    promoChanged && fadeOut && a1.items.length > 0,
    {
      v1: v1.items.map((c) => c.name),
      a1: a1.items.map((c) => c.name),
      fadeOutAtEnd: fadeOut,
      unusedClipsPlaced,
    },
  );
  await b.screenshot("6-E-promo.png");

  // 7. E: one undo takes back the whole assembly; generated media stays in the bin
  const bin7 = await bin(b);
  const r7 = await ask(b, "Undo that.", o);
  const kept = (await bin(b)).length >= bin7.length;
  const restored = (await timeline(b)) === tl6;
  record("7", "E", "Undo that.", r7, promoChanged && restored && kept, {
    promoChanged,
    timelineRestored: restored,
    mediaKept: kept,
  });
  await b.screenshot("7-E-undo.png");

  // Assistant: Tantra only suggests; the project does not change.
  await setMode(b, "Assistant");
  const tlA = await timeline(b);
  const rA = await ask(b, "Trim one second off the end of Product close-up.", { ...o, plan: "leave" });
  record(
    "8",
    "Assistant mode",
    "Trim one second off the end of Product close-up.",
    rA,
    (await timeline(b)) === tlA,
    {},
  );

  // Autopilot: a reversible edit is applied without asking ...
  await setMode(b, "Autopilot");
  const product = await clipNamed(b, "Product close-up");
  const rB = await ask(b, "Trim one second off the end of Product close-up.", { ...o, plan: "leave" });
  const productAfter = await clipNamed(b, "Product close-up");
  record(
    "9",
    "Autopilot mode",
    "Trim one second off the end of Product close-up.",
    rB,
    !rB.offered && productAfter?.durationFrames === (product?.durationFrames ?? 0) - FPS,
    {
      frames: [product?.durationFrames, productAfter?.durationFrames],
    },
  );
  // ... and a risky one still asks; refused here, so nothing changes.
  const tlC = await timeline(b);
  const rC = await ask(b, "Delete every clip on V1.", { ...o, plan: "refuse" });
  record(
    "10",
    "Autopilot mode",
    "Delete every clip on V1.",
    rC,
    rC.offered && (await timeline(b)) === tlC,
    {},
  );
  await b.screenshot("10-autopilot.png");

  // E1: each applied Tantra plan is one step in the editor's own undo history, under its label.
  report.editorUndoHistory = ((await pageCommands(b).execute("history.list", {})) as { undo: string[] }).undo;
  console.log(`editor undo history: ${JSON.stringify(report.editorUndoHistory)}`);
  failed = steps.some((s) => !s.ok) || b.problems.length > 0;
  console.log(`${steps.filter((s) => s.ok).length}/${steps.length} steps pass`);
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
