/**
 * MediaToolsPort conformance (Person 2's job service, Person 3's models behind
 * it). Checks the guarantees the executor relies on: contract-shaped statuses,
 * idempotent submit (no second paid job), registered outputs, events, cancel,
 * the cost cap and typed errors.
 *
 * Jobs used are short music generations; a real service may take longer, so
 * every wait has a timeout (default 60 s).
 */
import {
  MediaJobStatusSchema,
  isTerminalJobState,
  type JobId,
  type MediaJobEvent,
  type MediaJobRequest,
  type MediaJobStatus,
  type ProjectId,
} from "@kalantra/tantra-contracts";
import type { MediaToolsPort } from "@kalantra/tantra-core";
import { assert, ConformanceFailure, expectPortError, type ConformanceCheck } from "./check";

export interface MediaFixture {
  port: MediaToolsPort;
  /** Project the jobs belong to. */
  projectId: ProjectId;
  /** Reads the project's asset ids, to check that outputs are registered. */
  assetIds(): Promise<string[]>;
}

export type MediaFactory = () => Promise<MediaFixture>;

export interface MediaCheckOptions {
  timeoutMs?: number;
}

let counter = 0;
const uniqueKey = (label: string) => `conformance:${label}:${Date.now()}:${++counter}`;

export const musicRequest = (projectId: ProjectId, key = uniqueKey("music")): MediaJobRequest => ({
  kind: "music.generate",
  params: { prompt: "calm piano for a conformance test", durationMs: 10_000, instrumentalOnly: true },
  projectId,
  idempotencyKey: key,
});

/** Waits for a terminal status through events, with get() as a backstop. */
export async function waitForTerminal(
  port: MediaToolsPort,
  jobId: JobId,
  timeoutMs: number,
): Promise<MediaJobStatus> {
  const deadline = Date.now() + timeoutMs;
  let resolveEvent: (s: MediaJobStatus) => void = () => undefined;
  const fromEvents = new Promise<MediaJobStatus>((resolve) => (resolveEvent = resolve));
  const unsubscribe = port.subscribe((event) => {
    if (event.status.jobId === jobId && isTerminalJobState(event.status.state)) resolveEvent(event.status);
  });
  try {
    while (Date.now() < deadline) {
      const current = await port.get(jobId);
      if (isTerminalJobState(current.state)) return current;
      const winner = await Promise.race([
        fromEvents,
        new Promise<undefined>((r) => setTimeout(r, Math.min(250, Math.max(0, deadline - Date.now())))),
      ]);
      if (winner) return winner;
    }
  } finally {
    unsubscribe();
  }
  throw new ConformanceFailure(`job ${jobId} did not finish within ${timeoutMs} ms`);
}

