/**
 * Line icons for the panel (16 px, the text colour). Drawn here rather than taken from an icon
 * package, and never emoji, which render differently from system to system.
 */
import type { ReactNode } from "react";

function Icon(props: { children: ReactNode; size?: number }) {
  const size = props.size ?? 16;
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {props.children}
    </svg>
  );
}

/** History: a clock. */
export const ClockIcon = () => (
  <Icon>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </Icon>
);

/** Voice settings: sliders. */
export const SlidersIcon = () => (
  <Icon>
    <path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12" />
    <circle cx="16" cy="6" r="2" />
    <circle cx="10" cy="12" r="2" />
    <circle cx="18" cy="18" r="2" />
  </Icon>
);

/** Send: an arrow up. */
export const ArrowUpIcon = () => (
  <Icon>
    <path d="M12 19V5M5 12l7-7 7 7" />
  </Icon>
);

/** Stop: a filled square. */
export const StopIcon = () => (
  <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
    <rect x="6" y="6" width="12" height="12" rx="2" />
  </svg>
);

export const ChevronIcon = () => (
  <Icon size={12}>
    <path d="M6 15l6-6 6 6" />
  </Icon>
);

export const CheckIcon = () => (
  <Icon size={14}>
    <path d="M5 12l5 5 9-10" />
  </Icon>
);

/** Assistant: a speech bubble (talks, changes nothing). */
export const ChatIcon = () => (
  <Icon>
    <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" />
  </Icon>
);

/** Copilot: a hand raised (waits for your OK). */
export const HandIcon = () => (
  <Icon>
    <path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V11M11 10.5V4a1.5 1.5 0 0 1 3 0v7M14 10.5V5.5a1.5 1.5 0 0 1 3 0V14a7 7 0 0 1-7 7h-.5a6 6 0 0 1-4.6-2.2L3 16.2a1.5 1.5 0 0 1 2.3-1.9L8 17" />
  </Icon>
);

/** Autopilot: a lightning bolt (acts directly). */
export const BoltIcon = () => (
  <Icon>
    <path d="M13 3L5 14h6l-1 7 8-11h-6l1-7z" />
  </Icon>
);

/** Tantra's mark for the empty conversation: a four-pointed spark. */
export const SparkIcon = () => (
  <svg aria-hidden="true" width="40" height="40" viewBox="0 0 24 24" fill="currentColor">
    <path d="M12 2C12.8 7.5 16.5 11.2 22 12C16.5 12.8 12.8 16.5 12 22C11.2 16.5 7.5 12.8 2 12C7.5 11.2 11.2 7.5 12 2Z" />
  </svg>
);
