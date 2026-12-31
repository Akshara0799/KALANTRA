import { describe, expect, it } from "vitest";
import { ToolManifestSchema, type AnyTool } from "@kalantra/tantra-contracts";
import { ALPHA_TOOL_SET, createToolRegistry, toManifest } from "./registry";
import { trimClip } from "./timeline/trim-clip";

describe("tool registry", () => {
  const registry = createToolRegistry();

  it("lists tools sorted by name, for byte-stable prompts", () => {
    const names = registry.list().map((t) => t.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
    expect(names).toHaveLength(ALPHA_TOOL_SET.length);
  });

  it.each(ALPHA_TOOL_SET.map((t) => [t.name, t] as const))(
    "%s has a valid manifest and examples",
    (_name, tool) => {
      expect(ToolManifestSchema.safeParse(toManifest(tool)).success).toBe(true);
      expect(tool.examples.length).toBeGreaterThan(0);
      for (const example of tool.examples) expect(tool.input.safeParse(example.input).success).toBe(true);
      for (const field of Object.keys(tool.refs)) {
        expect(Object.keys(toManifest(tool).inputJsonSchema.properties as object)).toContain(field);
      }
    },
  );

  it("rejects a mutating tool without verify (Rule 5)", () => {
    const unverified = { ...trimClip, name: "timeline.unverified", verify: undefined } as AnyTool;
    expect(() => createToolRegistry([unverified])).toThrow(/no verify function/);
  });

  it("rejects duplicate names", () => {
    expect(() => createToolRegistry([trimClip, trimClip])).toThrow(/Duplicate/);
  });
});
