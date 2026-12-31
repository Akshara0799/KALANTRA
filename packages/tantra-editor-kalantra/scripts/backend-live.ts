/**
 * Signing in to Kalantra Studio from Tantra's panel, in the real Kalantra web app against the real
 * backend (backend-ts).
 *   1. a wrong password is refused with the backend's message;
 *   2. sign-in works; the open project is linked to one backend project (`project_meta`);
 *   3. Tantra edits after the panel rebuilt itself for the signed-in user. With the backend's
 *      model gateway on (its /health says `model`): the model goes through the backend, a request
 *      is refused until cloud AI is allowed for the project, and is planned after (one real model
 *      call; run the backend with TANTRA_PROVIDER_RETRIES=0). Otherwise the demo model;
 *   3b. with --media and the backend's media engine on (/health `media`): one image is made
 *      through the backend (one real image; real money) and lands in the bin as a still image,
 *      and its cost counts toward the project's month, which the panel then shows;
 *   4. after a page reload the panel is still signed in;
 *   5. sign-out revokes the session on the backend.
 *
 *   pnpm --filter @kalantra/tantra-kalantra build   with VITE_TANTRA_BACKEND_URL=http://127.0.0.1:8788
 *   node apps/tantra-kalantra/serve.mjs              # editor build + panel on :8766
 *   DATABASE_PATH=<tmp>/studio.db pnpm --filter kalantra-backend-ts start   # :8788; allows :8766
 *   pnpm exec tsx packages/tantra-editor-kalantra/scripts/backend-live.ts [--backend ...] [--url ...] [--media] [--headed]
 *
 * The desktop app instead: its panel built as above into the executable, then
 *   KALANTRA_TANTRA_DEVTOOLS_PORT=9335 KALANTRA_CONTROL_TOKEN=<64 hex> ./target/debug/kalantra.exe --demo --control 9886
 *   KALANTRA_CONTROL_TOKEN=<same> pnpm exec tsx .../backend-live.ts --attach 9335 [--control 9886] [--media]
 * which attaches to the panel's web view and reads the project through the app's control server
 * (docs/control-protocol.md); the demo project stands in for the reference project.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { referenceProject } from "@kalantra/tantra-conformance";
import {
  binItems,
  TICKS_PER_SECOND,
  type KBinItem,
  type KProjectInspect,
  type KSequenceInspect,
} from "../src/index";
import { arg, loadProject, openKalantra, pageCommands, sleep, type Browser } from "./browser";
import { controlCommands } from "./control";
import { ask, panelText } from "./panel";

const url = arg("url", "http://127.0.0.1:8766/");
const studio = arg("backend", "http://127.0.0.1:8788");
const out = arg("out", join(tmpdir(), "tantra-kalantra-backend-live"));
const media = process.argv.includes("--media");
const desktop = arg("attach", "") !== "";
const device = desktop ? "kalantra-desktop" : "kalantra-web";
mkdirSync(out, { recursive: true });

const email = `panel-${Date.now()}@example.com`;
const password = "panel-test-pass";

const strip = (b: Browser) =>
  b.js(
    `document.querySelector('[aria-label="Kalantra Studio account"]')?.innerText ?? ""`,
  ) as Promise<string>;
const click = (b: Browser, label: string) =>
  b.js(`[...document.querySelectorAll('[aria-label="Kalantra Studio account"] button')]
    .find((x) => x.textContent.trim() === ${JSON.stringify(label)}).click()`);
const fill = (b: Browser, label: string, value: string) =>
  b.js(`(() => {
    const input = [...document.querySelectorAll('[aria-label="Sign in to Kalantra Studio"] label')]
      .find((l) => l.textContent.trim().startsWith(${JSON.stringify(label)})).querySelector("input");
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event("input", { bubbles: true }));
  })()`);
const stripText = (b: Browser, label: string) =>
  b.js(`document.querySelector('[aria-label=${JSON.stringify(label)}]')?.innerText ?? ""`) as Promise<string>;
const stripOf = (label: string, text: string) =>
  `(document.querySelector('[aria-label=${JSON.stringify(label)}]')?.innerText ?? "").includes(${JSON.stringify(text)})`;
const stripHas = (text: string) =>
  `(document.querySelector('[aria-label="Kalantra Studio account"]')?.innerText ?? "").includes(${JSON.stringify(text)})`;

async function signIn(b: Browser, pass: string) {
  if (!(await b.js(`!!document.querySelector('[aria-label="Sign in to Kalantra Studio"]')`)))
    await click(b, "Sign in");
  await fill(b, "Email", email);
  await fill(b, "Password", pass);
  await b.js(`document.querySelector('[aria-label="Sign in to Kalantra Studio"]').requestSubmit()`);
}

async function api<T>(path: string, init: RequestInit = {}): Promise<{ status: number; body: T }> {
  const response = await fetch(`${studio}${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...(init.headers as Record<string, string>) },
  });
  return { status: response.status, body: (await response.json().catch(() => undefined)) as T };
}

const report: Record<string, unknown> = { url, studio, steps: [] };
const steps = report.steps as Array<Record<string, unknown>>;
const step = (name: string, ok: boolean, detail: unknown = {}) => {
  steps.push({ name, ok, detail });
  console.log(
    `${ok ? "ok  " : "FAIL"} ${name}`,
    typeof detail === "string" ? detail : JSON.stringify(detail),
  );
  if (!ok) throw new Error(name);
};

const registered = await api("/api/v1/auth/register", {
  method: "POST",
  body: JSON.stringify({ name: "Panel Test", email, password }),
});
if (registered.status !== 201) throw new Error(`register: HTTP ${registered.status}`);

const browser = await openKalantra({ url, out });
const control = desktop
  ? await controlCommands(Number(arg("control", "9886")), process.env.KALANTRA_CONTROL_TOKEN ?? "")
  : undefined;
const commands = control ?? pageCommands(browser);
let failed = true;
try {
  const project = referenceProject();
  if (!desktop) await loadProject(browser, project);
  await browser.until(stripHas("not signed in"), 30_000);
  await browser.until(`!!document.querySelector('[aria-label="Message Tantra"]')`, 60_000);

  await signIn(browser, "wrong-pass");
  await browser.until(stripHas("Invalid email or password"), 15_000);
  step("wrong password refused", true, await strip(browser));

  await signIn(browser, password);
  await browser.until(stripHas("linked"), 30_000);
  const signedIn = await strip(browser);
  step("signed in, project linked", signedIn.includes(`signed in as Panel Test (${email})`), signedIn);

  const login = await api<{ access_token: string }>("/api/v1/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password, device: "script" }),
  });
  const auth = { authorization: `Bearer ${login.body.access_token}` };
  const projects = await api<Array<{ id: string; name: string; project_meta: Record<string, unknown> }>>(
    "/api/v1/projects",
    { headers: auth },
  );
  step(
    "one backend project for the editor project",
    projects.body.length === 1 &&
      (desktop
        ? String(projects.body[0]!.project_meta.kalantra_project).startsWith("kalantra:")
        : projects.body[0]!.project_meta.kalantra_project === `kalantra:${project.project.name}`),
    projects.body.map((p) => ({ name: p.name, meta: p.project_meta })),
  );

  await browser.until(`!!document.querySelector('[aria-label="Message Tantra"]')`, 60_000);
  // The desktop's demo project: its clips share names (a video clip and its audio), so the first
  // video clip is selected and Tantra is asked about the selection.
  const videoClips = async () =>
    ((await commands.execute("sequence.inspect", {})) as KSequenceInspect).video.flatMap((t) => t.items);
  const target = (await videoClips()).find((c) => desktop || c.name === "Intro");
  if (!target) throw new Error("no video clip to trim in the open project");
  let trimRequest = "Trim 1 second off the end of Intro";
  if (desktop) {
    await commands.execute("timeline.select", { clips: [target.clip], linked: false });
    trimRequest = "Trim 1 second off the end of the selected clip";
  }
  const health = await api<{ model?: boolean; media?: boolean }>("/health");
  if (health.body.model) {
    const header = (await browser.js(`document.querySelector("#tantra-dock")?.innerText ?? ""`)) as string;
    step(
      "the model goes through the backend",
      header.includes("AI model via Kalantra Studio"),
      header.slice(0, 300),
    );
    await browser.until(stripOf("Cloud AI for this project", "not allowed"), 15_000);
    const refused = await ask(browser, trimRequest, { turnMs: 60_000 });
    // The whole conversation: the welcome text goes when the first message is sent.
    const said = await panelText(browser);
    const reason = said.slice(Math.max(0, said.search(/consent/i) - 120)).slice(0, 300);
    step("refused without cloud consent", !refused.offered && /consent/i.test(said), reason);
    await browser.js(
      `[...document.querySelectorAll('[aria-label="Cloud AI for this project"] button')][0].click()`,
    );
    await browser.until(stripOf("Cloud AI for this project", "Cloud AI allowed"), 15_000);
    step("cloud AI allowed by the owner", true, await stripText(browser, "Cloud AI for this project"));
  }
  const trim = await ask(browser, trimRequest, { turnMs: 240_000 });
  const trimmed = (await videoClips()).find((c) => c.clip === target.clip);
  step(
    "Tantra edits after the rebuild (the clip is 1 s shorter)",
    trim.offered &&
      trimmed !== undefined &&
      Math.abs((target.duration - trimmed.duration) / TICKS_PER_SECOND - 1) < 0.05,
    {
      seconds: [target.duration / TICKS_PER_SECOND, (trimmed?.duration ?? 0) / TICKS_PER_SECOND],
      panel: trim.text.slice(-200),
    },
  );
  await browser.screenshot("signed-in.png");

  if (media && health.body.model && health.body.media) {
    const backendId = projects.body[0]!.id;
    const spent = async () =>
      Number(
        (
          await api<{ monthly_spent_usd?: number }>(`/api/v1/projects/${backendId}/governance`, {
            headers: auth,
          })
        ).body.monthly_spent_usd ?? 0,
      );
    const bin = async (): Promise<KBinItem[]> =>
      binItems(((await commands.execute("project.inspect", {})) as KProjectInspect).root);
    const header = (await browser.js(`document.querySelector("#tantra-dock")?.innerText ?? ""`)) as string;
    step("media goes through the backend", header.includes("by the media engine"), header.slice(0, 300));
    const before = await bin();
    const spentBefore = await spent();
    const answer = await ask(browser, "Create an image showing a lighthouse at dawn.", { turnMs: 300_000 });
    const added = (await bin()).filter((i) => !before.some((x) => x.item === i.item));
    const images = added.filter((i) => i.type === "Still Image");
    step("an image made through the backend lands in the bin", images.length === 1, {
      added: added.map((i) => ({ name: i.name, type: i.type, media: i.media ?? null })),
      panel: answer.text.slice(-300),
    });
    const spentAfter = await spent();
    step("the image counts toward the project's month", spentAfter > spentBefore, {
      spentBefore,
      spentAfter,
    });
    const shown = `${spentAfter.toFixed(2)} of`;
    await browser.until(stripOf("Cloud AI for this project", shown), 15_000).catch(() => undefined);
    const shownStrip = await stripText(browser, "Cloud AI for this project");
    step("the panel shows the new spend", shownStrip.includes(shown), shownStrip);
    await browser.screenshot("media.png");
  }

  await browser.send("Page.reload");
  await sleep(1000);
  await browser.until(stripHas("signed in as"), 60_000);
  step("still signed in after a reload", true, await strip(browser));

  const sessionsBefore = await api<Array<{ device: string; revoked: number }>>("/api/v1/auth/sessions", {
    headers: auth,
  });
  await click(browser, "Sign out");
  await browser.until(stripHas("not signed in"), 15_000);
  const kept = await browser.js(`localStorage.getItem("tantra.backend.session")`);
  const sessionsAfter = await api<Array<{ device: string; revoked: number }>>("/api/v1/auth/sessions", {
    headers: auth,
  });
  const panelSessions = (list: Array<{ device: string; revoked: number }>) =>
    list.filter((s) => s.device === device);
  step(
    "sign-out revokes the session",
    kept === null &&
      panelSessions(sessionsBefore.body).some((s) => !s.revoked) &&
      panelSessions(sessionsAfter.body).every((s) => s.revoked),
    { before: panelSessions(sessionsBefore.body), after: panelSessions(sessionsAfter.body) },
  );
  step("no page errors", browser.problems.length === 0, browser.problems);
  failed = false;
} catch (error) {
  report.error = String(error);
  await browser.screenshot("failure.png").catch(() => undefined);
} finally {
  writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
  control?.close();
  await browser.close();
  console.log(failed ? `FAILED (${out})` : `PASSED (${out})`);
  process.exit(failed ? 1 : 0);
}
