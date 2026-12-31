/**
 * Tools that reach the whole editor (docs/PRODUCTION_V1.md T-02, T-03, T-10): any engine command in
 * the catalog (`catalog.generated.ts`, built from `kalantra-cli commands --json` by
 * scripts/tantra-command-catalog.mjs), each run by the general tool of its action class, so the
 * permission engine judges a delete as a delete and an export as an export. Typed tools
 * (`timeline.trim_clip`…) stay the better choice for common edits: they check their result
 * precisely; these check that the editor accepted the command and that what it reports matches.
 *
 * Only for the real editor (Kalantra's command bus): the simulator cannot run engine commands.
 */
import { z } from "zod";
import { defineTool, type ActionClass, type AnyTool, type Issue } from "@kalantra/tantra-contracts";
import { blocking, check, verdict } from "../common";
import { ENGINE_COMMANDS, type CatalogCommand } from "./catalog.generated";

const byId = new Map(ENGINE_COMMANDS.map((c) => [c.id, c]));

/** The general tool for each action class. */
export const TOOL_FOR_CLASS: Partial<Record<ActionClass, string>> = {
  read: "editor.query",
  reversible_edit: "editor.run_edit",
  destructive_edit: "editor.run_destructive",
  export: "editor.run_export",
  file_write: "editor.run_file_write",
  local_processing: "editor.run_local",
  navigate: "ui.run",
};

export function catalogCommand(id: string): CatalogCommand | undefined {
  return byId.get(id);
}

/** Words that say nothing about which command is meant. */
const STOP_WORDS = new Set(
  "the to a an of on in at and or me my it its this that these those please can could you your is are was be with for from by now then back up so do make let us we i all some any what which how there here selected selection current page".split(
    " ",
  ),
);

/** A word as it is compared: lower case, without a plural s. */
const stem = (w: string) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);

/** The words of a request, without the ones that name no command. */
function queryWords(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w))
    .map(stem);
}

/** The words of a command id (`markers.goToIn` -> markers, go, to, in) or label. */
const words = (text: string) =>
  text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map(stem);

