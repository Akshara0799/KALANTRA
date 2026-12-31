import type { ActionClass, AutonomyMode, StudioCall } from "@kalantra/tantra-contracts";

/**
 * Who asks, for the server's own check (T-12): the mode Tantra runs in, what the request does,
 * and whether the user approved the plan it belongs to. Sent with Tantra's requests so the
 * backend can apply the project owner's cap on Tantra.
 */
export interface StudioCallContext {
  mode: AutonomyMode;
  actionClass: ActionClass;
  approved: boolean;
}

/**
 * StudioPort: Tantra's requests to Kalantra Studio (backend-ts) for studio tools (review links,
 * invites, revisions, the media library, the AI policy), made with the signed-in session.
 * `{project}` in a path is the Kalantra Studio project linked to the open editor project.
 * Rejects with the backend's reason when it refuses; an error with `code: "PERMISSION_DENIED"` is a
 * refusal by role or by the owner's cap (not re-planned).
 */
export interface StudioPort {
  call(call: StudioCall, context?: StudioCallContext): Promise<unknown>;
}
