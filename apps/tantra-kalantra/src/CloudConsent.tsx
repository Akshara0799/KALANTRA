/**
 * The linked project's AI rules on Kalantra Studio, under the account strip: whether cloud AI is
 * allowed (the backend refuses the AI model and paid media jobs without the owner's consent),
 * local-only projects, and the month's spend against the budget. The owner can allow cloud AI
 * here; collaborators see the same rules and are told to ask the owner. The rules are read again
 * each time Tantra finishes a request (model calls and media jobs add to the spend) and every
 * half minute, so a change made elsewhere (the Settings page, another member) shows up.
 */
import { useEffect, useState } from "react";
import type { TantraSession } from "@kalantra/tantra-core";
import type { BackendSession, Governance } from "./backend";

const REREAD_MS = 30_000;

export function CloudConsent({
  backend,
  projectId,
  session,
}: {
  backend: BackendSession;
  projectId: string;
  session?: TantraSession | undefined;
}) {
  const [rules, setRules] = useState<Governance | "no-access" | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [requests, setRequests] = useState(0);

  // Read again every half minute: the owner may change the rules on the Settings page.
  useEffect(() => {
    const timer = setInterval(() => setRequests((n) => n + 1), REREAD_MS);
    return () => clearInterval(timer);
  }, []);

  // Count the requests Tantra finishes (back to idle), to read the spend again after each.
  useEffect(() => {
    if (!session) return;
    let last = session.getState().status;
    return session.subscribe((state) => {
      if (state.status === "idle" && last !== "idle") setRequests((n) => n + 1);
      last = state.status;
    });
  }, [session]);

  useEffect(() => {
    let alive = true;
    void backend
      .governance(projectId)
      .then((g) => alive && setRules(g ?? "no-access"))
      .catch((e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      alive = false;
    };
  }, [backend, projectId, requests]);

  const allow = () => {
    setBusy(true);
    setError(undefined);
    void backend
      .allowCloudAi(projectId)
      .then(setRules)
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
      .finally(() => setBusy(false));
  };

  const box = "border-b border-[var(--tantra-border)] px-3 py-1.5 text-xs";
  const button =
    "rounded border border-[var(--tantra-border)] px-2 py-0.5 text-xs hover:bg-[var(--tantra-border)] disabled:opacity-50";

  if (error) {
    return (
      <section aria-label="Cloud AI for this project" className={box}>
        <p role="alert" className="text-[var(--tantra-danger)]">
          Could not read this project's AI settings: {error}
        </p>
      </section>
    );
  }
  if (!rules) return null;
  if (rules === "no-access") {
    return (
      <section aria-label="Cloud AI for this project" className={box}>
        <p className="text-[var(--tantra-muted)]">
          This account has no access to the project on Kalantra Studio, so its AI settings cannot be read.
        </p>
      </section>
    );
  }
  const spend = `$${rules.spentUsd.toFixed(2)} of $${rules.budgetUsd.toFixed(2)} used this month`;
  if (rules.localOnly) {
    return (
      <section aria-label="Cloud AI for this project" className={box}>
        <p className="text-[var(--tantra-warning)]">
          This project is set to local-only AI: Kalantra Studio refuses Tantra's cloud model and paid media.
        </p>
      </section>
    );
  }
  if (!rules.cloudConsent && !rules.owner) {
    return (
      <section aria-label="Cloud AI for this project" className={box}>
        <p className="text-[var(--tantra-warning)]">
          Cloud AI is not allowed for this project yet, so Kalantra Studio refuses Tantra's AI model and paid
          media. Only the project's owner can allow it: ask them.
        </p>
      </section>
    );
  }
  if (!rules.cloudConsent) {
    return (
      <section aria-label="Cloud AI for this project" className={box}>
        <p className="text-[var(--tantra-warning)]">
          Cloud AI is not allowed for this project yet, so Kalantra Studio refuses Tantra's AI model and paid
          media. Allowing it sends the project's details (clip names, transcripts, prompts) to the AI
          providers.
        </p>
        <div className="mt-1 flex items-center gap-2">
          <button type="button" className={button} disabled={busy} onClick={allow}>
            {busy ? "Allowing…" : "Allow cloud AI for this project"}
          </button>
          <span className="text-[var(--tantra-muted)]">{spend}</span>
        </div>
      </section>
    );
  }
  return (
    <section aria-label="Cloud AI for this project" className={box}>
      <p className="text-[var(--tantra-muted)]">Cloud AI allowed for this project · {spend}</p>
    </section>
  );
}
