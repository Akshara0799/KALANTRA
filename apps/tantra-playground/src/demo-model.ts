/**
 * Offline DEMO model: a scripted stand-in for the AI, so the playground UI can be
 * tried without an API key. It understands a few fixed phrasings only and is
 * labelled as a demo in the UI. Real behaviour comes from the gateway.
 *
 * It reads the same context and requests the real model gets, and answers in the
 * same structured formats, so everything after the model (resolution, validation,
 * permissions, execution, verification, reporting) is the real Tantra.
 */
import type { ModelRequest } from "@kalantra/tantra-contracts";
import { ScriptedModel, type ScriptedReply } from "@kalantra/tantra-model-client";

interface Labelled {
  handle: string;
  label: string;
}

const lastUser = (r: ModelRequest) => [...r.messages].reverse().find((m) => m.role === "user")?.content ?? "";

const NUMBER_WORDS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
};

/**
 * The request as the demo matches it: lower case, spelled-out numbers as digits
 * ("twenty five" -> 25, "half a second" -> 0.5), no punctuation. Spoken requests
 * arrive transcribed, with numbers in words.
 */
export function normalizeRequest(text: string): string {
  return text
    .toLowerCase()
    .replace(/\bhalf an? (second|sec)\b/g, "0.5 second")
    .replace(
      /\b(twenty|thirty|forty|fifty)[ -](one|two|three|four|five|six|seven|eight|nine)\b/g,
      (_, t: string, u: string) => String(NUMBER_WORDS[t]! + NUMBER_WORDS[u]!),
    )
    .replace(
      /\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty)\b/g,
      (w) => String(NUMBER_WORDS[w]),
    )
    .replace(/\bpercent\b/g, "%")
    .replace(/(\d)\s+%/g, "$1%")
    .replace(/[?!,;:]/g, " ")
    .replace(/\.(?!\d)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const request = (r: ModelRequest) => normalizeRequest(lastUser(r).split("\n\n")[0]!);

/** The project as a whole ("this project", "this video"), never one clip. */
const WHOLE_PROJECT = /\b(this|the|my|our|whole|entire) (project|video|sequence|timeline|edit)\b/;

function clips(context: string): Labelled[] {
  return [...context.matchAll(/^\s+(C\d+) [\d.]+-[\d.]+ s label="([^"]*)"/gm)].map((m) => ({
    handle: m[1]!,
    label: m[2]!,
  }));
}

function tracks(context: string): Labelled[] {
  return [...context.matchAll(/^(T\d+) "([^"]*)" \((audio|video)/gm)].map((m) => ({
    handle: m[1]!,
    label: m[2]!,
  }));
}

function sequenceSeconds(context: string): number {
  return Number(/duration ([\d.]+) s\./.exec(context)?.[1] ?? 30);
}

/** Facts line the planner gets: "the demo" = C2 */
function resolvedHandle(r: ModelRequest): string | undefined {
  return /= (C\d+)/.exec(lastUser(r))?.[1];
}

function understand(r: ModelRequest): ScriptedReply {
  const text = request(r);
  const context = r.context ?? "";
  const kind = /\b(undo|revert)\b/.test(text)
    ? "undo"
    : /^((can|could) you )?(what|how|why|which|is|are|when|explain|describe|summari[sz]e|tell me)\b/.test(
          text,
        )
      ? "question"
      : "edit";
  const references: unknown[] = [];
  const deictic = text.replace(WHOLE_PROJECT, " ");
  if (kind === "question") {
    // Questions about the project need no clip.
  } else if (/\b(this|selected|these)\b/.test(deictic)) {
    references.push({
      text: "the selected clip",
      kind: "clip",
      form: "deictic",
      plural: /\bthese\b/.test(text),
      candidates: [],
    });
  } else if (/\b(it|that)\b/.test(text)) {
    references.push({ text: "it", kind: "clip", form: "pronoun", plural: false, candidates: [] });
  } else {
    const named = clips(context).filter((c) => text.includes(c.label.toLowerCase().split(" ")[0]!));
    if (named.length > 0) {
      const word = named[0]!.label.toLowerCase().split(" ")[0]!;
      references.push({
        text: `the ${word}`,
        kind: "clip",
        form: "named",
        plural: false,
        candidates: named.map((c) => c.handle),
      });
    }
  }
  const intents = /music/.test(text)
    ? ["music_generation"]
    : /image|picture/.test(text)
      ? ["image_generation"]
      : ["timeline_edit"];
  return { object: { kind, intents, references, summary: text } };
}

