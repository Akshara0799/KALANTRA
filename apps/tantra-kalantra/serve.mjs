// Dev server: the Kalantra web build with Tantra's panel docked in it.
//
//   cargo xtask web                                   # editor -> target/web/dist
//   pnpm --filter @kalantra/tantra-kalantra build     # panel  -> apps/tantra-kalantra/dist
//   node apps/tantra-kalantra/serve.mjs [--port 8766] [--dist target/web/dist]
//
// Serves on 127.0.0.1 only, with the COOP/COEP headers the editor needs (as
// `cargo xtask web --serve` does), and adds the panel's script and stylesheet
// to index.html as it serves it (unless `cargo xtask web` already did), so the editor's
// files are not changed. /tantra/ is served from the panel's own dist, so a panel rebuild
// (`pnpm --filter @kalantra/tantra-kalantra watch`) needs no editor rebuild.
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const arg = (k, d) => {
  const i = process.argv.indexOf(`--${k}`);
  return i > 0 ? process.argv[i + 1] : d;
};
const port = Number(arg("port", "8766"));
const editorDir = resolve(arg("dist", join(here, "..", "..", "target", "web", "dist")));
const panelDir = resolve(here, "dist");

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".wasm": "application/wasm",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".otf": "font/otf",
  ".ttf": "font/ttf",
  ".woff2": "font/woff2",
};

const PANEL_TAGS =
  '<link rel="stylesheet" href="/tantra/tantra-panel.css">\n<script type="module" src="/tantra/tantra-panel.js"></script>\n';

/** A path inside `root`, or undefined if the request tries to leave it. */
function inside(root, urlPath) {
  const p = normalize(join(root, decodeURIComponent(urlPath)));
  return p === root || p.startsWith(root + sep) ? p : undefined;
}

const server = createServer(async (req, res) => {
  const headers = {
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cache-Control": "no-cache",
  };
  try {
    if (req.method !== "GET" && req.method !== "HEAD") {
      res.writeHead(405, headers).end();
      return;
    }
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    let file = url.pathname.startsWith("/tantra/")
      ? inside(panelDir, url.pathname.slice("/tantra".length))
      : inside(editorDir, url.pathname === "/" ? "/index.html" : url.pathname);
    if (file && (await stat(file).catch(() => undefined))?.isDirectory()) file = join(file, "index.html");
    const body = file ? await readFile(file).catch(() => undefined) : undefined;
    if (!body) {
      res.writeHead(404, { ...headers, "Content-Type": "text/plain" }).end("not found");
      return;
    }
    let out = body;
    // `cargo xtask web` adds the panel itself when it was built first; otherwise add it here.
    if (file === join(editorDir, "index.html") && !body.includes("tantra/tantra-panel.js"))
      out = Buffer.from(body.toString("utf8").replace("</body>", `${PANEL_TAGS}</body>`));
    res.writeHead(200, {
      ...headers,
      "Content-Type": TYPES[extname(file)] ?? "application/octet-stream",
      "Content-Length": out.length,
    });
    res.end(req.method === "HEAD" ? undefined : out);
  } catch (error) {
    res.writeHead(500, { ...headers, "Content-Type": "text/plain" }).end(String(error));
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`Kalantra with Tantra: http://127.0.0.1:${port}/  (editor ${editorDir}, panel ${panelDir})`);
});
