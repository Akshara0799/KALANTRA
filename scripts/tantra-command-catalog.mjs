#!/usr/bin/env node
// Builds Tantra's catalog of engine commands and the coverage map (docs/PRODUCTION_V1.md T-01, T-10).
//
//   node scripts/tantra-command-catalog.mjs [commands.json]
//
// Input: `kalantra-cli commands --json` (run it when no file is given). Output:
// - packages/tantra-tools/src/editor/catalog.generated.ts: every command Tantra may run, with its
//   action class (what the permission engine judges it as);
// - docs/tantra/COVERAGE.md: every command, its class, and how Tantra reaches it.
//
// The class comes from the engine's own flags and the command's id, by the rules below (checked in
// order). When a command lands in the wrong class, add it to OVERRIDES with a reason; never loosen
// a rule to fix one command.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function loadCommands(file) {
  if (file) return JSON.parse(readFileSync(file, "utf8"));
  const exe = ["target/debug/kalantra-cli.exe", "target/debug/kalantra-cli", "target/release/kalantra-cli"]
    .map((p) => join(root, p))
    .find((p) => existsSync(p));
  if (!exe) throw new Error("Build kalantra-cli first (cargo build -p kalantra-cli), or pass commands.json.");
  return JSON.parse(execFileSync(exe, ["commands", "--json"], { encoding: "utf8", maxBuffer: 64 << 20 }));
}

/** Never run by Tantra's general tools (they break its transaction, replace the project, or change who drives the editor). */
const DENIED = [
  // Keep in step with ENGINE_RUN_DENIED in packages/tantra-editor-kalantra/src/compile.ts.
  [/^history\./, "Tantra keeps its own history (one undo step per plan)"],
  [/^edit\.(undo|redo)$/, "would undo the user's own edits; Tantra undoes its own plans with its undo tool"],
  [/^app\./, "the application itself"],
  [
    /^file\.(open|openDemoProject|newProject|close|closeProject|revert|quit|recent)/,
    "replaces or closes the project under the running plan",
  ],
  [/^(prefs|settings)\./, "preferences, including who may drive the editor"],
  [/^(control|automation|agent|command)\./, "the editor's own automation"],
  [/^shortcuts\./, "keyboard shortcuts are the user's settings"],
  [/^kalantra\.studio\./, "the Kalantra Studio link (kept by the app)"],
  [/^(perf|events)\./, "diagnostics"],
];

/** Commands with a known class, and why (checked before the rules). */
const OVERRIDES = {
  "kalantra.ui.navigate": ["navigate", "shows a page or tab"],
  "kalantra.gen.generate": ["local_processing", "draws a labelled placeholder on this computer"],
  "source.open": ["navigate", "opens a clip in the Source monitor"],
  "file.autoSaveStatus": ["read", "reads only"],
  "file.mediaProperties": ["read", "reads only"],
  "labels.presets": ["read", "reads only"],
  "lumetri.presetThumbnails": ["read", "reads only"],
  "graphics.template.thumbnail": ["read", "reads only"],
  "project.recoveryVersions": ["read", "reads only"],
  "project.recoverySequences": ["read", "reads only"],
  "kalantra.snapshot.compare": ["read", "reads only"],
  "kalantra.project.verify": ["read", "reads only"],
  "clip.audioPeak": ["read", "reads only"],
  "file.reveal": ["navigate", "shows the file in the system file browser"],
  "multicam.grid": ["navigate", "shows the multicam grid"],
  "trim.monitor": ["navigate", "shows the trim monitor"],
  "timeline.slipPreview": ["navigate", "shows a slip preview"],
  "clip.generateAudioWaveform": ["local_processing", "draws the waveform on this computer"],
  "presets.scan": ["local_processing", "scans for presets on this computer"],
};

/** Typed Tantra tools that already cover a command (they check their own result precisely). */
const TYPED = {
  "clip.trim": "timeline.trim_clip",
  "timeline.trim": "timeline.trim_clip",
  "clip.split": "timeline.split_clip",
  "timeline.razor": "timeline.split_clip",
  "clip.move": "timeline.move_clip",
  "timeline.move": "timeline.move_clip",
  "clip.delete": "timeline.delete_clips",
  "timeline.delete": "timeline.delete_clips",
  "clip.audioGain": "timeline.set_clip_volume",
  "clip.enable": "timeline.set_clip_volume",
  "timeline.place": "timeline.add_asset",
  "clip.insert": "timeline.add_asset",
  "sequence.applyVideoTransition": "timeline.apply_transition",
  "sequence.applyAudioTransition": "timeline.apply_transition",
  "transition.apply": "timeline.apply_transition",
  "graphics.newText": "timeline.add_title",
  "title.add": "timeline.add_title",
  "project.inspect": "project.summary",
  "sequence.inspect": "project.summary",
  "kalantra.ui.navigate": "ui.navigate",
};