/** Each command's words, and how rare each word is across commands (rare words decide). */
const INDEX = ENGINE_COMMANDS.map((c) => ({
  c,
  id: new Set(words(c.id)),
  label: new Set(words(`${c.label} ${c.menu ?? ""}`)),
  params: new Set(words(c.params.replace(/"[a-z]+\|[^"]*"/g, ""))),
}));
const WEIGHT = (() => {
  const df = new Map<string, number>();
  for (const e of INDEX)
    for (const w of new Set([...e.id, ...e.label, ...e.params])) df.set(w, (df.get(w) ?? 0) + 1);
  const n = INDEX.length;
  return (w: string) => Math.log((n + 1) / ((df.get(w) ?? 0) + 1));
})();

/**
 * Commands matching words of a query, best first: rare words count more than common ones
 * ("lut" more than "clip"), a word of the id counts twice, of the label or menu once, the start
 * of a longer word half. A question ("what…", "list…") ranks read-only commands first.
 * Variants of a command already listed (`markers.add.blue` after `markers.add`) are left out.
 */
export function findCommands(query: string, actionClass?: ActionClass, limit = 20): CatalogCommand[] {
  const asked = [...new Set(queryWords(query))];
  const question =
    /^\s*(what|which|who|how|list|show me|are there|is there|any)\b/i.test(query) ||
    query.trim().endsWith("?");
  const scored: Array<[number, CatalogCommand]> = [];
  for (const { c, id, label, params } of INDEX) {
    if (actionClass && c.actionClass !== actionClass) continue;
    let score = 0;
    for (const w of asked) {
      const weight = WEIGHT(w);
      if (id.has(w)) score += 2 * weight;
      else if (label.has(w)) score += weight;
      else if (params.has(w)) score += 0.5 * weight;
      else if (w.length >= 4 && [...id, ...label].some((x) => x.startsWith(w))) score += 0.5 * weight;
    }
    if (score > 0 && question && c.actionClass === "read") score *= 1.5;
    if (asked.length === 0 || score > 0) scored.push([score, c]);
  }
  scored.sort((a, b) => b[0] - a[0] || a[1].id.length - b[1].id.length || a[1].id.localeCompare(b[1].id));
  const picked: CatalogCommand[] = [];
  for (const [, c] of scored) {
    if (picked.some((p) => c.id.startsWith(`${p.id}.`))) continue;
    picked.push(c);
    if (picked.length >= limit) break;
  }
  return picked;
}

/**
 * Editor commands that may fit a request, for the planner's prompt (TantraSessionOptions
 * .commandHints): the planner can run a command only by its exact id.
 */
export function commandHints(request: string, limit = 12): string | undefined {
  if (queryWords(request).length === 0) return undefined;
  const found = findCommands(request, undefined, limit);
  if (found.length === 0) return undefined;
  return [
    "Editor commands that may fit (use the exact id with the tool shown, parameters as listed; ui.navigate shows pages):",
    ...found.map((c) => `- ${c.id} "${c.label}" ${c.params} -> ${TOOL_FOR_CLASS[c.actionClass]}`),
  ].join("\n");
}

/** Why `command` cannot run through the tool for `actionClass`, if it cannot. */
function wrongCommand(command: string, actionClass: ActionClass): Issue[] {
  const found = byId.get(command);
  if (!found) {
    return [
      blocking(
        "UNKNOWN_COMMAND",
        `${command} is not an editor command Tantra can run. Find one with editor.find_commands.`,
      ),
    ];
  }
  if (found.actionClass !== actionClass) {
    return [
      blocking(
        "WRONG_TOOL",
        `${command} (${found.label}) is ${found.actionClass.replace("_", " ")}: run it with ${TOOL_FOR_CLASS[found.actionClass]}.`,
      ),
    ];
  }
  return [];
}

const params = z
  .record(z.string(), z.unknown())
  .default({})
  .describe(
    "The command's parameters, as editor.find_commands lists them (ids are numbers, times in seconds or ticks).",
  );

const commandId = z
  .string()
  .min(1)
  .max(120)
  .describe("An engine command id from editor.find_commands, e.g. color.setLift.");

function shortParams(p: Record<string, unknown>): string {
  const text = JSON.stringify(p);
  return text === "{}" ? "" : ` ${text.length > 120 ? `${text.slice(0, 117)}...` : text}`;
}

/** Showing something must not change the project. */
function unchanged(changes: { clipsCreated: unknown[]; clipsDeleted: unknown[]; clipsModified: unknown[] }) {
  const n = changes.clipsCreated.length + changes.clipsDeleted.length + changes.clipsModified.length;
  return check("project unchanged", n === 0, 0, n);
}

/** A general tool for one action class: runs a catalogued engine command of that class. */
function runTool(options: {
  name: string;
  actionClass: ActionClass;
  summary: string;
  whenToUse: string;
  whenNotToUse: string;
  example: { request: string; input: Record<string, unknown> };
}): AnyTool {
  const input = z.object({ command: commandId, params });
  return defineTool({
    name: options.name,
    version: "1.0.0",
    owner: "editor",
    category: options.actionClass === "navigate" ? "ui.navigate" : "editor.command",
    summary: options.summary,
    whenToUse: options.whenToUse,
    whenNotToUse: options.whenNotToUse,
    actionClass: options.actionClass,
    input,
    refs: {},
    preconditions: (i) => wrongCommand(i.command, options.actionClass),
    binding: {
      kind: "editor",
      compile: (i) => [{ type: "engine.run", command: i.command, params: i.params }],
    },
    describeEffect: (i) =>
      `${catalogCommand(i.command)?.label ?? i.command} (${i.command})${shortParams(i.params)}.`,
    verify: ({ input: i, changes }) =>
      // The adapter reports success only when the engine accepted the command, and reads back
      // the clips it changed; the executor then checks nothing else changed unreported.
      verdict([
        check("editor accepted the command", true, i.command, i.command),
        ...(options.actionClass === "navigate" ? [unchanged(changes)] : []),
      ]),
    examples: [options.example],
  });
}

export const findCommandsTool = defineTool({
  name: "editor.find_commands",
  version: "1.0.0",
  owner: "tantra",
  category: "project.read",
  summary:
    "Search the editor's commands (colour, effects, audio, captions, markers, export, view…) and their parameters.",
  whenToUse:
    "Before any change no other tool makes: find the command, its parameters and which editor.run_* tool runs it.",
  whenNotToUse: "Trims, splits, moves, deletes, volume, transitions, titles: use the timeline.* tools.",
  actionClass: "read",
  input: z.object({
    query: z
      .string()
      .max(200)
      .describe("What to do, in a few words: 'lumetri exposure', 'add marker', 'export h264'."),
    actionClass: z
      .enum([
        "read",
        "navigate",
        "reversible_edit",
        "destructive_edit",
        "local_processing",
        "file_write",
        "export",
      ])
      .optional()
      .describe("Only commands of this class."),
  }),
  refs: {},
  binding: {
    kind: "read",
    run: (i) =>
      findCommands(i.query, i.actionClass).map((c) => ({
        command: c.id,
        label: c.label,
        params: c.params,
        runWith: TOOL_FOR_CLASS[c.actionClass],
        ...(c.menu ? { menu: c.menu } : {}),
      })),
  },
  describeEffect: (i) => `Looked for editor commands: ${i.query}.`,
  examples: [{ request: "Which command sets the clip's exposure?", input: { query: "lumetri exposure" } }],
});

export const queryEditorTool = defineTool({
  name: "editor.query",
  version: "1.0.0",
  owner: "editor",
  category: "project.read",
  summary: "Run a read-only editor command (inspect, list, find) and get its answer.",
  whenToUse:
    "Questions the project overview cannot answer: an effect's settings, markers, captions, export presets.",
  whenNotToUse: "Anything that changes the project: the editor.run_* tools.",
  actionClass: "read",
  input: z.object({ command: commandId, params }),
  refs: {},
  preconditions: (i) => wrongCommand(i.command, "read"),
  binding: {
    kind: "read",
    run: async (i, ctx) => {
      if (!ctx.query) return { error: "This editor does not answer commands to Tantra." };
      return ctx.query(i.command, i.params);
    },
  },
  describeEffect: (i) => `Read ${catalogCommand(i.command)?.label ?? i.command}.`,
  examples: [
    { request: "What captions are on the sequence?", input: { command: "captions.list", params: {} } },
  ],
});

export const runEditTool = runTool({
  name: "editor.run_edit",
  actionClass: "reversible_edit",
  summary:
    "Run an editor command that changes the project and can be undone (colour, effects, audio, markers, captions…).",
  whenToUse: "A change no typed tool makes, found with editor.find_commands (runWith: editor.run_edit).",
  whenNotToUse:
    "Trims, splits, moves, deletes, volume, transitions, titles: the timeline.* tools. Commands of another class: their own tool.",
  example: {
    request: "Add a marker at the playhead.",
    input: { command: "markers.add", params: { target: "program", name: "Here" } },
  },
});

export const runDestructiveTool = runTool({
  name: "editor.run_destructive",
  actionClass: "destructive_edit",
  summary:
    "Run an editor command that removes or replaces something, or cannot be undone through history (always asked for).",
  whenToUse:
    "A removal or replacement no typed tool makes, found with editor.find_commands (runWith: editor.run_destructive).",
  whenNotToUse: "Deleting clips: timeline.delete_clips.",
  example: {
    request: "Remove all markers.",
    input: { command: "markers.clearAll", params: { target: "program" } },
  },
});

export const runExportTool = runTool({
  name: "editor.run_export",
  actionClass: "export",
  summary: "Queue or start an export or render.",
  whenToUse: "'Export the cut as H.264', 'render the queue' (find the command and preset first).",
  whenNotToUse: "Saving the project file: editor.run_file_write.",
  example: { request: "Start the export queue.", input: { command: "export.queue.start", params: {} } },
});

export const runFileWriteTool = runTool({
  name: "editor.run_file_write",
  actionClass: "file_write",
  summary: "Save the project or write a file (captions, markers, a preset).",
  whenToUse: "'Save the project', 'export the captions as SRT'.",
  whenNotToUse: "Rendering video: editor.run_export.",
  example: { request: "Save the project.", input: { command: "file.save", params: {} } },
});

export const runLocalTool = runTool({
  name: "editor.run_local",
  actionClass: "local_processing",
  summary: "Run processing on this computer (waveforms, speech models, local analysis): no cost.",
  whenToUse: "'Download the speech model', 'draw the waveforms'.",
  whenNotToUse: "Paid cloud processing: media.* tools.",
  example: {
    request: "Download the speech model.",
    input: { command: "transcript.downloadModel", params: {} },
  },
});

export const runUiTool = runTool({
  name: "ui.run",
  actionClass: "navigate",
  summary:
    "Change what the editor shows without changing the project: playhead, playback, view, source monitor.",
  whenToUse:
    "'Go to 1:20', 'play', 'open this clip in the source monitor', 'zoom the timeline in'. Allowed in every autonomy mode, Assistant included: the project is not changed.",
  whenNotToUse: "Pages and tabs: ui.navigate.",
  example: { request: "Move the playhead to the start.", input: { command: "playhead.start", params: {} } },
});

/** The editor's pages, as the engine's kalantra.ui.navigate takes them. */
export const PAGES = [
  "Home",
  "Project",
  "Media",
  "Review",
  "Edit",
  "Effects",
  "Color",
  "Audio",
  "Vfx",
  "Motion",
  "Script",
  "Generative",
  "Captions",
  "Collab",
  "Export",
  "Settings",
] as const;

export const navigateTool = defineTool({
  name: "ui.navigate",
  version: "1.0.0",
  owner: "editor",
  category: "ui.navigate",
  summary:
    "Show a page of the editor (Edit, Color, Audio, Captions, Review, Collab, Export, Settings…), optionally a tab.",
  whenToUse:
    "'Go to the Color page', 'open Settings', 'show the Review page', and before asking the user to look at something. Allowed in every autonomy mode, Assistant included: it changes what is shown, not the project.",
  whenNotToUse: "Playhead, playback or zoom: ui.run.",
  actionClass: "navigate",
  input: z.object({
    page: z
      .enum(PAGES)
      .describe(
        "Media is the media library, Collab the team page, Export delivery, Generative AI generation.",
      ),
    tab: z
      .string()
      .max(40)
      .optional()
      .describe("A tab on that page, e.g. curves, wheels, eq, masks, tracker."),
  }),
  refs: {},
  binding: {
    kind: "editor",
    compile: (i) => [
      {
        type: "engine.run",
        command: "kalantra.ui.navigate",
        params: { page: i.page, ...(i.tab ? { tab: i.tab } : {}) },
      },
    ],
  },
  describeEffect: (i) => `Show the ${i.page} page${i.tab ? ` (${i.tab})` : ""}.`,
  verify: ({ changes }) => verdict([unchanged(changes)]),
  examples: [{ request: "Take me to the colour page.", input: { page: "Color" } }],
});

/** The general tools, for the real editor only (not the simulator: evals keep their prompts). */
export const EDITOR_REACH_TOOLS: readonly AnyTool[] = [
  findCommandsTool,
  queryEditorTool,
  runEditTool,
  runDestructiveTool,
  runExportTool,
  runFileWriteTool,
  runLocalTool,
  runUiTool,
  navigateTool,
];
