/**
 * Engine commands sent to the desktop app's control server (docs/control-protocol.md): one JSON
 * request per line, the first one `auth` with the session's token. For live scripts that drive the
 * desktop panel, where the page has no `window.kalantra`.
 *
 *   KALANTRA_CONTROL_TOKEN=<64 hex> ./target/debug/kalantra.exe --control 9886
 */
import { connect, type Socket } from "node:net";
import type { KalantraTransport } from "../src/index";

/** Engine commands only: what a Tantra transport needs. */
export async function controlCommands(
  port: number,
  token: string,
): Promise<KalantraTransport & { close(): void }> {
  const { execute, close } = await controlChannel(port, token);
  return { execute, close };
}

/** Any control method (`ui.docking`, `ui.panel.show`, ...) as well as engine commands. */
export async function controlChannel(
  port: number,
  token: string,
): Promise<KalantraTransport & { call(method: string, params: unknown): Promise<unknown>; close(): void }> {
  const socket: Socket = connect({ host: "127.0.0.1", port });
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  socket.setEncoding("utf8");
  let nextId = 1;
  let buffered = "";
  const waiting = new Map<number, (reply: { ok: boolean; result?: unknown; error?: unknown }) => void>();
  socket.on("data", (chunk: string) => {
    buffered += chunk;
    let end: number;
    while ((end = buffered.indexOf("\n")) >= 0) {
      const line = buffered.slice(0, end).trim();
      buffered = buffered.slice(end + 1);
      if (!line) continue;
      const reply = JSON.parse(line) as { id: number; ok: boolean; result?: unknown; error?: unknown };
      waiting.get(reply.id)?.(reply);
      waiting.delete(reply.id);
    }
  });
  const request = (method: string, params: unknown) =>
    new Promise<unknown>((resolve, reject) => {
      const id = nextId++;
      waiting.set(id, (reply) =>
        reply.ok ? resolve(reply.result) : reject(new Error(`${method}: ${JSON.stringify(reply.error)}`)),
      );
      socket.write(`${JSON.stringify({ id, method, params })}\n`);
    });
  await request("auth", { token });
  return {
    call: request,
    execute: (command, params = {}) => request("engine.execute", { command, params }),
    close: () => socket.destroy(),
  };
}