const DESTRUCTIVE =
  /(delete|remove|clear|ripple|replace|lift|extract|purge|reset|offline|overwrite|razor|discard|unlink|flatten|consolidate|trash|wipe|cut$|cutClips)/i;
const READ =
  /(inspect|list|get|status|info|find|search|describe|summary|probe|query|stats|count|has|preview|detect|measure|suggest|validate|check)[A-Z]?\w*$/;
const NAVIGATE =
  /^(playhead|view|window|workspace|source|home|help|mediaBrowser|scopes|jobs|labels\.show|zoom)\b/;

function classify(c) {
  const id = c.id;
  for (const [re, why] of DENIED) if (re.test(id)) return { actionClass: "denied", why };
  if (OVERRIDES[id]) return { actionClass: OVERRIDES[id][0], why: OVERRIDES[id][1] };
  const last = id.split(".").slice(1).join(".");
  // Plain reads that are not journalled, before the export rule (export.presets.list…).
  if (!c.journal && (READ.test(last) || /^(Inspect|List|Get|Find|Show) /.test(c.label ?? "")))
    return { actionClass: "read", why: "reads only" };
  // Writing files and exports next: many are journalled, and they must be asked for as what they are.
  if (/^export\./.test(id) || /render/i.test(last))
    return { actionClass: "export", why: "renders or exports" };
  if (/^file\.(save|export)/.test(id) || /^(export|save|write)/i.test(last))
    return { actionClass: "file_write", why: "writes a file" };
  // `journal` means "recorded for macros", not "changes the project": the playhead, "go to" and
  // selection are journalled too. Multicam camera selection is left an edit (it can cut).
  if (
    /^playhead\./.test(id) ||
    id === "source.setPlayhead" ||
    /^(goTo|goto|goNext|goPrev)/.test(last.split(".").pop())
  )
    return { actionClass: "navigate", why: "moves the playhead" };
  if (!/^multicam\./.test(id) && /^(select|deselect)/.test(last.split(".").pop()))
    return { actionClass: "navigate", why: "changes the selection, not the project" };
  if (c.journal) {
    // "Preset" is not "reset".
    return DESTRUCTIVE.test(last.replace(/Preset/g, ""))
      ? { actionClass: "destructive_edit", why: "changes the project and removes or replaces something" }
      : { actionClass: "reversible_edit", why: "changes the project (one undo step)" };
  }
  if (READ.test(last) || /^(Inspect|List|Get|Find|Show) /.test(c.label ?? ""))
    return { actionClass: "read", why: "reads only" };
  if (NAVIGATE.test(id))
    return { actionClass: "navigate", why: "changes what the editor shows, not the project" };
  if (
    /^(tts|transcript|media|mediaCache)\./.test(id) ||
    /(analy[sz]e|transcribe|proxy|proxies|cache|index)/i.test(last)
  ) {
    return { actionClass: "local_processing", why: "works on this computer (no cost)" };
  }
  // Not journalled and none of the above: it may change things history cannot take back, so it asks.
  return { actionClass: "destructive_edit", why: "not undoable through history, so it always asks" };
}

const GENERAL_TOOL = {
  read: "editor.query",
  reversible_edit: "editor.run_edit",
  destructive_edit: "editor.run_destructive",
  export: "editor.run_export",
  file_write: "editor.run_file_write",
  local_processing: "editor.run_local",
  navigate: "ui.run",
};

const commands = loadCommands(process.argv[2]).sort((a, b) => a.id.localeCompare(b.id));
if (!commands.length || commands[0].journal === undefined) {
  throw new Error(
    "The command list has no `journal` flags: rebuild kalantra-cli (command.list reports them since 30 Dec 2026).",
  );
}
const rows = commands.map((c) => {
  const { actionClass, why } = classify(c);
  return {
    id: c.id,
    label: c.label ?? c.id,
    params: c.params ?? "{}",
    menu: (c.menu ?? []).join(" > "),
    journal: !!c.journal,
    actionClass,
    why,
    typed: TYPED[c.id],
    general: GENERAL_TOOL[actionClass],
  };
});

// --- catalog.generated.ts ---
const catalog = rows
  .filter((r) => r.actionClass !== "denied")
  .map((r) => ({
    id: r.id,
    label: r.label,
    params: r.params,
    actionClass: r.actionClass,
    ...(r.menu ? { menu: r.menu } : {}),
  }));
const ts = `// Generated by scripts/tantra-command-catalog.mjs from \`kalantra-cli commands --json\`. Do not edit:
// change the rules or OVERRIDES there and run it again.
import type { ActionClass } from "@kalantra/tantra-contracts";

export interface CatalogCommand {
  /** Engine command id. */
  id: string;
  label: string;
  /** The engine's parameter summary, e.g. \`{"item":id,"time":ticks|time?}\`. */
  params: string;
  /** What the permission engine judges running it as. */
  actionClass: ActionClass;
  /** Where it is in the menus, when it is. */
  menu?: string;
}

/** Every engine command Tantra's general tools may run (${catalog.length} of ${rows.length}). */
export const ENGINE_COMMANDS: readonly CatalogCommand[] = ${JSON.stringify(catalog, null, 2)};
`;
writeFileSync(join(root, "packages/tantra-tools/src/editor/catalog.generated.ts"), ts);

