/**
 * The job API end to end in one process: HttpMediaTools -> reference router ->
 * MediaSim, which registers outputs in an EditorSim. The same conformance checks
 * the real job service must pass run against the HTTP path, in both event modes
 * (SSE and polling only), and a full Tantra session generates and places music
 * through it.
 */
import { afterEach, describe, expect, it } from "vitest";
import { isPortError, TantraSession } from "@kalantra/tantra-core";
import { mediaToolsPortChecks, musicRequest, referenceProject } from "@kalantra/tantra-conformance";
import { EditorSim } from "@kalantra/tantra-editor-sim";
import { HttpMediaTools } from "@kalantra/tantra-media-client";
import { MediaSim } from "@kalantra/tantra-media-sim";
import { ScriptedModel } from "@kalantra/tantra-model-client";
import { createToolRegistry } from "@kalantra/tantra-tools";
import { createJobRoutes } from "./jobs";

const clients: HttpMediaTools[] = [];
afterEach(() => {
  for (const client of clients.splice(0)) client.close();
});

function stack(options: { events?: boolean; latencyMs?: number } = {}) {
  const project = referenceProject();
  const editor = new EditorSim({ initial: project });
  const media = new MediaSim({
    registerAsset: (a) => editor.registerAsset(a),
    getSnapshot: () => editor.getSnapshot(),
    latencyMs: options.latencyMs ?? 5,
  });
  const app = createJobRoutes(media);
  const port = new HttpMediaTools({
    baseUrl: "http://jobs.test",
    projectId: project.project.id,
    fetch: async (input, init) => app.fetch(new Request(input, init)),
    pollIntervalMs: 20,
    ...(options.events === false ? { events: false } : {}),
  });
  clients.push(port);
  return { project, editor, media, port };
}

const fixture = (events: boolean) => async () => {
  const { project, editor, port } = stack({ events });
  return {
    port,
    projectId: project.project.id,
    assetIds: async () => (await editor.getSnapshot()).assets.map((a) => a.id),
  };
};

describe("job API over HTTP conforms to MediaToolsPort (SSE events)", () => {
  for (const check of mediaToolsPortChecks(fixture(true), { timeoutMs: 5_000 })) {
    it(`${check.id}: ${check.requirement}`, () => check.run());
  }
});

describe("job API over HTTP conforms to MediaToolsPort (polling only)", () => {
  for (const check of mediaToolsPortChecks(fixture(false), { timeoutMs: 5_000 })) {
    it(`${check.id}: ${check.requirement}`, () => check.run());
  }
});

