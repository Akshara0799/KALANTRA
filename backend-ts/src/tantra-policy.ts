/**
 * The permission check for Tantra's requests, run on the server too (docs/PRODUCTION_V1.md T-12).
 *
 * The panel decides before it acts; a different or modified client could skip that. What the
 * server can enforce is what no client can change: the project owner's cap on Tantra's autonomy
 * (`studio_governance.tantra_max_mode`). Requests the panel makes for Tantra say so
 * (`x-tantra-mode`; Studio actions also `x-tantra-action` and `x-tantra-approved`), and the server
 * runs the same mode matrix as the panel (`DEFAULT_POLICY`) with the stricter of the two modes.
 *
 * A request without these headers is the user acting directly, governed by their role as before:
 * the server cannot tell a person from a client that hides it is Tantra, and does not try.
 */
import {
  ActionClassSchema,
  DEFAULT_POLICY,
  type ActionClass,
  type AutonomyMode,
  type MediaJobKind,
} from "@kalantra/tantra-contracts";

export const TANTRA_MODES = ["assistant", "copilot", "autopilot"] as const satisfies readonly AutonomyMode[];
const RANK: Record<AutonomyMode, number> = { assistant: 0, copilot: 1, autopilot: 2 };

export function isMode(value: unknown): value is AutonomyMode {
  return typeof value === "string" && (TANTRA_MODES as readonly string[]).includes(value);
}

/** The stricter of the client's mode and the owner's cap. */
export function cappedMode(mode: AutonomyMode, cap: AutonomyMode): AutonomyMode {
  return RANK[mode] <= RANK[cap] ? mode : cap;
}

/** What a media job is, for the permission matrix. */
export function jobActionClass(kind: MediaJobKind): ActionClass {
  return kind === "audio.cleanup" || kind === "speech.transcribe" ? "paid_processing" : "paid_generation";
}

export function parseActionClass(value: unknown): ActionClass | undefined {
  const parsed = ActionClassSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

const DOING: Partial<Record<ActionClass, string>> = {
  share: "share the project",
  account: "change the project's settings",
  destructive_edit: "remove things",
  reversible_edit: "change the project",
  paid_generation: "generate media",
  paid_processing: "process media",
  export: "export",
  file_write: "write files",
};

/** Whether the server lets this Tantra request through, and why not. */
export function tantraDecision(input: {
  mode: AutonomyMode;
  cap: AutonomyMode;
  actionClass: ActionClass;
  approved: boolean;
}): { ok: true } | { ok: false; message: string } {
  const mode = cappedMode(input.mode, input.cap);
  const decision = DEFAULT_POLICY.modes[mode][input.actionClass];
  const doing = DOING[input.actionClass] ?? "do this";
  if (decision === "deny") {
    return {
      ok: false,
      message:
        mode === input.cap && RANK[input.cap] < RANK[input.mode]
          ? `This project's owner limits Tantra to ${input.cap} mode, so Tantra cannot ${doing} here.`
          : `Tantra cannot ${doing} in ${mode} mode.`,
    };
  }
  if (decision === "approve" && !input.approved) {
    return {
      ok: false,
      message:
        mode === input.cap && RANK[input.cap] < RANK[input.mode]
          ? `This project's owner has Tantra ask first (${input.cap} mode): it cannot ${doing} without your OK.`
          : `Tantra needs your OK to ${doing}.`,
    };
  }
  return { ok: true };
}
