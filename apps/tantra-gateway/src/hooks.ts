/**
 * Hooks for mounting the gateway, job and storage routes inside a backend
 * (INTEGRATION.md section 3.0): the backend decides who is calling and whether
 * a call is allowed; the routes stay the same.
 */
import type { ModelRoute, ModelUsage, MediaJobRequest } from "@kalantra/tantra-contracts";
import type { Provider } from "./config";

/** Who is calling, as the backend's own session check decided. */
export interface Principal {
  /** Stable id (a user, or a service). Also the rate-limit key. */
  readonly id: string;
  readonly [key: string]: unknown;
}

/** What a request touches, so the backend can check project access. */
export interface AccessScope {
  projectId?: string;
}

/**
 * Checks the request's credentials (a session cookie or bearer token) and
 * project access. Returns null to refuse with HTTP 401. When given, it replaces
 * the shared token and the "this machine only" rule.
 */
export type Authorize = (
  request: Request,
  scope: AccessScope,
) => Principal | null | Promise<Principal | null>;

/** A refusal from the backend's governance (local-only AI, consent, budget). */
export interface Denial {
  code: "PERMISSION_DENIED" | "BUDGET_EXCEEDED";
  message: string;
}

export interface ModelCall {
  /** Undefined when the gateway runs without `authorize`. */
  principal: Principal | undefined;
  route: ModelRoute;
  provider: Provider;
  model: string;
  traceId?: string;
}

export interface ModelGovernance {
  /** Before each provider call (a fallback model is checked again). Return a Denial to refuse. */
  beforeCall?(call: ModelCall): Denial | void | Promise<Denial | void>;
  /** After a call finished; usage carries the cost when the model's price is known. */
  afterCall?(call: ModelCall & { usage: ModelUsage }): void | Promise<void>;
  /**
   * Before a voice request reaches its provider (speech to text, or text to speech): audio and
   * text leave the machine as model prompts do, so the same consent and local-only rules apply.
   * Return a Denial to refuse.
   */
  beforeVoice?(call: {
    principal: Principal | undefined;
    kind: "transcribe" | "speech";
  }): Denial | void | Promise<Denial | void>;
}

export interface JobGovernance {
  /**
   * Before a job is submitted, with the cost the server estimated (never one
   * sent by the client). A resubmission with the same idempotencyKey is the
   * same job: count its cost once.
   */
  beforeSubmit?(submission: {
    principal: Principal | undefined;
    request: MediaJobRequest;
    estimatedCostUsd: number | undefined;
  }): Denial | void | Promise<Denial | void>;
}