export function mediaToolsPortChecks(
  factory: MediaFactory,
  options: MediaCheckOptions = {},
): ConformanceCheck[] {
  const timeoutMs = options.timeoutMs ?? 60_000;
  return [
    {
      id: "media.job-completes-with-assets",
      requirement:
        "A submitted job reaches succeeded with contract-shaped statuses, and its outputs are registered project assets.",
      async run() {
        const { port, projectId, assetIds } = await factory();
        const submitted = await port.submit(musicRequest(projectId));
        const parsed = MediaJobStatusSchema.safeParse(submitted);
        assert(parsed.success, `submit() status does not match the contract: ${parsed.error?.message ?? ""}`);
        const final = await waitForTerminal(port, submitted.jobId, timeoutMs);
        assert(final.state === "succeeded", `job ended ${final.state}: ${final.error?.message ?? ""}`);
        assert(MediaJobStatusSchema.safeParse(final).success, "final status does not match the contract");
        const outputs = final.result?.assetIds ?? [];
        assert(outputs.length > 0, "a succeeded job must list its output asset ids");
        const registered = new Set(await assetIds());
        for (const id of outputs) assert(registered.has(id), `output ${id} is not a project asset`);
        assert(final.result?.provenance !== undefined, "a succeeded job must carry provenance (ENG-024)");
      },
    },
    {
      id: "media.idempotent-submit",
      requirement:
        "Submitting the same idempotency key twice returns the same job instead of starting a second one.",
      async run() {
        const { port, projectId } = await factory();
        const key = uniqueKey("idempotent");
        const first = await port.submit(musicRequest(projectId, key));
        const second = await port.submit(musicRequest(projectId, key));
        assert(first.jobId === second.jobId, `got two jobs (${first.jobId}, ${second.jobId}) for one key`);
        await waitForTerminal(port, first.jobId, timeoutMs);
        const again = await port.submit(musicRequest(projectId, key));
        assert(again.jobId === first.jobId, "re-submitting a finished job's key must return that job");
      },
    },
    {
      id: "media.events",
      requirement: "subscribe() delivers job.updated events for the job, ending with its terminal state.",
      async run() {
        const { port, projectId } = await factory();
        const events: MediaJobEvent[] = [];
        const unsubscribe = port.subscribe((e) => events.push(e));
        try {
          const submitted = await port.submit(musicRequest(projectId));
          const final = await waitForTerminal(port, submitted.jobId, timeoutMs);
          const deadline = Date.now() + 2_000;
          const terminalSeen = () =>
            events.some((e) => e.status.jobId === submitted.jobId && e.status.state === final.state);
          while (!terminalSeen() && Date.now() < deadline) await new Promise((r) => setTimeout(r, 25));
          assert(terminalSeen(), `no job.updated event with state ${final.state}`);
        } finally {
          unsubscribe();
        }
      },
    },
    {
      id: "media.cancel",
      requirement: "cancel() leaves the job in a terminal state, and get() agrees afterwards.",
      async run() {
        const { port, projectId } = await factory();
        const submitted = await port.submit(musicRequest(projectId));
        const cancelled = await port.cancel(submitted.jobId);
        assert(
          MediaJobStatusSchema.safeParse(cancelled).success,
          "cancel() status does not match the contract",
        );
        const final = await waitForTerminal(port, submitted.jobId, timeoutMs);
        // A job may finish before the cancel arrives; it must never stay running.
        assert(
          final.state === "cancelled" || final.state === "succeeded",
          `cancelled job ended ${final.state}`,
        );
        const fetched = await port.get(submitted.jobId);
        assert(fetched.state === final.state, `get() says ${fetched.state}, events said ${final.state}`);
      },
    },
    {
      id: "media.cost-cap",
      requirement: "A job estimated above maxCostUsd is rejected with BUDGET_EXCEEDED and never started.",
      async run() {
        const { port, projectId } = await factory();
        await expectPortError(
          port.submit({ ...musicRequest(projectId), maxCostUsd: 0 }),
          ["BUDGET_EXCEEDED"],
          "submit with maxCostUsd 0",
        );
      },
    },
    {
      id: "media.key-reuse",
      requirement: "Reusing an idempotency key for a different job is rejected with INVALID_ARGUMENT.",
      async run() {
        const { port, projectId } = await factory();
        const key = uniqueKey("reuse");
        await port.submit(musicRequest(projectId, key));
        const other = musicRequest(projectId, key);
        const changed = {
          ...other,
          params: { ...other.params, prompt: "a different piece" },
        } as MediaJobRequest;
        await expectPortError(port.submit(changed), ["INVALID_ARGUMENT"], "submit with a reused key");
      },
    },
    {
      id: "media.invalid-request",
      requirement: "A request that does not match the contract is rejected with INVALID_ARGUMENT.",
      async run() {
        const { port, projectId } = await factory();
        const bad = { ...musicRequest(projectId), params: { prompt: "x", durationMs: 1 } } as MediaJobRequest;
        await expectPortError(port.submit(bad), ["INVALID_ARGUMENT"], "submit of an invalid request");
      },
    },
    {
      id: "media.unknown-job",
      requirement: "get() and cancel() of an unknown job reject with a PortError.",
      async run() {
        const { port } = await factory();
        await expectPortError(port.get("job_does_not_exist" as JobId), [], "get of an unknown job");
        await expectPortError(port.cancel("job_does_not_exist" as JobId), [], "cancel of an unknown job");
      },
    },
  ];
}
