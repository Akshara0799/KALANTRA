import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { tantraError } from "@kalantra/tantra-contracts";
import { PortError } from "@kalantra/tantra-core";

const execFileAsync = promisify(execFile);

/**
 * Runs ffmpeg with the given arguments. Throws a typed PortError on failure or abort.
 */
export async function defaultRunFfmpeg(args: string[], signal?: AbortSignal): Promise<void> {
  try {
    await execFileAsync("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", ...args], {
      ...(signal ? { signal } : {}),
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new PortError(tantraError("PROVIDER_TIMEOUT", "FFmpeg processing was aborted."));
    }
    throw new PortError(tantraError("JOB_FAILED", `FFmpeg failed: ${String(error)}`));
  }
}
