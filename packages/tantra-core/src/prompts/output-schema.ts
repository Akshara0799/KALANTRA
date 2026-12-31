import { z } from "zod";

/**
 * JSON Schema for a structured model response, in the most portable form:
 * closed objects only (enforced by z.strictObject at the call site), no
 * "$schema" keyword, plain enums instead of unions. Native structured outputs
 * differ between providers (Claude, Gemini); this subset is accepted by both.
 */
export function modelOutputSchema(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema, { target: "draft-07" }) as Record<
    string,
    unknown
  >;
  return rest;
}
