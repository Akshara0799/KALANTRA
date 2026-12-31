/**
 * Tool names in the alpha set, taken from the real registry so scenarios can
 * never reference a tool that does not exist (the scenario tests enforce it).
 *
 * LLM-facing argument conventions used in scenario expectations:
 * - times in seconds (`trimStartSec`, `atSec`, `toStartSec`, `durationSec`), on the
 *   sequence timeline unless the name says otherwise;
 * - targets as real IDs (`clip`, `clips`, `track`, `asset`, `transaction`): the
 *   runner maps the model's short handles back to IDs before matching.
 */
import { ALPHA_TOOL_SET } from "@kalantra/tantra-tools";

export const ALPHA_TOOLS: readonly string[] = ALPHA_TOOL_SET.map((t) => t.name).sort();

export const MUTATING_ALPHA_TOOLS: readonly string[] = ALPHA_TOOL_SET.filter((t) => t.actionClass !== "read")
  .map((t) => t.name)
  .sort();
