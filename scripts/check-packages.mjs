#!/usr/bin/env node
/**
 * Proves the built packages work for someone outside this monorepo (audit DEP-05):
 *
 * 1. builds them (scripts/build-packages.mjs);
 * 2. packs each with `pnpm pack`, as it would be published (publishConfig: dist/);
 * 3. installs the tarballs into a throwaway project (npm dependencies such as
 *    zod and hono come from the registry; no workspace links);
 * 4. runs a real edit through them in plain Node, no TypeScript tooling:
 *    contracts, core, tools, the simulated editor and a scripted model;
 *    imports the UI, voice, media client, media engine, conformance and gateway packages,
 *    and asks the gateway for /health;
 * 5. type-checks a consumer file against the shipped declarations with
 *    `moduleResolution: "nodenext"`, the strictest setting plain Node users have.
 *
 * Usage: pnpm check:packages [--keep]   (--keep leaves the temp project for inspection)
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { TARGETS } from "./build-packages.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const keep = process.argv.includes("--keep");
const shell = process.platform === "win32";
const run = (cmd, args, cwd) =>
  execFileSync(cmd, args, { cwd, stdio: ["ignore", "pipe", "inherit"], shell, encoding: "utf8" });

const work = mkdtempSync(join(tmpdir(), "tantra-packages-"));
const packs = join(work, "packs");
const app = join(work, "consumer");
mkdirSync(packs);
mkdirSync(app);

async function main() {
  try {
    console.log("1/5 building");
    execFileSync(process.execPath, [join(root, "scripts", "build-packages.mjs")], { stdio: "inherit" });

    console.log("2/5 packing");
    const tarballs = {};
    for (const target of TARGETS) {
      const dir = join(root, target.dir);
      const before = new Set(readdirSync(packs));
      run("pnpm", ["pack", "--pack-destination", packs], dir);
      const file = readdirSync(packs).find((f) => !before.has(f));
      const name = JSON.parse(run("node", ["-p", "JSON.stringify(require('./package.json').name)"], dir));
      tarballs[name] = pathToFileURL(join(packs, file)).href.replace(/^file:\/\/\//, "file:/");
    }

    console.log("3/5 installing the tarballs into a throwaway project");
    const fileSpec = (name) => `file:${join(packs, tarballs[name].split("/").pop())}`;
    const deps = Object.fromEntries(Object.keys(tarballs).map((n) => [n, fileSpec(n)]));
    writeFileSync(
      join(app, "package.json"),
      JSON.stringify(
        {
          name: "tantra-consumer",
          private: true,
          type: "module",
          dependencies: { ...deps, react: "^19.0.0", "react-dom": "^19.0.0" },
          // What a TypeScript consumer of a React app on Node would have anyway.
          devDependencies: { "@types/react": "^19.0.0", "@types/node": "^22.0.0" },
        },
        null,
        1,
      ),
    );
    // Workspace dependencies inside the tarballs name version 0.1.0, which is not
    // published: point every one of them at its tarball (pnpm reads overrides here).
    writeFileSync(
      join(app, "pnpm-workspace.yaml"),
      `overrides:\n${Object.entries(deps)
        .map(([n, spec]) => `  "${n}": "${spec.replace(/\\/g, "/")}"`)
        .join("\n")}\n`,
    );
    // Normal install policy (release-age and supply-chain checks stay on); no install scripts run.
    run("pnpm", ["install", "--ignore-scripts", "--reporter=silent"], app);

    console.log("4/5 running a real edit in plain Node");
    writeFileSync(join(app, "smoke.mjs"), SMOKE);
    process.stdout.write(run("node", ["smoke.mjs"], app));

    console.log("5/5 type-checking a consumer against the shipped declarations (nodenext)");
    writeFileSync(join(app, "consumer.ts"), CONSUMER);
    writeFileSync(
      join(app, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          module: "NodeNext",
          moduleResolution: "NodeNext",
          strict: true,
          noEmit: true,
          // As consumers usually set it: third-party declarations are not re-checked,
          // but every use of our packages below is checked against our declarations.
          skipLibCheck: true,
          lib: ["ES2023", "DOM"],
          types: ["node"],
          jsx: "react-jsx",
        },
        files: ["consumer.ts"],
      }),
    );
    run("node", [join(root, "node_modules", "typescript", "bin", "tsc"), "-p", "tsconfig.json"], app);
    console.log("Packages OK: they install, run in plain Node, and type-check for consumers.");
  } finally {
    if (keep) console.log(`Kept: ${work}`);
    else rmSync(work, { recursive: true, force: true });
  }
}

const SMOKE = `
import { secondsToFrames, findClip } from "@kalantra/tantra-contracts";
import { TantraSession, createMemoryStorage } from "@kalantra/tantra-core";
import { createToolRegistry } from "@kalantra/tantra-tools";
import { EditorSim } from "@kalantra/tantra-editor-sim";
import { MediaSim } from "@kalantra/tantra-media-sim";
import { ScriptedModel } from "@kalantra/tantra-model-client";
import { HttpMediaTools, GatewayMedia } from "@kalantra/tantra-media-client";
import { MediaEngine } from "@kalantra/tantra-media-engine";
import { referenceProject, editorPortChecks } from "@kalantra/tantra-conformance";
import { createGateway, createMediaService } from "@kalantra/tantra-gateway";
import * as ui from "@kalantra/tantra-ui";
import * as voice from "@kalantra/tantra-voice";

const project = referenceProject();
const sim = new EditorSim({ initial: project });
const clip = project.sequence.tracks.flatMap((t) => t.clips)[0];
const model = ScriptedModel.fromQueues({
  understand: [{ object: { kind: "edit", intents: ["timeline_edit"], references: [], summary: "trim" } }],
  plan: [{ object: { kind: "plan", goal: "Trim", question: "", reason: "none", candidates: [], answer: "",
    steps: [{ id: "s1", tool: "timeline.trim_clip", inputJson: JSON.stringify({ clip: "C1", trimEndSec: 1 }), origin: "user" }] } }],
});
const session = new TantraSession({
  editor: sim, model, registry: createToolRegistry(), mode: "autopilot",
  media: new MediaSim({ registerAsset: (a) => sim.registerAsset(a), getSnapshot: () => sim.getSnapshot() }),
  storage: createMemoryStorage(), projectId: "smoke",
});
const turn = await session.send("Trim one second off the first clip.");
const after = findClip(await sim.getSnapshot(), clip.id).clip;
const fps = project.sequence.rate;
if (turn.outcome !== "execute") throw new Error("edit did not execute: " + turn.reply);
if (after.durationFrames !== clip.durationFrames - secondsToFrames(1, fps)) throw new Error("wrong duration");
console.log("  edit:", turn.reply);

const checks = editorPortChecks((p) => new EditorSim({ initial: p }));
for (const check of checks) await check.run();
console.log("  conformance:", checks.length, "editor checks pass on the packed simulator");

const res = await createGateway({ languageModel: () => { throw new Error("unused"); } }).request("http://localhost/health");
if (res.status !== 200) throw new Error("gateway health " + res.status);
for (const [name, mod, key] of [["ui", ui, "TantraPanel"], ["voice", voice, "VoiceController"], ["media-client", { HttpMediaTools }, "HttpMediaTools"],
  ["media-client", { GatewayMedia }, "GatewayMedia"], ["media-engine", { MediaEngine }, "MediaEngine"], ["gateway", { createMediaService }, "createMediaService"]])
  if (typeof mod[key] !== "function") throw new Error(name + " has no " + key);
console.log("  imports: ui, voice, media client, media engine and gateway load; gateway /health answers");
`;

const CONSUMER = `
import { secondsToFrames, type ProjectSnapshot } from "@kalantra/tantra-contracts";
import { TantraSession, type EditorPort, type TurnRecord } from "@kalantra/tantra-core";
import { createToolRegistry } from "@kalantra/tantra-tools";
import { EditorSim } from "@kalantra/tantra-editor-sim";
import { ScriptedModel } from "@kalantra/tantra-model-client";
import { editorPortChecks } from "@kalantra/tantra-conformance";
import { TantraPanel, useTantra } from "@kalantra/tantra-ui";
import { createGateway } from "@kalantra/tantra-gateway";

declare const project: ProjectSnapshot;
const editor: EditorPort = new EditorSim({ initial: project });
const session = new TantraSession({ editor, model: ScriptedModel.fromQueues({}), registry: createToolRegistry() });
const frames: number = secondsToFrames(2, project.sequence.rate);
const pending: Promise<TurnRecord> = session.send("trim");
const checks = editorPortChecks(async () => editor);
void [frames, pending, checks, TantraPanel, useTantra, createGateway];
`;

await main();
