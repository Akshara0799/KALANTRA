/**
 * Kalantra Studio account strip at the top of Tantra's panel (Sign In & Create Account).
 */
import { useState, type FormEvent } from "react";
import type { BackendSession, BackendState } from "./backend";

export function BackendAccount({
  backend,
  state,
  detail,
}: {
  backend: BackendSession;
  state: BackendState;
  detail?: string;
}) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const action =
      mode === "signup"
        ? backend.register(name.trim() || email.split("@")[0] || "Creator", email.trim(), password)
        : backend.signIn(email.trim(), password);
    void action.then(() => {
      setPassword("");
      if (backend.state.status === "signed-in") setOpen(false);
    });
  };

  const button =
    "rounded-md border border-[var(--tantra-border)] px-2.5 py-1 text-xs font-medium hover:bg-[var(--tantra-border)] disabled:opacity-50";
  const primary =
    "rounded-md bg-[var(--tantra-accent)] px-3 py-1 text-xs font-semibold text-[var(--tantra-accent-text)] hover:brightness-110 disabled:opacity-50";
  const field =
    "w-full rounded-md border border-[var(--tantra-border)] bg-[var(--tantra-surface)] px-2.5 py-1.5 text-xs text-[var(--tantra-text)] focus:border-[var(--tantra-accent)] focus:outline-none";

  if (state.status === "signed-in") {
    return (
      <section
        aria-label="Kalantra Studio account"
        className="border-b border-[var(--tantra-border)] bg-[var(--tantra-surface)] px-3 py-2 text-xs"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0 truncate">
            <span className="mr-1.5 inline-block h-2 w-2 rounded-full bg-emerald-400" />
            <span className="font-medium text-[var(--tantra-text)]">{state.user.name}</span>
            <span className="ml-1 text-[var(--tantra-muted)]">({state.user.email})</span>
          </div>
          <button type="button" className={button} onClick={() => void backend.signOut()}>
            Sign out
          </button>
        </div>
        {detail && <p className="mt-1 text-[11px] text-[var(--tantra-muted)]">{detail}</p>}
      </section>
    );
  }

  const busy = state.status === "busy";
  const error = state.status === "signed-out" ? state.error : undefined;
  return (
    <section
      aria-label="Kalantra Studio account"
      className="border-b border-[var(--tantra-border)] bg-[var(--tantra-surface)] px-3 py-2 text-xs"
    >
      {!open ? (
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-[var(--tantra-muted)]">
            {busy ? "Checking studio session…" : "Sign in to sync projects & history"}
          </span>
          {!busy && (
            <button type="button" className={primary} onClick={() => setOpen(true)}>
              Sign in / Up
            </button>
          )}
        </div>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-2" aria-label="Kalantra Studio authentication">
          <div className="flex gap-1.5">
            <button
              type="button"
              className={`flex-1 rounded-md px-2 py-1 text-xs font-medium ${mode === "signin" ? "bg-[var(--tantra-accent)] text-[var(--tantra-accent-text)]" : "border border-[var(--tantra-border)] text-[var(--tantra-muted)]"}`}
              aria-pressed={mode === "signin"}
              onClick={() => setMode("signin")}
            >
              Sign in
            </button>
            <button
              type="button"
              className={`flex-1 rounded-md px-2 py-1 text-xs font-medium ${mode === "signup" ? "bg-[var(--tantra-accent)] text-[var(--tantra-accent-text)]" : "border border-[var(--tantra-border)] text-[var(--tantra-muted)]"}`}
              aria-pressed={mode === "signup"}
              onClick={() => setMode("signup")}
            >
              Create account
            </button>
          </div>
          {mode === "signup" && (
            <input
              className={field}
              type="text"
              placeholder="Full name"
              aria-label="Full name"
              autoComplete="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
          <input
            className={field}
            type="email"
            placeholder="Email address"
            aria-label="Email"
            autoComplete="username"
            required
            autoFocus
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          <input
            className={field}
            type="password"
            placeholder={mode === "signup" ? "Password (8+ characters)" : "Password"}
            aria-label="Password"
            autoComplete={mode === "signup" ? "new-password" : "current-password"}
            required
            minLength={mode === "signup" ? 8 : 1}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <div className="flex gap-2">
            <button type="submit" className={`${primary} flex-1`} disabled={busy}>
              {busy ? "Please wait…" : mode === "signup" ? "Create account" : "Sign in"}
            </button>
            <button type="button" className={button} onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {error && open && <p className="mt-1.5 text-[11px] text-rose-400">{error}</p>}
    </section>
  );
}
