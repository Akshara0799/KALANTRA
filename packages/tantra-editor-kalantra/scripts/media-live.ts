/**
 * Real media jobs end to end (docs/tantra/INTEGRATION.md, "Real media jobs"): Tantra's
 * panel asks for one image and one piece of music, the gateway's media service runs
 * Person 3's engine on the real providers, and each file must land in Kalantra's bin
 * as real media (not the simulator's placeholder). Spends real money: one image and
 * one music job, plus a few model calls.
 *
 *   TANTRA_MEDIA=engine pnpm gateway                  # with TANTRA_ALLOWED_ORIGINS for the page
 *   pnpm exec tsx packages/tantra-editor-kalantra/scripts/media-live.ts --attach <port>   # desktop
 *   (or --url <web app> for the web build, which adds ?tantraModel=gateway)
 *   --only image|music|transcribe|cleanup|video runs one step (video only with --only video:
 *   one 5 s clip costs about $0.35).
 *   --speech <file.wav>: a recording with speech for transcription and clean-up (desktop:
 *   the app hands the clip's file to the media service). The transcription is checked by
 *   asking Tantra what is said, for the word given with --word (default "lighthouse").
 */
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSnapshot, type CompactProject } from "@kalantra/tantra-evals/compact-project";
import launchPromo from "@kalantra/tantra-evals/fixtures/launch-promo.json";
import { binItems, type KBinItem, type KProjectInspect } from "../src/index";
import { arg, loadProject, openKalantra, pageCommands, sleep, type Browser } from "./browser";
import { ask } from "./panel";

const url = arg("url", "http://127.0.0.1:8766/") + "?tantraModel=gateway";
const out = arg("out", join(tmpdir(), "tantra-kalantra-media-live"));
const only = arg("only", "");
const speech = arg("speech", "");
const word = arg("word", "lighthouse");
const wanted = (step: string) => !only || only === step;

async function bin(b: Browser): Promise<KBinItem[]> {
  return binItems(((await pageCommands(b).execute("project.inspect", {})) as KProjectInspect).root);
}

const results: Array<{ step: string; ok: boolean; detail: unknown }> = [];
const browser = await openKalantra({ url, out });
try {
  const b = browser;
  await b.until(`!!document.querySelector('[aria-label="Message Tantra"]')`, 60_000);
  const header = String(
    await b.js(`document.querySelector('#tantra-dock').innerText.split('\\n').slice(0, 3).join(' ')`),
  );
  results.push({ step: "panel uses the media engine", ok: header.includes("media engine"), detail: header });
  await loadProject(b, buildSnapshot(launchPromo as CompactProject));
  await sleep(2000);

  for (const [step, request, type] of [
    ["image", "Create an image showing a futuristic city at night.", "Still Image"],
    ["music", "Generate calm background music, 15 seconds long.", "Audio"],
  ] as const) {
    if (!wanted(step)) continue;
    const before = await bin(b);
    const answer = await ask(b, request, { turnMs: 300_000 });
    const added = (await bin(b)).filter((i) => !before.some((x) => x.item === i.item));
    const made = added.filter((i) => i.type === type);
    // The simulator's files are a prompt card (image) or silence (music); the engine's are named after the job.
    results.push({
      step,
      ok: made.length > 0,
      detail: {
        added: added.map((i) => ({ name: i.name, type: i.type, media: i.media ?? null })),
        panel: answer.text.slice(-400),
      },
    });
    await b.screenshot(`media-${step}.png`);
  }

  if (only === "video") {
    const before = await bin(b);
    const answer = await ask(
      b,
      "Make a five-second video shot of ocean waves rolling onto a beach at sunset.",
      {
        turnMs: 600_000,
      },
    );
    const added = (await bin(b)).filter((i) => !before.some((x) => x.item === i.item));
    results.push({
      step: "video",
      ok: added.some((i) => i.media?.kind === "Movie"),
      detail: {
        added: added.map((i) => ({
          name: i.name,
          type: i.type,
          duration: i.duration,
          media: i.media ?? null,
        })),
        panel: answer.text.slice(-400),
      },
    });
    await b.screenshot("media-video.png");
  }

  if (speech && (wanted("transcribe") || wanted("cleanup"))) {
    const name = "interview.wav";
    const data = readFileSync(speech).toString("base64");
    await b.js(
      `window.kalantra.importFiles([new File([Uint8Array.from(atob("${data}"), (c) => c.charCodeAt(0))], "${name}", { type: "audio/wav" })])`,
    );
    await sleep(2000);
    if (wanted("transcribe")) {
      const done = await ask(b, `Transcribe ${name}.`, { turnMs: 300_000 });
      const said = await ask(b, `What does the speaker say in ${name}? Quote it.`, { turnMs: 300_000 });
      results.push({
        step: "transcribe",
        ok: said.text.toLowerCase().includes(word.toLowerCase()),
        detail: { transcribe: done.text.slice(-300), answer: said.text.slice(-400) },
      });
    }
    if (wanted("cleanup")) {
      const before = await bin(b);
      const answer = await ask(b, `Clean up the audio of ${name}: reduce the noise.`, { turnMs: 300_000 });
      const added = (await bin(b)).filter((i) => !before.some((x) => x.item === i.item));
      results.push({
        step: "cleanup",
        ok: added.some((i) => i.type === "Audio" && /cleaned/i.test(i.name ?? "")),
        detail: {
          added: added.map((i) => ({ name: i.name, type: i.type, media: i.media ?? null })),
          panel: answer.text.slice(-300),
        },
      });
    }
  }
} finally {
  await browser.close();
}
for (const r of results)
  console.log(`${r.ok ? "pass" : "FAIL"}  ${r.step}\n      ${JSON.stringify(r.detail)}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
