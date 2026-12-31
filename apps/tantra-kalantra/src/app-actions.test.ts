import { describe, expect, it } from "vitest";
import { runAppAction, type Execute } from "./app-actions";

/** The app: starts an action, then answers pending `pendingFor` times before the final state. */
function fakeApp(final: Record<string, unknown>, pendingFor = 2) {
  const calls: Array<[string, unknown]> = [];
  let polls = 0;
  const execute: Execute = async (command, params) => {
    calls.push([command, params]);
    if (command === "studio.actionStatus") return ++polls <= pendingFor ? { state: "pending" } : final;
    return { tag: "tantra.saveRevision.1" };
  };
  return { calls, execute };
}

const fast = { pollMs: 0, sleep: async () => undefined };

describe("Kalantra Studio actions run by the app", () => {
  it("starts the action, follows it, and returns its result", async () => {
    const app = fakeApp({ state: "done", result: { id: "r1", label: "v1" } });
    const result = await runAppAction(app.execute, "studio.saveRevision", { label: "v1" }, fast);
    expect(result).toEqual({ id: "r1", label: "v1" });
    expect(app.calls[0]).toEqual(["studio.saveRevision", { label: "v1" }]);
    expect(
      app.calls
        .slice(1)
        .every(
          ([c, p]) => c === "studio.actionStatus" && (p as { tag: string }).tag === "tantra.saveRevision.1",
        ),
    ).toBe(true);
  });

  it("fails with the app's reason", async () => {
    const app = fakeApp({ state: "failed", message: "You need the editor role." });
    await expect(runAppAction(app.execute, "studio.sendClip", { item: 3 }, fast)).rejects.toThrow(
      "You need the editor role.",
    );
  });

  it("runs only the app's studio actions", async () => {
    const app = fakeApp({ state: "done" });
    await expect(runAppAction(app.execute, "file.open", {}, fast)).rejects.toThrow(
      /not a Kalantra Studio action/,
    );
    expect(app.calls).toEqual([]);
  });

  it("stops waiting after its time limit, saying the app keeps going", async () => {
    let t = 0;
    const app = fakeApp({ state: "done" }, Infinity);
    await expect(
      runAppAction(
        app.execute,
        "studio.sendReviewCopy",
        {},
        { ...fast, timeoutMs: 60_000, now: () => (t += 30_000) },
      ),
    ).rejects.toThrow(/still running after 1 minutes/);
  });

  it("refuses an answer without a ticket", async () => {
    const execute: Execute = async () => ({});
    await expect(runAppAction(execute, "studio.addToBin", { file: "f1" }, fast)).rejects.toThrow(
      /did not start/,
    );
  });
});
