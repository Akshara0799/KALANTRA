/**
 * StoragePort over HTTP: Tantra's conversation and action ledger kept on the
 * server, per project (INTEGRATION.md 3.4). Server side: `createStorageRoutes`
 * in @kalantra/tantra-gateway, mounted in the backend behind its session check.
 *
 * One client per open project. Keys must be `tantra:<projectId>:<name>`, the
 * form the session and the ledger use; anything else is refused before a request.
 * A stream read returns at most the newest 1000 records.
 */
import { tantraError, TantraErrorSchema } from "@kalantra/tantra-contracts";
import { PortError } from "../ports/errors";
import type { StoragePort } from "../ports/storage";

export interface HttpStorageOptions {
  baseUrl: string;
  projectId: string;
  fetch?: typeof fetch;
  /** Extra headers, e.g. the user's session; a function is called for every request. */
  headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);
  /** Time limit for each request. Default 10000 ms. */
  requestTimeoutMs?: number;
}

const NAME = /^[A-Za-z0-9_.-]{1,64}$/;
/** The server returns at most this many records per read: the newest ones. */
export const HTTP_STORAGE_MAX_READ = 1000;

export function createHttpStorage(options: HttpStorageOptions): StoragePort {
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const root = `${options.baseUrl.replace(/\/$/, "")}/v1/projects/${encodeURIComponent(options.projectId)}/tantra`;
  const prefix = `tantra:${options.projectId}:`;

  const nameOf = (key: string): string => {
    const name = key.startsWith(prefix) ? key.slice(prefix.length) : "";
    if (!NAME.test(name)) {
      throw new PortError(
        tantraError("INVALID_ARGUMENT", `Storage key "${key}" is not "${prefix}<name>" for this project.`),
      );
    }
    return encodeURIComponent(name);
  };

  const call = async (path: string, init: RequestInit = {}): Promise<Response> => {
    const extra = typeof options.headers === "function" ? await options.headers() : (options.headers ?? {});
    let response: Response;
    try {
      response = await fetchImpl(`${root}${path}`, {
        ...init,
        headers: { ...(init.body ? { "content-type": "application/json" } : {}), ...extra },
        signal: AbortSignal.timeout(options.requestTimeoutMs ?? 10_000),
      });
    } catch (error) {
      const timedOut = error instanceof Error && error.name === "TimeoutError";
      throw new PortError({
        ...tantraError(
          timedOut ? "PROVIDER_TIMEOUT" : "TOOL_UNAVAILABLE",
          timedOut ? "Tantra storage did not answer in time." : "Could not reach Tantra storage.",
        ),
        retryable: true,
      });
    }
    if (response.ok) return response;
    const body = (await response.json().catch(() => undefined)) as { error?: unknown } | undefined;
    const parsed = TantraErrorSchema.safeParse(body?.error);
    throw new PortError(
      parsed.success
        ? parsed.data
        : {
            ...tantraError("INTERNAL_ERROR", `Tantra storage answered HTTP ${response.status}.`),
            retryable: response.status >= 500,
          },
    );
  };

  return {
    async get<T>(key: string) {
      const body = (await (await call(`/values/${nameOf(key)}`)).json()) as { value?: T };
      return body.value;
    },
    async set<T>(key: string, value: T) {
      await call(`/values/${nameOf(key)}`, { method: "PUT", body: JSON.stringify({ value }) });
    },
    async delete(key: string) {
      await call(`/values/${nameOf(key)}`, { method: "DELETE" });
    },
    async append<T>(stream: string, record: T) {
      await call(`/streams/${nameOf(stream)}`, { method: "POST", body: JSON.stringify({ record }) });
    },
    async read<T>(stream: string, readOptions?: { limit?: number }) {
      const limit = `?limit=${Math.max(1, Math.min(readOptions?.limit ?? HTTP_STORAGE_MAX_READ, HTTP_STORAGE_MAX_READ))}`;
      const body = (await (await call(`/streams/${nameOf(stream)}${limit}`)).json()) as { records?: T[] };
      return body.records ?? [];
    },
  };
}
