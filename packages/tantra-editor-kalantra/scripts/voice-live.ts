/**
 * Voice in Kalantra's panel, end to end (ADR 0011): press the mic, speak, Tantra answers and
 * reads its reply aloud. The desktop web view gets a fake microphone that plays a recording:
 *
 *   KALANTRA_TANTRA_MODEL=gateway KALANTRA_TANTRA_DEVTOOLS_PORT=9335 \
 *   KALANTRA_TANTRA_BROWSER_ARGS="--use-fake-ui-for-media-stream --use-fake-device-for-media-stream --use-file-for-fake-audio-capture=<question.wav>" \
 *   ./target/debug/kalantra.exe --demo
 *   pnpm exec tsx packages/tantra-editor-kalantra/scripts/voice-live.ts --attach 9335 [--word timeline]
 *
 * The recording should ask a question (no edit, no media cost), e.g. "How long is the current
 * timeline?". Spends a transcription and the model calls for one turn.
 */
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildSnapshot, type CompactProject } from "@kalantra/tantra-evals/compact-project";
import launchPromo from "@kalantra/tantra-evals/fixtures/launch-promo.json";
import { arg, loadProject, openKalantra, sleep } from "./browser";

const url = arg("url", "http://127.0.0.1:8766/") + "?tantraModel=gateway";
const out = arg("out", join(tmpdir(), "tantra-kalantra-voice-live"));
const word = arg("word", "timeline");

const browser = await openKalantra({ url, out });
const results: Array<{ step: string; ok: boolean; detail: unknown }> = [];
try {
  const b = browser;
  await b.until(`!!document.querySelector('[aria-label="Message Tantra"]')`, 60_000);
  await loadProject(b, buildSnapshot(launchPromo as CompactProject));
  await sleep(2000);
  const header = String(await b.js(`document.querySelector('#tantra-dock').innerText.split('\\n')[0]`));
  results.push({ step: "panel shows the voice engines", ok: /Voice: /.test(header), detail: header });

  const mic = `document.querySelector('button[data-phase]')`;
  // Chromium's fake microphone reads as silence through voice processing (echo cancellation,
  // noise suppression, gain), which Tantra asks for so it can be talked over: this test asks for
  // the raw stream instead. A real microphone keeps the processing (check it by hand).
  await b.js(`(() => {
    const open = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = () =>
      open({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
  })()`);
  // Speaking is noticed while it happens: record each phase the mic goes through.
  await b.js(`(() => {
    window.__phases = [];
    window.__spoke = false;
    const synth = window.speechSynthesis;
    const speak = synth.speak.bind(synth);
    synth.speak = (u) => { window.__spoke = true; return speak(u); };
    setInterval(() => {
      const p = ${mic}?.dataset.phase;
      if (p && window.__phases[window.__phases.length - 1] !== p) window.__phases.push(p);
    }, 50);
  })()`);
  await b.js(`${mic}.click()`);
  // The pause after the question ends the turn; the answer comes back. (The welcome text goes
  // away when the conversation starts, so wait for the turn itself, not for more text.)
  const conversation = `document.querySelector('[aria-label="Conversation with Tantra"]').innerText`;
  await b.until(
    `/You:/.test(${conversation}) && /Tantra:/.test(${conversation}) && ["idle", "speaking"].includes(${mic}.dataset.phase)`,
    180_000,
  );
  await sleep(3000);
  const after = String(
    await b.js(`document.querySelector('[aria-label="Conversation with Tantra"]').innerText`),
  );
  const turn = after.trim();
  const phases = (await b.js(`window.__phases`)) as string[];
  const spoke = Boolean(await b.js(`window.__spoke || speechSynthesis.speaking`));
  results.push({
    step: "spoken question heard and answered",
    ok: turn.toLowerCase().includes(word.toLowerCase()) && /Tantra:/.test(turn),
    detail: { turn: turn.slice(-400), phases },
  });
  results.push({
    step: "reply read aloud",
    ok: spoke || phases.includes("speaking"),
    detail: { spoke, phases },
  });
  await b.screenshot("voice.png");
} finally {
  await browser.close();
}
for (const r of results)
  console.log(`${r.ok ? "pass" : "FAIL"}  ${r.step}\n      ${JSON.stringify(r.detail)}`);
process.exit(results.every((r) => r.ok) ? 0 : 1);
