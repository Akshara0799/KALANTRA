#!/usr/bin/env node
/**
 * Builds the packages other teams import into plain JavaScript with type
 * declarations (audit DEP-05), so code that does not compile TypeScript
 * (plain Node, another bundler) can use them.
 *
 * Inside this monorepo nothing changes: every package still exports its
 * TypeScript source (Vite, tsx and vitest read it directly). The built files
 * are what `pnpm pack` ships: each package's `publishConfig` points its
 * exports at dist/. `pnpm check:packages` packs them and imports them in
 * plain Node to prove it.
 *
 * Usage: node scripts/build-packages.mjs [package-dir ...]   (default: all)
 */
import { copyFileSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "tsup";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** What to build. A package's own dependencies stay imports unless bundled. */
export const TARGETS = [
  { dir: "packages/tantra-contracts" },
  { dir: "packages/tantra-core" },
  { dir: "packages/tantra-tools" },
  { dir: "packages/tantra-editor-sim" },
  // EditorPort over the Kalantra engine (window.kalantra), with its fake engine for tests.
  { dir: "packages/tantra-editor-kalantra" },
  { dir: "packages/tantra-media-sim" },
  { dir: "packages/tantra-media-client" },
  // Person 3's media engine (Node: files, FFmpeg); the gateway's media service runs it.
  { dir: "packages/tantra-media-engine", platform: "node" },
  { dir: "packages/tantra-model-client" },
  { dir: "packages/tantra-voice" },
  { dir: "packages/tantra-ui", copy: [["src/tantra.css", "dist/tantra.css"]] },
  // The reference project comes from the evals' compact format: bundled in, so
  // the evals package (fixtures, runner) does not have to ship.
  { dir: "packages/tantra-conformance", bundle: ["@kalantra/tantra-evals"] },
  // The reference gateway: a library (createGateway) and a runnable server.
  { dir: "apps/tantra-gateway", platform: "node", entries: ["index", "server"] },
];

const readManifest = (dir) => JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\/]/g, (c) => `\\${c}`);
/** Matches a package and its subpaths ("react" and "react/jsx-runtime"). */
const packagePattern = (name) => new RegExp(`^${escapeRegExp(name)}(/.*)?$`);

async function buildOne(target) {
  const dir = join(root, target.dir);
  const manifest = readManifest(dir);
  const bundle = new Set(target.bundle ?? []);
  // Read from the package's own package.json (the repo root's has no
  // dependencies, and tsup would otherwise bundle everything).
  const external = new Set(
    [...Object.keys(manifest.dependencies ?? {}), ...Object.keys(manifest.peerDependencies ?? {})].filter(
      (d) => !bundle.has(d),
    ),
  );
  // A bundled workspace package's own dependencies stay imports too (zod, the contracts).
  for (const b of bundle) {
    for (const d of Object.keys(readManifest(join(root, "packages", b.split("/")[1])).dependencies ?? {}))
      if (!bundle.has(d)) external.add(d);
  }
  const entries = target.entries ?? ["index"];
  const started = Date.now();
  await build({
    entry: Object.fromEntries(entries.map((e) => [e, join(dir, "src", `${e}.ts`)])),
    outDir: join(dir, "dist"),
    format: ["esm"],
    target: "es2022",
    platform: target.platform ?? "neutral",
    dts: { resolve: [...bundle], compilerOptions: { composite: false } },
    sourcemap: true,
    clean: true,
    splitting: false,
    treeshake: true,
    tsconfig: join(root, "tsconfig.base.json"),
    external: [...external].map(packagePattern),
    noExternal: [...bundle].map(packagePattern),
    silent: true,
  });
  for (const [from, to] of target.copy ?? []) copyFileSync(join(dir, from), join(dir, to));
  console.log(`built ${manifest.name} (${Date.now() - started} ms)`);
}

// Run only when executed directly (check-packages.mjs imports TARGETS).
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const only = process.argv.slice(2).map((d) => d.replace(/\\/g, "/").replace(/\/$/, ""));
  const targets = only.length > 0 ? TARGETS.filter((t) => only.includes(t.dir)) : TARGETS;
  if (targets.length === 0) {
    console.error(`No such package. Known: ${TARGETS.map((t) => t.dir).join(", ")}`);
    process.exit(1);
  }
  // One at a time: declaration builds are memory-hungry, and errors stay readable.
  for (const target of targets) await buildOne(target);
}
