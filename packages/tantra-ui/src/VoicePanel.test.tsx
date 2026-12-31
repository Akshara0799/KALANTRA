// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, configure, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ProjectSnapshotSchema, findClip, type ProjectSnapshot } from "@kalantra/tantra-contracts";
import { TantraSession } from "@kalantra/tantra-core";
import { EditorSim } from "@kalantra/tantra-editor-sim";
import { ScriptedModel } from "@kalantra/tantra-model-client";
import { createToolRegistry } from "@kalantra/tantra-tools";
import { SpeechInput, SpeechOutput, VoiceController, silentEarcons } from "@kalantra/tantra-voice";
import { TantraPanel } from "./components/TantraPanel";

configure({ asyncUtilTimeout: 5000 });
afterEach(cleanup);

const clock = { now: () => 0, isoNow: () => "2026-12-14T00:00:00.000Z" };

function project(): ProjectSnapshot {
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
      durationFrames: 450,
      tracks: [
        {
          id: "v1",
          name: "V1",
          kind: "video",
          index: 0,
          clips: [{ id: "demo", label: "Demo", assetId: "a2", startFrame: 0, durationFrames: 450 }],
        },
      ],
    },
    assets: [
      {
        id: "a2",
        name: "demo.mp4",
        mediaType: "video",
        origin: "imported",
        duration: { value: 900, rate: { num: 30, den: 1 } },
      },
    ],
    selection: { clipIds: [] },
    playheadFrame: 0,
    capabilities: {
      tools: createToolRegistry()
        .list()
        .map((t) => t.name),
    },
  });
}

/** A microphone the test speaks into. */
class FakeInput extends SpeechInput {
  readonly engine = "browser" as const;
  readonly supported = true;
  constructor() {
    super(1300);
  }
  start() {
    this.listening = true;
    this.emit("state", { state: "listening" });
  }
  stop() {
    this.listening = false;
    this.emit("state", { state: "idle" });
  }
  cancel() {
    this.stop();
  }
  hear(text: string) {
    this.emit("partial", { text });
  }
  say(text: string) {
    this.stop();
    this.emit("turn", { text });
  }
}

/** A speaker that records what it was asked to say. */
class FakeOutput extends SpeechOutput {
  readonly engine = "gateway" as const;
  readonly supported = true;
  spoken: string[] = [];
  async speak(text: string) {
    this.spoken.push(text);
  }
  stop() {}
  voices() {
    return [{ id: "v1", name: "George", language: "british" }];
  }
}

function mount() {
  const sim = new EditorSim({ initial: project(), clock });
  const session = new TantraSession({
    editor: sim,
    model: ScriptedModel.fromQueues({
      understand: [
        {
          object: {
            kind: "edit",
            intents: ["timeline_edit"],
            references: [
              { text: "the demo", kind: "clip", form: "named", plural: false, candidates: ["C1"] },
            ],
            summary: "trim",
          },
        },
      ],
      plan: [
        {
          object: {
            kind: "plan",
            goal: "Trim Demo",
            steps: [
              {
                id: "s1",
                tool: "timeline.trim_clip",
                inputJson: '{"clip":"C1","trimEndSec":3}',
                origin: "user",
              },
            ],
            question: "",
            reason: "none",
            candidates: [],
            answer: "",
          },
        },
      ],
    }),
    registry: createToolRegistry(),
    mode: "copilot",
    clock,
  });
  const input = new FakeInput();
  const output = new FakeOutput();
  const voice = new VoiceController({ session, input, output, earcons: silentEarcons });
  render(<TantraPanel session={session} voice={voice} />);
  return { sim, session, input, output, voice };
}

describe("TantraPanel with voice", () => {
  it("has no mic without a voice controller", () => {
    const sim = new EditorSim({ initial: project(), clock });
    const session = new TantraSession({
      editor: sim,
      model: ScriptedModel.fromQueues({}),
      registry: createToolRegistry(),
      mode: "copilot",
      clock,
    });
    render(<TantraPanel session={session} />);
    expect(screen.queryByRole("button", { name: /Speak to Tantra/ })).toBeNull();
    expect(screen.queryByText("Voice settings")).toBeNull();
  });

  it("listens on the mic, shows the live caption, and runs a spoken edit through the session", async () => {
    const { sim, input, output } = mount();
    await userEvent.click(screen.getByRole("button", { name: "Speak to Tantra" }));
    expect(input.listening).toBe(true);
    act(() => input.hear("trim three seconds"));
    expect(screen.getByText("trim three seconds")).toBeDefined();

    act(() => input.say("Trim 3 seconds off the demo."));
    // The plan card appears in the chat, and the short spoken line is read aloud.
    await screen.findByRole("button", { name: "Apply" });
    expect(output.spoken).toEqual([
      "Here's the plan: Trim 3 s from the end of Demo (15 s -> 12 s). Say apply or cancel.",
    ]);

    // "Apply" by voice goes to the session like typed text.
    act(() => input.say("Apply."));
    await screen.findByText("Done: Trim 3 s from the end of Demo (15 s -> 12 s).");
    expect(findClip(await sim.getSnapshot(), "demo")?.clip.durationFrames).toBe(360);
    expect(output.spoken.at(-1)).toBe("Done: Trim 3 s from the end of Demo (15 s -> 12 s).");
  });

  it("toggles the mic with the space bar, but not while typing", async () => {
    const { input } = mount();
    fireEvent.keyDown(document.body, { code: "Space", key: " " });
    expect(input.listening).toBe(true);
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(input.listening).toBe(false);
    fireEvent.keyDown(screen.getByLabelText("Message Tantra"), { code: "Space", key: " " });
    expect(input.listening).toBe(false);
  });

  it("leaves Space to the editor when the editor has focus (play/pause)", () => {
    const { input } = mount();
    const canvas = document.createElement("canvas");
    canvas.tabIndex = 0;
    document.body.appendChild(canvas);
    try {
      fireEvent.keyDown(canvas, { code: "Space", key: " " });
      expect(input.listening).toBe(false);
    } finally {
      canvas.remove();
    }
  });

  it("changes voice settings from the menu", async () => {
    const { voice } = mount();
    await userEvent.click(screen.getByText("Voice settings"));
    await userEvent.click(screen.getByLabelText("Speak replies"));
    expect(voice.getState().settings.speakReplies).toBe(false);
    await userEvent.selectOptions(screen.getByRole("combobox"), "v1");
    expect(voice.getState().settings.voiceId).toBe("v1");
    expect(screen.getByText(/Listening: browser · Voice: gateway voice/)).toBeDefined();
  });
});
