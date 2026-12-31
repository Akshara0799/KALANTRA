// @vitest-environment jsdom
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, configure, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  ProjectSnapshotSchema,
  findClip,
  type AutonomyMode,
  type ProjectSnapshot,
} from "@kalantra/tantra-contracts";
import { TantraSession } from "@kalantra/tantra-core";
import { EditorSim } from "@kalantra/tantra-editor-sim";
import { ScriptedModel, type ScriptedReply } from "@kalantra/tantra-model-client";
import { createToolRegistry } from "@kalantra/tantra-tools";
import { TantraPanel } from "./components/TantraPanel";

// Typing a whole message takes longer than the 1 s default when the full suite
// runs in parallel.
configure({ asyncUtilTimeout: 5000 });
afterEach(cleanup);

const clock = { now: () => 0, isoNow: () => "2026-12-14T00:00:00.000Z" };

/** V1: C1 "Intro" [0,240), C2 label given by test [240,690). 30 fps. */
function project(secondLabel = "Demo", selection: string[] = []): ProjectSnapshot {
  return ProjectSnapshotSchema.parse({
    capturedAt: clock.isoNow(),
    revision: 0,
    project: { id: "p", name: "P" },
    sequence: {
      id: "s",
      name: "S",
      rate: { num: 30, den: 1 },
      width: 1920,
      height: 1080,
      durationFrames: 690,
      tracks: [
        {
          id: "v1",
          name: "V1",
          kind: "video",
          index: 0,
          clips: [
            { id: "intro", label: "Intro", assetId: "a1", startFrame: 0, durationFrames: 240 },
            { id: "demo", label: secondLabel, assetId: "a2", startFrame: 240, durationFrames: 450 },
          ],
        },
      ],
    },
    assets: [
      {
        id: "a1",
        name: "intro.mp4",
        mediaType: "video",
        origin: "imported",
        duration: { value: 300, rate: { num: 30, den: 1 } },
      },
      {
        id: "a2",
        name: "demo.mp4",
        mediaType: "video",
        origin: "imported",
        duration: { value: 900, rate: { num: 30, den: 1 } },
      },
    ],
    selection: { clipIds: selection },
    playheadFrame: 0,
    capabilities: {
      tools: createToolRegistry()
        .list()
        .map((t) => t.name),
    },
  });
}

const understanding = (references: unknown[] = []): ScriptedReply => ({
  object: { kind: "edit", intents: ["timeline_edit"], references, summary: "edit" },
});
const trimPlan: ScriptedReply = {
  object: {
    kind: "plan",
    goal: "Trim Demo",
    steps: [
      { id: "s1", tool: "timeline.trim_clip", inputJson: '{"clip":"C2","trimEndSec":3}', origin: "user" },
    ],
    question: "",
    reason: "none",
    candidates: [],
    answer: "",
  },
};

function mount(options: {
  mode: AutonomyMode;
  replies: Record<string, ScriptedReply[]>;
  snapshot?: ProjectSnapshot;
}) {
  const sim = new EditorSim({ initial: options.snapshot ?? project(), clock });
  const session = new TantraSession({
    editor: sim,
    model: ScriptedModel.fromQueues(options.replies),
    registry: createToolRegistry(),
    mode: options.mode,
    clock,
  });
  const onHighlightClips = vi.fn();
  render(<TantraPanel session={session} onHighlightClips={onHighlightClips} />);
  return { sim, session, onHighlightClips };
}

const demoRef = [{ text: "the demo", kind: "clip", form: "named", plural: false, candidates: ["C2"] }];

