# ADR 0008: Integer frames and rational rates in every contract

- Status: Accepted (2026-12-12)

## Context

The MVP spec makes a rational frame timebase a release gate (ENG-009). The draft Tantra schemas used float seconds, which drift (0.1 * 30 = 3.0000000000000004) and cannot represent 29.97 fps exactly.

## Decision

All positions and durations exchanged with the editor are integer frames on the sequence rate, given as a fraction (`{num: 30000, den: 1001}`). Media on other timebases uses `RationalTime` (value + rate). Transcripts use integer milliseconds. Seconds and timecode exist only where humans and the LLM read them; conversion is done once, deterministically, in `tantra-contracts/src/time.ts`, with explicit rounding.

## Consequences

- Frame-exact edits and verification (`time-001` eval at 29.97 fps).
- Drop-frame timecode is out of scope for the alpha (non-drop labels only).
- Every team converts with the same functions, so rounding never differs between systems.