const plan = (
  goal: string,
  steps: Array<{ tool: string; input: Record<string, unknown> }>,
): ScriptedReply => ({
  object: {
    kind: "plan",
    goal,
    steps: steps.map((s, i) => ({
      id: `s${i + 1}`,
      tool: s.tool,
      inputJson: JSON.stringify(s.input),
      origin: "user",
    })),
    question: "",
    reason: "none",
    candidates: [],
    answer: "",
  },
});

const notUnderstood = (): ScriptedReply => ({
  object: {
    kind: "answer",
    goal: "",
    steps: [],
    question: "",
    reason: "none",
    candidates: [],
    answer:
      'Demo mode understands only a few phrasings, e.g. "trim 2 seconds off the end of the demo", "set the music to 30%", "split the intro at 4 seconds", "fade out the demo", "generate background music and put it on A1". For anything else choose "AI model via gateway" in the Model menu.',
  },
});

function planFor(r: ModelRequest): ScriptedReply {
  const text = request(r);
  const context = r.context ?? "";
  const clip = resolvedHandle(r);
  const seconds = Number(/(\d+(?:\.\d+)?)\s*(?:s|sec|second)/.exec(text)?.[1] ?? NaN);
  const percent = Number(/(\d+)\s*%/.exec(text)?.[1] ?? NaN);

  if (/music/.test(text)) {
    const audioTrack = tracks(context).find((t) => /a\d/i.test(t.label))?.handle;
    const steps: Array<{ tool: string; input: Record<string, unknown> }> = [
      {
        tool: "media.generate_music",
        input: {
          prompt: "Calm, warm background music",
          durationSec: Math.min(300, Math.max(5, sequenceSeconds(context))),
          mood: "calm",
        },
      },
    ];
    if (/put|place|add/.test(text) && audioTrack) {
      steps.push({
        tool: "timeline.add_asset",
        input: {
          asset: "@s1.asset",
          track: audioTrack,
          startSec: sequenceSeconds(context),
          onOverlap: "reject",
        },
      });
    }
    return plan("Background music", steps);
  }
  if (!clip) return notUnderstood();
  if (/trim|cut|shave|remove/.test(text) && Number.isFinite(seconds)) {
    const fromStart = /start|beginning|first/.test(text);
    return plan("Trim", [
      { tool: "timeline.trim_clip", input: { clip, [fromStart ? "trimStartSec" : "trimEndSec"]: seconds } },
    ]);
  }
  if (/split/.test(text) && Number.isFinite(seconds)) {
    return plan("Split", [{ tool: "timeline.split_clip", input: { clip, atSec: seconds } }]);
  }
  if (/(volume|lower|louder|quieter|set)/.test(text) && Number.isFinite(percent)) {
    return plan("Volume", [{ tool: "timeline.set_clip_volume", input: { clip, volumePercent: percent } }]);
  }
  if (/fade out/.test(text)) {
    return plan("Fade out", [
      { tool: "timeline.apply_transition", input: { clip, edge: "out", type: "fade_out" } },
    ]);
  }
  if (/delete/.test(text))
    return plan("Delete", [{ tool: "timeline.delete_clips", input: { clips: [clip] } }]);
  return notUnderstood();
}

/** For tests: the demo's understanding and plan replies. */
export const demoReplies = {
  understand: (r: ModelRequest) => understand(r),
  plan: (r: ModelRequest) => planFor(r),
};

export function createDemoModel(): ScriptedModel {
  return new ScriptedModel((r) => {
    switch (r.route) {
      case "understand":
        return understand(r);
      case "plan":
        return planFor(r);
      default:
        return {
          text: 'Demo mode cannot answer questions. Choose "AI model via gateway" in the Model menu (run pnpm gateway) for real answers.',
        };
    }
  });
}
