/**
 * Kalantra Studio actions that move files (docs/PRODUCTION_V1.md T-04), live in the desktop app
 * against a real backend-ts: the app commands Tantra's panel runs (`studio.*`, studio_actions.rs),
 * checked on the backend, then one Tantra request end to end.
 *   1. sign in through the panel; the project is linked;
 *   2. `studio.saveRevision` -> the revision is on the backend;
 *   3. a sound file is imported, `studio.sendClip` -> it is in the project's library;
 *   4. `studio.addToBin` of that library file -> downloaded and imported (a second bin item);
 *   5. `studio.sendReviewCopy` with no finished export -> refused with the reason;
 *   6. `studio.setEditing` on -> the backend shows the lock; off -> released;
 *   7. with --tantra: "Save a revision called Tantra live check" in Copilot, applied -> on the backend
 *      (real model calls through the backend's gateway);
 *   7b. with --tantra: "Make a review link for the client", applied, then "Undo that." -> revoked (T-13);
 *   7c. with --tantra: the owner caps Tantra to assistant; another review link is refused by the server (T-12);
 *   8. sign out.
 *
 *   DATABASE_PATH=<tmp>/studio.db MEDIA_STORAGE_DIR=<tmp>/media pnpm --filter kalantra-backend-ts start   # :8788
 *   KALANTRA_STUDIO_URL=http://127.0.0.1:8788 KALANTRA_TANTRA_DEVTOOLS_PORT=9335 KALANTRA_CONTROL_TOKEN=<64 hex> \
 *     ./target/debug/kalantra.exe --demo --control 9886
 *   KALANTRA_CONTROL_TOKEN=<same> pnpm exec tsx packages/tantra-editor-kalantra/scripts/studio-actions-live.ts \
 *     --attach 9335 [--control 9886] [--studio http://127.0.0.1:8788] [--tantra]
 * Files it makes: a short WAV in --out, and the library file downloaded to Documents/Kalantra/Media
 * (removed at the end).
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { binItems, type KProjectInspect } from "../src/index";
import { arg, openKalantra, sleep, type Browser } from "./browser";
import { controlChannel } from "./control";
import { ask, setMode } from "./panel";

const out = arg("out", join(tmpdir(), "tantra-studio-actions-live"));
mkdirSync(out, { recursive: true });
const studio = arg("studio", "http://127.0.0.1:8788");
const tantra = process.argv.includes("--tantra");
const email = `actions-${Date.now()}@example.com`;
const password = "actions-test-pass";

const steps: Array<{ name: string; ok: boolean; detail: unknown }> = [];
const step = (name: string, ok: boolean, detail: unknown = {}) => {
  steps.push({ name, ok, detail });
  console.log(`${ok ? "ok  " : "FAIL"} ${name}`, JSON.stringify(detail).slice(0, 500));
};

async function api<T>(
  path: string,
  init: RequestInit & { token?: string } = {},
): Promise<{ status: number; body: T }> {
  const response = await fetch(`${studio}${path}`, {
    ...init,
    headers: {
      "content-type": "application/json",
      ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
    },
  });
  return { status: response.status, body: (await response.json().catch(() => undefined)) as T };
}

/** A second of silence as a 48 kHz mono WAV. */
function silence(path: string) {
  const samples = 48_000;
  const b = Buffer.alloc(44 + samples * 2);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + samples * 2, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(48_000, 24);
  b.writeUInt32LE(96_000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(samples * 2, 40);
  writeFileSync(path, b);
}

const panelStrip = (b: Browser) =>
  b.js(
    `document.querySelector('[aria-label="Kalantra Studio account"]')?.innerText ?? ""`,
  ) as Promise<string>;
const stripHas = (text: string) =>
  `(document.querySelector('[aria-label="Kalantra Studio account"]')?.innerText ?? "").includes(${JSON.stringify(text)})`;
const clickStrip = (b: Browser, label: string) =>
  b.js(`[...document.querySelectorAll('[aria-label="Kalantra Studio account"] button')]
    .find((x) => x.textContent.trim() === ${JSON.stringify(label)}).click()`);
const FORM = '[aria-label="Kalantra Studio authentication"]';
const fill = (b: Browser, label: string, value: string) =>
  b.js(`(() => {
    const input = document.querySelector('${FORM} input[aria-label=${JSON.stringify(label)}]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);

const registered = await api("/api/v1/auth/register", {
  method: "POST",
  body: JSON.stringify({ name: "Actions Test", email, password }),
});
if (registered.status !== 201) throw new Error(`register: HTTP ${registered.status}`);
const login = await api<{ access_token: string }>("/api/v1/auth/login", {
  method: "POST",
  body: JSON.stringify({ email, password, device: "script" }),
});
const token = login.body.access_token;

const browser = await openKalantra({ url: "", out });
const control = await controlChannel(
  Number(arg("control", "9886")),
  process.env.KALANTRA_CONTROL_TOKEN ?? "",
);

/** Starts an app action and follows it, as the panel does (apps/tantra-kalantra/src/app-actions.ts). */
async function run(command: string, params: Record<string, unknown>, timeoutMs = 120_000) {
  const { tag } = (await control.execute(command, params)) as { tag: string };
  const until = Date.now() + timeoutMs;
  for (;;) {
    const s = (await control.execute("studio.actionStatus", { tag })) as {
      state: string;
      result?: unknown;
      message?: string;
    };
    if (s.state !== "pending") return s;
    if (Date.now() > until) return { state: "timeout" };
    await sleep(500);
  }
}

const items = async () => binItems(((await control.execute("project.inspect", {})) as KProjectInspect).root);
let downloaded: string | undefined;
let failed = true;
try {
  await control.call("ui.panel.show", { panel: "Tantra" });
  await browser.until(stripHas("Sign in to sync"), 60_000);
  if (!(await browser.js(`!!document.querySelector('${FORM}')`))) await clickStrip(browser, "Sign in / Up");
  await browser.until(`!!document.querySelector('${FORM}')`, 10_000);
  await fill(browser, "Email", email);
  await fill(browser, "Password", password);
  await browser.js(`document.querySelector('${FORM}').requestSubmit()`);
  await browser.until(stripHas("linked"), 30_000);
  step("signed in through the panel, project linked", true, await panelStrip(browser));

  const projects = await api<Array<{ id: string; name: string }>>("/api/v1/projects", { token });
  const project = projects.body[0]!;
  await api(`/api/v1/projects/${project.id}/governance`, {
    method: "PATCH",
    token,
    body: JSON.stringify({ cloud_consent_granted: true }),
  });

  // The app gets the panel's session; its actions answer "Sign in" until then.
  let saved: { state: string; result?: unknown; message?: string } = { state: "unknown" };
  for (let i = 0; i < 40; i++) {
    try {
      saved = await run("studio.saveRevision", { label: "Live check" });
      break;
    } catch (error) {
      if (!String(error).includes("Sign in")) throw error;
      await sleep(500);
    }
  }
  const revisions = await api<Array<{ label: string }>>(`/api/v1/projects/${project.id}/revisions`, {
    token,
  });
  step(
    "studio.saveRevision: the revision is on the backend",
    saved.state === "done" && revisions.body.some((r) => r.label === "Live check"),
    {
      saved,
      revisions: revisions.body.map((r) => r.label),
    },
  );

  const wav = join(out, `live-tone-${Date.now()}.wav`);
  silence(wav);
  await control.execute("file.import", { paths: [wav] });
  await sleep(500);
  const tone = (await items()).find((i) => (i.name ?? "").startsWith("live-tone"));
  if (!tone) throw new Error("the sound file was not imported");
  const sent = await run("studio.sendClip", { item: tone.item });
  const library = await api<Array<{ id: string; filename: string }>>(`/api/v1/projects/${project.id}/media`, {
    token,
  });
  const inLibrary = library.body.find((f) => f.filename.startsWith("live-tone"));
  step("studio.sendClip: the file is in the library", sent.state === "done" && !!inLibrary, {
    sent,
    library: library.body.map((f) => f.filename),
  });

  const before = (await items()).length;
  const added = await run("studio.addToBin", { file: inLibrary?.id ?? "missing" });
  downloaded = (added.result as { path?: string } | undefined)?.path;
  const after = (await items()).length;
  step(
    "studio.addToBin: downloaded and imported",
    added.state === "done" && !!downloaded && after === before + 1,
    { added, before, after },
  );

  let review: unknown;
  try {
    review = await run("studio.sendReviewCopy", {});
  } catch (error) {
    review = String(error);
  }
  step(
    "studio.sendReviewCopy without an export: refused with the reason",
    String(review).includes("export the cut first"),
    review,
  );

  const locked = await run("studio.setEditing", { on: true });
  const locks = await api<Array<{ resource_key: string; holder_name: string }>>(
    `/api/v1/projects/${project.id}/locks`,
    { token },
  );
  step(
    "studio.setEditing on: the backend shows the lock",
    locked.state === "done" && locks.body.some((l) => l.resource_key === "project"),
    {
      locked,
      locks: locks.body,
    },
  );
  const released = await run("studio.setEditing", { on: false });
  await sleep(1500);
  const after2 = await api<Array<{ resource_key: string }>>(`/api/v1/projects/${project.id}/locks`, {
    token,
  });
  step(
    "studio.setEditing off: released",
    released.state === "done" && !after2.body.some((l) => l.resource_key === "project"),
    after2.body,
  );

  if (tantra) {
    await setMode(browser, "Copilot");
    const turn = await ask(browser, "Save a revision on Kalantra Studio called Tantra live check", {
      turnMs: 240_000,
    });
    const again = await api<Array<{ label: string }>>(`/api/v1/projects/${project.id}/revisions`, { token });
    step(
      "Tantra saves a revision (asked first, then applied)",
      turn.offered && again.body.some((r) => /tantra live check/i.test(r.label)),
      {
        panel: turn.text.slice(-400),
        revisions: again.body.map((r) => r.label),
      },
    );

    // T-13: undo takes back the review link Tantra made, on the backend.
    type Link = { id: string; label: string; revoked?: boolean; revoked_at?: string | null };
    const links = () => api<Link[]>(`/api/v1/projects/${project.id}/review/links`, { token });
    const shared = await ask(browser, "Make a review link labelled Client that lasts 3 days", {
      turnMs: 240_000,
    });
    const made = (await links()).body.find((l) => !l.revoked && !l.revoked_at);
    step("Tantra makes a review link (asked first)", shared.offered && !!made, {
      panel: shared.text.slice(-300),
      made,
    });
    const undone = await ask(browser, "Undo that.", { turnMs: 240_000 });
    const after = (await links()).body.find((l) => l.id === made?.id);
    step("undo revokes that link on the backend", !!after && (after.revoked === true || !!after.revoked_at), {
      panel: undone.text.slice(-300),
      after,
    });

    // T-12: the owner caps Tantra to Assistant; the server refuses Tantra's share, even approved.
    await api(`/api/v1/projects/${project.id}/governance`, {
      method: "PATCH",
      token,
      body: JSON.stringify({ tantra_max_mode: "assistant" }),
    });
    const before = (await links()).body.length;
    const capped = await ask(browser, "Make a review link for the editor that lasts 2 days", {
      turnMs: 240_000,
    });
    const afterCap = (await links()).body.length;
    step(
      "the server refuses Tantra beyond the owner's cap",
      afterCap === before && /assistant mode/i.test(capped.text),
      {
        panel: capped.text.slice(-300),
        before,
        afterCap,
      },
    );
  }

  await clickStrip(browser, "Sign out");
  await browser.until(stripHas("Sign in to sync"), 15_000);
  step("signed out", true);
  step("no page errors", browser.problems.length === 0, browser.problems);
  failed = steps.some((s) => !s.ok);
} catch (error) {
  step("ran to the end", false, String(error));
} finally {
  if (downloaded) rmSync(downloaded, { force: true });
  writeFileSync(join(out, "report.json"), JSON.stringify(steps, null, 2));
  control.close();
  await browser.close();
  console.log(failed ? `FAILED (${out})` : `PASSED (${out})`);
  process.exit(failed ? 1 : 0);
}