describe("HttpMediaTools", () => {
  it("keeps the service's typed error, including retryability", async () => {
    const { project, port } = stack();
    const error = await port.submit({ ...musicRequest(project.project.id), maxCostUsd: 0 }).catch((e) => e);
    expect(isPortError(error)).toBe(true);
    expect(error.error).toMatchObject({ code: "BUDGET_EXCEEDED", retryable: false });
  });

  it("reports an unreachable service as a retryable TOOL_UNAVAILABLE", async () => {
    const port = new HttpMediaTools({
      baseUrl: "http://jobs.test",
      projectId: "p",
      fetch: () => Promise.reject(new TypeError("fetch failed")),
    });
    const error = await port.get("job_1" as never).catch((e) => e);
    expect(error.error).toMatchObject({ code: "TOOL_UNAVAILABLE", retryable: true });
  });

  it("reports an unknown job as JOB_NOT_FOUND over HTTP 404 (audit INT-01)", async () => {
    const { port } = stack();
    const error = await port.get("job_missing" as never).catch((e) => e);
    expect(error.error).toMatchObject({ code: "JOB_NOT_FOUND", retryable: false });
  });

  it("gives up on a request that does not answer in time (audit REL-06)", async () => {
    const port = new HttpMediaTools({
      baseUrl: "http://jobs.test",
      projectId: "p",
      requestTimeoutMs: 30,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) =>
          init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)),
        ),
    });
    const error = await port.get("job_1" as never).catch((e) => e);
    expect(error.error).toMatchObject({ code: "TOOL_UNAVAILABLE", retryable: true });
    expect(error.error.message).toMatch(/did not answer within/);
  });

  it("re-submits once with the same key after a submit timeout, so the job is never orphaned (N-21)", async () => {
    const bodies: string[] = [];
    let calls = 0;
    const port = new HttpMediaTools({
      baseUrl: "http://jobs.test",
      projectId: "p",
      requestTimeoutMs: 30,
      fetch: (_url, init) => {
        bodies.push(String(init?.body));
        calls++;
        // The first answer is lost (the job was created anyway); the retry gets it back.
        if (calls === 1)
          return new Promise((_resolve, reject) =>
            init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)),
          );
        return Promise.resolve(
          new Response(
            JSON.stringify({
              jobId: "job_1",
              kind: "music.generate",
              state: "running",
              progress: null,
              updatedAt: "2026-12-22T00:00:00.000Z",
            }),
            { headers: { "content-type": "application/json" } },
          ),
        );
      },
    });
    clients.push(port);
    const status = await port.submit(musicRequest("p" as never, "key_once"));
    expect(status.jobId).toBe("job_1");
    expect(calls).toBe(2);
    expect(bodies[1]).toBe(bodies[0]); // same request, same idempotency key
  });

  it("does not re-submit after an error that is not a timeout", async () => {
    let calls = 0;
    const port = new HttpMediaTools({
      baseUrl: "http://jobs.test",
      projectId: "p",
      fetch: () => {
        calls++;
        return Promise.reject(new TypeError("fetch failed"));
      },
    });
    const error = await port.submit(musicRequest("p" as never, "key_once")).catch((e) => e);
    expect(error.error).toMatchObject({ code: "TOOL_UNAVAILABLE" });
    expect(calls).toBe(1);
  });

  it("skips a bad event frame and re-opens a dropped stream (audit REL-06)", async () => {
    const status = (state: string) => ({
      jobId: "job_1",
      kind: "music.generate",
      state,
      progress: null,
      updatedAt: `2026-12-18T00:00:0${state === "running" ? 1 : 2}.000Z`,
    });
    const frames = [
      `data: not json\n\ndata: ${JSON.stringify({ type: "job.updated", status: status("running") })}\n\n`,
      `data: ${JSON.stringify({ type: "job.updated", status: status("cancelled") })}\n\n`,
    ];
    let opened = 0;
    const port = new HttpMediaTools({
      baseUrl: "http://jobs.test",
      projectId: "p",
      reconnectDelayMs: 5,
      pollIntervalMs: 60_000,
      fetch: async () => {
        const body = frames[opened++] ?? "";
        return new Response(body, { headers: { "content-type": "text/event-stream" } });
      },
    });
    const seen: string[] = [];
    port.subscribe((e) => seen.push(e.status.state));
    await new Promise((r) => setTimeout(r, 100));
    port.close();
    expect(seen).toEqual(["running", "cancelled"]);
    expect(opened).toBeGreaterThanOrEqual(2);
  });

  it("delivers each distinct update once, even when SSE and polling both see it", async () => {
    const { project, port } = stack({ latencyMs: 30 });
    const seen: string[] = [];
    const unsubscribe = port.subscribe((e) => seen.push(`${e.status.jobId}:${e.status.state}`));
    const submitted = await port.submit(musicRequest(project.project.id));
    await new Promise((r) => setTimeout(r, 200));
    unsubscribe();
    const terminal = seen.filter((s) => s === `${submitted.jobId}:succeeded`);
    expect(terminal).toHaveLength(1);
  });
});

describe("a Tantra session generating media through the job API", () => {
  it("generates music over HTTP, places it, and verifies the result", async () => {
    const { editor, port } = stack();
    const model = ScriptedModel.fromQueues({
      understand: [
        { object: { kind: "edit", intents: ["music_generation"], references: [], summary: "music" } },
      ],
      plan: [
        {
          object: {
            kind: "plan",
            goal: "Music on A1",
            steps: [
              {
                id: "s1",
                tool: "media.generate_music",
                inputJson: JSON.stringify({ prompt: "calm piano", durationSec: 20 }),
                origin: "user",
              },
              {
                id: "s2",
                tool: "timeline.add_asset",
                inputJson: JSON.stringify({ asset: "@s1.asset", track: "T2", startSec: 23 }),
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
    });
    const session = new TantraSession({
      editor,
      model,
      media: port,
      registry: createToolRegistry(),
      mode: "autopilot",
    });

    const turn = await session.send("Generate calm music and put it on A1 after the music.");

    expect(turn.outcome, turn.reply).toBe("execute");
    const generated = turn.execution?.steps[0]?.job?.result?.assetIds[0];
    expect(generated).toBeDefined();
    const snapshot = await editor.getSnapshot();
    const a1 = snapshot.sequence.tracks.find((t) => t.name === "A1")!;
    expect(a1.clips.some((c) => c.assetId === generated)).toBe(true);
  });
});
