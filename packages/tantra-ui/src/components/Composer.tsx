import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import { ArrowUpIcon, StopIcon } from "./icons";

/**
 * The message box, one rounded field: a line of text on top, growing with what is typed up to about
 * six lines, and a row of controls under it (the mode on the left; the mic and Send on the right). Enter sends, Shift+Enter adds a line, Escape stops a
 * running request; while Tantra works, Send becomes Stop.
 */
export function Composer(props: {
  busy: boolean;
  onSend: (text: string) => void;
  onCancel: () => void;
  /** Controls at the left of the row under the text, e.g. the autonomy mode. */
  leading?: ReactNode;
  /** Extra control next to Send, e.g. the mic. */
  accessory?: ReactNode;
  /** The message box, so the panel can return focus to it (after Apply, for example). */
  inputRef?: Ref<HTMLTextAreaElement>;
}) {
  const hintId = useId();
  const [text, setText] = useState("");
  const box = useRef<HTMLTextAreaElement | null>(null);
  // As tall as its text (one line when empty), up to the CSS max-height, past which it scrolls.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);
  const setBox = (el: HTMLTextAreaElement | null) => {
    box.current = el;
    const ref = props.inputRef;
    if (typeof ref === "function") ref(el);
    else if (ref) (ref as { current: HTMLTextAreaElement | null }).current = el;
  };
  const send = () => {
    const trimmed = text.trim();
    if (!trimmed || props.busy) return;
    props.onSend(trimmed);
    setText("");
  };
  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // An Enter that confirms an IME composition is not a send.
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send();
    } else if (e.key === "Escape" && props.busy) {
      props.onCancel();
    }
  };
  const square =
    "flex h-7 w-7 items-center justify-center rounded-lg text-[var(--tantra-accent-text)] disabled:opacity-40";
  return (
    <div className="p-2">
      <div className="rounded-xl border border-[var(--tantra-border)] bg-[var(--tantra-surface)] focus-within:border-[var(--tantra-accent)]">
        <span id={hintId} className="sr-only">
          Enter sends. Shift+Enter starts a new line. Escape stops Tantra while it works.
        </span>
        <textarea
          ref={setBox}
          aria-label="Message Tantra"
          aria-describedby={hintId}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          rows={1}
          placeholder={props.busy ? "Tantra is working…" : "Ask Tantra…"}
          className="block max-h-36 w-full resize-none overflow-y-auto bg-transparent px-3 pt-2 pb-0.5 text-sm leading-5 text-[var(--tantra-text)] placeholder:text-[var(--tantra-muted)] focus:outline-none"
        />
        <div className="flex items-center justify-between gap-2 px-1.5 pb-1">
          <div className="flex min-w-0 items-center gap-1">{props.leading}</div>
          <div className="flex items-center gap-1.5">
            {props.accessory}
            {props.busy ? (
              <button
                type="button"
                onClick={props.onCancel}
                title="Stop (Escape)"
                className={`${square} bg-[var(--tantra-text)]`}
              >
                <StopIcon />
                <span className="sr-only">Stop</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={send}
                disabled={text.trim().length === 0}
                title="Send (Enter)"
                className={`${square} bg-[var(--tantra-accent)]`}
              >
                <ArrowUpIcon />
                <span className="sr-only">Send</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
