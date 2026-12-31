import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { AutonomyMode } from "@kalantra/tantra-contracts";
import { BoltIcon, ChatIcon, CheckIcon, ChevronIcon, HandIcon } from "./icons";

const MODES: Array<{ mode: AutonomyMode; label: string; hint: string; icon: ReactNode }> = [
  {
    mode: "assistant",
    label: "Assistant",
    hint: "Answers and suggests. Never changes your project.",
    icon: <ChatIcon />,
  },
  { mode: "copilot", label: "Copilot", hint: "Prepares changes and waits for your OK.", icon: <HandIcon /> },
  {
    mode: "autopilot",
    label: "Autopilot",
    hint: "Makes safe changes directly; asks before risky or costly ones.",
    icon: <BoltIcon />,
  },
];

/**
 * The autonomy mode, always visible under the message box (Work Division 5.9): the user sees at a
 * glance whether Tantra only suggests or actually changes the project. A menu button (WAI-ARIA):
 * Enter, Space or the arrows open it on the current mode; the arrows, Home and End move; Enter or
 * Space chooses; Escape or Tab closes it.
 */
export function ModeSwitch(props: {
  mode: AutonomyMode;
  disabled?: boolean;
  onChange: (mode: AutonomyMode) => void;
}) {
  const current = MODES.find((m) => m.mode === props.mode)!;
  const [open, setOpen] = useState(false);
  const hintId = useId();
  const menuId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const items = useRef<Array<HTMLButtonElement | null>>([]);
  const currentIndex = MODES.indexOf(current);

  // On opening, the current mode has focus (only then: not when the mode changes under an open
  // menu). A press outside closes the menu.
  useEffect(() => {
    if (!open) return;
    items.current[currentIndex]?.focus();
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  useEffect(() => {
    if (props.disabled) setOpen(false);
  }, [props.disabled]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const choose = (mode: AutonomyMode) => {
    props.onChange(mode);
    close();
  };
  const onTriggerKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
    }
  };
  const onItemKey = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = MODES.length - 1;
    const target =
      e.key === "ArrowDown"
        ? (index + 1) % MODES.length
        : e.key === "ArrowUp"
          ? (index + last) % MODES.length
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? last
              : -1;
    if (target >= 0) {
      e.preventDefault();
      items.current[target]?.focus();
    } else if (e.key === "Escape") {
      // Closes the menu only: not a stop for Tantra or the voice.
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <div ref={root} className="relative">
      <span id={hintId} className="sr-only">
        {current.hint}
      </span>
      <button
        ref={trigger}
        type="button"
        aria-label={`Autonomy mode: ${current.label}`}
        aria-describedby={hintId}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        title={current.hint}
        disabled={props.disabled}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={onTriggerKey}
        data-mode={current.mode}
        className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium text-[var(--tantra-text)] hover:bg-[var(--tantra-surface-2)] disabled:opacity-50"
      >
        <span className="text-[var(--tantra-accent)]">{current.icon}</span>
        {current.label}
        <span className="text-[var(--tantra-muted)]">
          <ChevronIcon />
        </span>
      </button>
      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label="Tantra autonomy mode"
          className="absolute bottom-full left-0 z-20 mb-2 w-64 max-w-[calc(100vw-1.5rem)] rounded-xl border border-[var(--tantra-border)] bg-[var(--tantra-surface-2)] p-1 shadow-lg shadow-black/40"
        >
          {MODES.map((m, index) => {
            const active = m.mode === props.mode;
            const itemHint = `${hintId}-${m.mode}`;
            return (
              <button
                key={m.mode}
                ref={(el) => {
                  items.current[index] = el;
                }}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                aria-label={m.label}
                aria-describedby={itemHint}
                tabIndex={-1}
                data-mode={m.mode}
                onClick={() => choose(m.mode)}
                onKeyDown={(e) => onItemKey(e, index)}
                className="flex w-full items-start gap-3 rounded-lg px-3 py-2 text-left hover:bg-[var(--tantra-surface)] focus:bg-[var(--tantra-surface)] focus:outline-none"
              >
                <span className="mt-0.5 text-[var(--tantra-muted)]">{m.icon}</span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm text-[var(--tantra-text)]">{m.label}</span>
                  <span id={itemHint} className="block text-xs text-[var(--tantra-muted)]">
                    {m.hint}
                  </span>
                </span>
                <span className={`mt-0.5 text-[var(--tantra-accent)] ${active ? "" : "invisible"}`}>
                  <CheckIcon />
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