describe("TantraPanel", () => {
  it("always shows the autonomy mode and lets the user change it from its menu", async () => {
    const { session } = mount({ mode: "copilot", replies: {} });
    const mode = screen.getByRole("button", { name: "Autonomy mode: Copilot" });
    expect(document.getElementById(mode.getAttribute("aria-describedby")!)?.textContent).toBe(
      "Prepares changes and waits for your OK.",
    );
    expect(screen.queryByRole("menu")).toBeNull();
    await userEvent.click(mode);
    expect(mode.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("menuitemradio", { name: "Copilot" })).toHaveProperty("ariaChecked", "true");
    expect(screen.getByText("Makes safe changes directly; asks before risky or costly ones.")).toBeDefined();
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Assistant" }));
    expect(session.getState().mode).toBe("assistant");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByRole("button", { name: "Autonomy mode: Assistant" })).toBeDefined();
  });

  it("closes the mode menu on a press outside it, changing nothing", async () => {
    const { session } = mount({ mode: "copilot", replies: {} });
    await userEvent.click(screen.getByRole("button", { name: "Autonomy mode: Copilot" }));
    await userEvent.click(screen.getByRole("log", { name: "Conversation with Tantra" }));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(session.getState().mode).toBe("copilot");
  });

  it("sends with Enter and shows the verified result", async () => {
    const { sim } = mount({
      mode: "autopilot",
      replies: { understand: [understanding(demoRef)], plan: [trimPlan] },
    });
    await userEvent.type(screen.getByLabelText("Message Tantra"), "Trim 3 seconds off the demo{Enter}");
    await screen.findByText("Done: Trim 3 s from the end of Demo (15 s -> 12 s).");
    expect(screen.getByText("Trim 3 seconds off the demo")).toBeDefined();
    expect(screen.getByRole("status").textContent).toBe("Ready");
    expect(findClip(await sim.getSnapshot(), "demo")?.clip.durationFrames).toBe(360);
  });

  it("shows a Copilot plan with Apply, and applies it on click", async () => {
    const { sim } = mount({
      mode: "copilot",
      replies: { understand: [understanding(demoRef)], plan: [trimPlan] },
    });
    await userEvent.type(screen.getByLabelText("Message Tantra"), "Trim 3 seconds off the demo{Enter}");
    const apply = await screen.findByRole("button", { name: "Apply" });
    expect(screen.getByText("Trim 3 s from the end of Demo (15 s -> 12 s).")).toBeDefined();
    expect(findClip(await sim.getSnapshot(), "demo")?.clip.durationFrames).toBe(450);
    await userEvent.click(apply);
    await screen.findByText("Done: Trim 3 s from the end of Demo (15 s -> 12 s).");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Apply" })).toBeNull());
  });

  it("lists Tantra's changes under History and undoes the newest one from there", async () => {
    const { sim } = mount({
      mode: "autopilot",
      replies: { understand: [understanding(demoRef)], plan: [trimPlan] },
    });
    await userEvent.click(screen.getByRole("button", { name: "History" }));
    await screen.findByText("Tantra hasn't changed this project yet.");

    await userEvent.type(screen.getByLabelText("Message Tantra"), "Trim 3 seconds off the demo{Enter}");
    await screen.findByText("Done: Trim 3 s from the end of Demo (15 s -> 12 s).");
    const list = await screen.findByRole("region", { name: "Tantra's changes" });
    await waitFor(() => expect(list.textContent).toContain("Trim Demo"));
    expect(list.textContent).toContain("Applied");

    await userEvent.click(screen.getByRole("button", { name: "Undo: Trim Demo" }));
    await screen.findByText('Undone: "Trim Demo".');
    await waitFor(() => expect(list.textContent).toContain("Undone"));
    expect(screen.queryByRole("button", { name: /^Undo/ })).toBeNull();
    expect(findClip(await sim.getSnapshot(), "demo")?.clip.durationFrames).toBe(450);
  });

  it("lets the user see the candidates of a clarification in the timeline", async () => {
    const { onHighlightClips } = mount({
      mode: "autopilot",
      snapshot: project("Intro part 2"),
      replies: {
        understand: [
          understanding([
            { text: "the intro", kind: "clip", form: "named", plural: false, candidates: ["C1"] },
          ]),
        ],
      },
    });
    await userEvent.type(screen.getByLabelText("Message Tantra"), "Delete the intro{Enter}");
    await userEvent.click(await screen.findByRole("button", { name: "Show the options in the timeline" }));
    expect(onHighlightClips).toHaveBeenCalledWith(["intro", "demo"]);
  });

  it("keeps a plan message's other lines and says when the user changed the project (UI-01, INT-02)", async () => {
    const { sim } = mount({
      mode: "copilot",
      replies: { understand: [understanding(demoRef)], plan: [trimPlan] },
    });
    await userEvent.type(screen.getByLabelText("Message Tantra"), "Trim 3 seconds off the demo{Enter}");
    await screen.findByRole("button", { name: "Apply" });
    expect(screen.getByText(/Reply "yes" to apply it/)).toBeDefined();
    await sim.applyUserCommand({ type: "clip.set_volume", clipId: "intro", volumePercent: 50 } as never);
    await screen.findByText("You changed the project after this plan was made. Apply checks it again first.");
  });

  it("highlights only clips among a clarification's candidates (UI-01)", async () => {
    const { onHighlightClips } = mount({
      mode: "autopilot",
      replies: {
        understand: [
          understanding([
            { text: "the intro", kind: "clip", form: "named", plural: false, candidates: ["C1", "T1", "M1"] },
          ]),
        ],
        plan: [
          {
            object: {
              kind: "clarify",
              goal: "",
              steps: [],
              question: "Which one?",
              reason: "ambiguous_target",
              candidates: ["C1", "T1", "M1"],
              answer: "",
            },
          },
        ],
      },
    });
    await userEvent.type(screen.getByLabelText("Message Tantra"), "Fix the intro{Enter}");
    await userEvent.click(await screen.findByRole("button", { name: "Show the options in the timeline" }));
    expect(onHighlightClips).toHaveBeenCalledWith(["intro"]);
  });

  it("renders project text as text, never as HTML", async () => {
    mount({
      mode: "autopilot",
      snapshot: project('<img src=x onerror="alert(1)">'),
      replies: {
        understand: [
          understanding([
            { text: "the demo", kind: "clip", form: "named", plural: false, candidates: ["C2"] },
          ]),
        ],
        plan: [trimPlan],
      },
    });
    await userEvent.type(screen.getByLabelText("Message Tantra"), "Trim it{Enter}");
    await screen.findByText(/^Done: Trim 3 s from the end of <img/);
    expect(document.querySelector("img")).toBeNull();
  });

  it("shows bold and bullets from a model answer without rendering its HTML", async () => {
    mount({
      mode: "assistant",
      snapshot: project(),
      replies: {
        understand: [{ object: { kind: "question", intents: [], references: [], summary: "q" } }],
        chat: [{ text: "**Sequence:** 30 fps\n* Intro <b>x</b>\n* `Demo`" }],
      },
    });
    await userEvent.type(screen.getByLabelText("Message Tantra"), "What is in this project?{Enter}");
    expect(await screen.findByText("Sequence:")).toHaveProperty("tagName", "STRONG");
    expect(screen.getByText("Intro <b>x</b>")).toBeTruthy();
    expect(screen.getByText("Demo")).toBeTruthy();
    expect(document.querySelector("b")).toBeNull();
    expect(screen.queryByText(/\*\*/)).toBeNull();
  });
});

