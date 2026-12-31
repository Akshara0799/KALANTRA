/**
 * Driving Tantra's docked panel in the page, as a user would: type a request,
 * send it, apply (or refuse) the plan, switch the autonomy mode. Used by
 * panel-smoke.ts and workflows.ts.
 */
import type { KSequenceInspect } from "../src/index";
import { pageCommands, sleep, type Browser } from "./browser";

/** The conversation as the panel shows it. */
export const panelText = (browser: Browser) =>
  browser.js(
    `document.querySelector('[aria-label="Conversation with Tantra"]')?.innerText ?? ""`,
  ) as Promise<string>;

const button = (label: string) =>
  `[...document.querySelectorAll("#tantra-dock button")].find((b) => b.textContent.trim() === ${JSON.stringify(label)} && !b.disabled)`;

// The composer says "Tantra is working…" while the model thinks and while a plan runs.
const IDLE = `document.querySelector('[aria-label="Message Tantra"]')?.placeholder !== "Tantra is working…"`;

export interface AskOptions {
  /** How long one turn may take. */
  turnMs: number;
  /** What to do with a plan that waits for approval. Default "apply". */
  plan?: "apply" | "refuse" | "leave";
  /** Sent once if Tantra answers (a question, or why it cannot) instead of offering a plan. */
  followUp?: string;
}

export interface AskResult {
  /** What the panel added to the conversation. */
  text: string;
  /** A plan card waited for approval. */
  offered: boolean;
  /** The follow-up answer was sent. */
  followedUp: boolean;
}

async function send(browser: Browser, text: string): Promise<void> {
  await browser.js(`(() => {
    const box = document.querySelector('[aria-label="Message Tantra"]');
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), "value").set;
    set.call(box, ${JSON.stringify(text)});
    box.dispatchEvent(new Event("input", { bubbles: true }));
    ${button("Send")}.click();
  })()`);
}

/** One turn: send `text`, wait, then deal with a plan card. */
async function turn(browser: Browser, text: string, options: AskOptions): Promise<boolean> {
  await send(browser, text);
  await sleep(500);
  await browser.until(`${IDLE} || !!${button("Apply")}`, options.turnMs);
  const offered = Boolean(await browser.js(`!!${button("Apply")}`));
  if (offered && (options.plan ?? "apply") !== "leave") {
    await browser.js(`${button(options.plan === "refuse" ? "Don't apply" : "Apply")}.click()`);
    await sleep(500);
    await browser.until(IDLE, options.turnMs);
  }
  await sleep(1500); // let the panel render its report
  return offered;
}

/** Sends `text`; answers one question with `followUp` if given. */
export async function ask(browser: Browser, text: string, options: AskOptions): Promise<AskResult> {
  const before = await panelText(browser);
  let offered = await turn(browser, text, options);
  let followedUp = false;
  if (!offered && options.followUp) {
    offered = await turn(browser, options.followUp, options);
    followedUp = true;
  }
  return { text: (await panelText(browser)).slice(before.length).trim(), offered, followedUp };
}

/** Switches the panel's autonomy mode (Assistant, Copilot, Autopilot) from its menu under the message box. */
export async function setMode(browser: Browser, mode: "Assistant" | "Copilot" | "Autopilot"): Promise<void> {
  await browser.js(`document.querySelector('#tantra-dock button[aria-haspopup="menu"][data-mode]').click()`);
  await sleep(200);
  await browser.js(
    `document.querySelector('#tantra-dock [role="menuitemradio"][data-mode="${mode.toLowerCase()}"]').click()`,
  );
  await sleep(500);
}

export async function sequence(browser: Browser): Promise<KSequenceInspect> {
  return (await pageCommands(browser).execute("sequence.inspect", {})) as KSequenceInspect;
}

export async function clipNamed(browser: Browser, name: string) {
  const s = await sequence(browser);
  return [...s.video, ...s.audio].flatMap((t) => t.items).find((c) => c.name === name);
}