// --- COVERAGE.md ---
const count = (pred) => rows.filter(pred).length;
const classes = [
  "read",
  "navigate",
  "reversible_edit",
  "destructive_edit",
  "local_processing",
  "file_write",
  "export",
  "denied",
];
const prefixes = [...new Set(rows.map((r) => r.id.split(".")[0]))].sort();
const esc = (s) => String(s).replace(/\|/g, "\\|");
let md = `# Tantra's coverage of the editor

> Generated by \`scripts/tantra-command-catalog.mjs\` from \`kalantra-cli commands --json\` (${rows.length} engine commands). Do not edit by hand: change the rules or OVERRIDES in the script and run it again. Part of [docs/PRODUCTION_V1.md](../PRODUCTION_V1.md) (T-01, T-10).

Every engine command, the action class the permission engine judges it as, and how Tantra reaches it:

- a **typed tool**, which knows the command's meaning and checks its result precisely (\`timeline.trim_clip\`…);
- a **general tool** for its class (\`editor.run_edit\`, \`editor.run_destructive\`, \`editor.run_export\`, \`editor.run_file_write\`, \`editor.run_local\`, \`ui.run\`, \`editor.query\`). Tantra finds commands with \`editor.find_commands\`; the general tool refuses a command of another class. It checks that the editor accepted the command and that what it reports (clips created, changed, deleted) matches, but it cannot judge every effect: a typed tool is better for anything common;
- **denied**: never run by Tantra (the reason is given).

Studio actions (Kalantra Studio, not engine commands) are listed at the end.

## Summary

| Class | Commands | With a typed tool |
| --- | --- | --- |
${classes.map((k) => `| ${k} | ${count((r) => r.actionClass === k)} | ${count((r) => r.actionClass === k && r.typed)} |`).join("\n")}
| **all** | **${rows.length}** | **${count((r) => r.typed)}** |

| Area (id prefix) | Commands | Denied | Typed tool |
| --- | --- | --- | --- |
${prefixes.map((p) => `| \`${p}\` | ${count((r) => r.id.startsWith(p + "."))} | ${count((r) => r.id.startsWith(p + ".") && r.actionClass === "denied")} | ${count((r) => r.id.startsWith(p + ".") && r.typed)} |`).join("\n")}

## Studio actions (Kalantra Studio)

| Action | Tool | Class |
| --- | --- | --- |
| List, create, revoke review links | \`studio.list_review_links\`, \`studio.create_review_link\`, \`studio.revoke_review_link\` | read, share, share |
| Read and resolve reviewers' comments | \`studio.list_review_comments\`, \`studio.resolve_review_comment\` | read, reversible_edit |
| Team: list, invite, change role, remove | \`studio.list_members\`, \`studio.invite_member\`, \`studio.set_member_role\`, \`studio.remove_member\` | read, share, share, share |
| Revisions and projects shared with me | \`studio.list_revisions\`, \`studio.list_shared_projects\` | read, read |
| Media library: list, remove a file | \`studio.list_library\`, \`studio.remove_library_file\` | read, destructive_edit |
| AI policy: read, change | \`studio.get_ai_policy\`, \`studio.set_ai_policy\` | read, account |
| Alerts: list, acknowledge | \`studio.list_alerts\`, \`studio.acknowledge_alert\` | read, account |
| Save a revision, send a clip, send the review copy (run by the app: they move files) | \`studio.save_revision\`, \`studio.send_clip\`, \`studio.send_review_copy\` | share, share, share |
| Bring a library file into the bin (downloaded, then imported) | \`studio.add_library_file_to_bin\` | reversible_edit |
| Take or release the editing lock | \`studio.set_editing_lock\` | share |
| Open a revision; fetch and relink missing media | not offered: opening replaces the project under the running plan; relinking is the Media page's guided steps | |

## Every command

| Command | Label | Class | Typed tool | Why |
| --- | --- | --- | --- | --- |
${rows.map((r) => `| \`${r.id}\` | ${esc(r.label)} | ${r.actionClass} | ${r.typed ? `\`${r.typed}\`` : ""} | ${esc(r.why)} |`).join("\n")}
`;
writeFileSync(join(root, "docs/tantra/COVERAGE.md"), md);
console.log(
  `catalog: ${catalog.length} commands (${rows.length - catalog.length} denied); coverage: docs/tantra/COVERAGE.md`,
);
for (const k of classes) console.log(`  ${k}: ${count((r) => r.actionClass === k)}`);