describe("history undo", () => {
  it("is disabled while a plan waits for approval, so a second click cannot make a second plan", async () => {
    mount({
      mode: "copilot",
      replies: { understand: [understanding(demoRef)], plan: [trimPlan] },
    });
    await userEvent.type(screen.getByLabelText("Message Tantra"), "Trim 3 seconds off the demo{Enter}");
    await userEvent.click(await screen.findByRole("button", { name: "Apply" }));
    await screen.findByText("Done: Trim 3 s from the end of Demo (15 s -> 12 s).");
    await userEvent.click(screen.getByRole("button", { name: "History" }));
    const undo = await screen.findByRole("button", { name: "Undo: Trim Demo" });
    await userEvent.click(undo);
    await screen.findByRole("button", { name: "Apply" });
    expect((screen.getByRole("button", { name: "Undo: Trim Demo" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.getByText("Answer the plan waiting below first.")).toBeDefined();
  });
});

describe("accessibility", () => {
  it("returns keyboard focus to the message box after Apply", async () => {
    mount({ mode: "copilot", replies: { understand: [understanding(demoRef)], plan: [trimPlan] } });
    await userEvent.type(screen.getByLabelText("Message Tantra"), "Trim 3 seconds off the demo{Enter}");
    const apply = await screen.findByRole("button", { name: "Apply" });
    apply.focus();
    await userEvent.keyboard("{Enter}");
    await screen.findByText("Done: Trim 3 s from the end of Demo (15 s -> 12 s).");
    expect(document.activeElement).toBe(screen.getByLabelText("Message Tantra"));
  });

  it("returns focus after Don't apply too", async () => {
    mount({ mode: "copilot", replies: { understand: [understanding(demoRef)], plan: [trimPlan] } });
    await userEvent.type(screen.getByLabelText("Message Tantra"), "Trim 3 seconds off the demo{Enter}");
    await userEvent.click(await screen.findByRole("button", { name: "Don't apply" }));
    expect(document.activeElement).toBe(screen.getByLabelText("Message Tantra"));
  });

  it("works the mode menu from the keyboard and gives focus back to its button", async () => {
    const { session } = mount({ mode: "copilot", replies: {} });
    const mode = screen.getByRole("button", { name: "Autonomy mode: Copilot" });
    mode.focus();
    await userEvent.keyboard("{Enter}");
    // Opened on the current mode.
    expect(document.activeElement).toBe(screen.getByRole("menuitemradio", { name: "Copilot" }));
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(screen.getByRole("menuitemradio", { name: "Autopilot" }));
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(screen.getByRole("menuitemradio", { name: "Assistant" }));
    await userEvent.keyboard("{End}{Enter}");
    expect(session.getState().mode).toBe("autopilot");
    expect(screen.queryByRole("menu")).toBeNull();
    const now = screen.getByRole("button", { name: "Autonomy mode: Autopilot" });
    expect(document.activeElement).toBe(now);
    expect(document.getElementById(now.getAttribute("aria-describedby")!)?.textContent).toContain(
      "Makes safe changes directly",
    );
    // The arrows open it too; Escape closes it and changes nothing.
    await userEvent.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(screen.getByRole("menuitemradio", { name: "Autopilot" }));
    await userEvent.keyboard("{Home}{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(now);
    expect(session.getState().mode).toBe("autopilot");
  });

  it("enables Send only with something to send", async () => {
    mount({ mode: "copilot", replies: {} });
    const send = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    await userEvent.type(screen.getByLabelText("Message Tantra"), "Hello");
    expect(send.disabled).toBe(false);
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  });

  it("says who wrote each message and names plans by their goal", async () => {
    mount({ mode: "copilot", replies: { understand: [understanding(demoRef)], plan: [trimPlan] } });
    await userEvent.type(screen.getByLabelText("Message Tantra"), "Trim 3 seconds off the demo{Enter}");
    await screen.findByRole("button", { name: "Apply" });
    const log = screen.getByRole("log", { name: "Conversation with Tantra" });
    expect(log.textContent).toContain("You: Trim 3 seconds off the demo");
    expect(log.textContent).toContain("Tantra: ");
    expect(screen.getByRole("region", { name: "Trim Demo" })).toBeDefined();
  });

  it("explains the message box keys and links History to its list", async () => {
    mount({ mode: "copilot", replies: {} });
    const box = screen.getByLabelText("Message Tantra");
    expect(document.getElementById(box.getAttribute("aria-describedby")!)?.textContent).toContain(
      "Enter sends",
    );
    const toggle = screen.getByRole("button", { name: "History" });
    await userEvent.click(toggle);
    expect(document.getElementById(toggle.getAttribute("aria-controls")!)).not.toBeNull();
  });
});

describe("browser behaviour regressions", () => {
  it("survives StrictMode when scrollIntoView returns a Promise (current Chrome/Edge)", async () => {
    // jsdom has no scrollIntoView; real browsers now return a Promise from it. An effect
    // that returned that Promise crashed React on unmount (black screen in the playground).
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function () {
      return Promise.resolve() as unknown as void;
    };
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const sim = new EditorSim({ initial: project(), clock });
      const session = new TantraSession({
        editor: sim,
        model: ScriptedModel.fromQueues({ understand: [understanding(demoRef)], plan: [trimPlan] }),
        registry: createToolRegistry(),
        mode: "autopilot",
        clock,
      });
      const { unmount } = render(
        <StrictMode>
          <TantraPanel session={session} />
        </StrictMode>,
      );
      await userEvent.type(screen.getByLabelText("Message Tantra"), "Trim 3 seconds off the demo{Enter}");
      await screen.findByText(/^Done: Trim 3 s/);
      unmount();
      expect(errors.mock.calls.filter((c) => String(c[0]).includes("must not return anything"))).toEqual([]);
    } finally {
      Element.prototype.scrollIntoView = original;
      errors.mockRestore();
    }
  });
});
