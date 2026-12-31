import { describe, expect, it } from "vitest";
import { engineRunDenied } from "@kalantra/tantra-editor-kalantra";
import { ENGINE_COMMANDS } from "@kalantra/tantra-tools";

describe("the catalog and the adapter agree (T-02)", () => {
  it("offers Tantra no command the adapter would refuse", () => {
    expect(ENGINE_COMMANDS.filter((c) => engineRunDenied(c.id)).map((c) => c.id)).toEqual([]);
  });
});
