import { describe, expect, it } from "vitest";
import { installLogRedaction, redactSecrets } from "./redact.js";

// Made-up values shaped like real keys (never real ones).
const google = "AIza" + "x".repeat(35);
const openai = "sk-proj-" + "a".repeat(40);
const eleven = "sk_" + "b".repeat(40);
const session = "c".repeat(64);

describe("log redaction", () => {
  it("removes provider keys, bearer tokens and long hex tokens", () => {
    const line = `key=${google} openai=${openai} voice=${eleven} auth: Bearer ${session} token ${session}`;
    const out = redactSecrets(line);
    for (const secret of [google, openai, eleven, session]) expect(out).not.toContain(secret);
    expect(out).toContain("AIza[REDACTED]");
    expect(out).toContain("Bearer [REDACTED]");
  });

  it("leaves ordinary text alone", () => {
    const line = "Kalantra Studio unified backend listening on http://127.0.0.1:8788 (project 70be81aef9af325e94c0e2916ec16bc7)";
    expect(redactSecrets(line)).toBe(line);
  });

  it("redacts everything written through the console it wraps", () => {
    const written: string[] = [];
    const sink = { log: (s: string) => written.push(s), info: () => {}, warn: (s: string) => written.push(s), error: () => {}, debug: () => {} };
    const con = sink as unknown as Console;
    installLogRedaction(con);
    con.warn("provider failed with %s", openai);
    con.log({ apiKey: google });
    expect(written.join("\n")).not.toMatch(/a{40}|x{35}/);
  });
});
