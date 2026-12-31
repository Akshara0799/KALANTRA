import { describe, expect, it } from "vitest";
import { FPS } from "@kalantra/tantra-contracts";
import { matchArgs } from "./match";

const r = FPS["30"];

describe("matchArgs", () => {
  it("compares *Sec fields at frame precision and other numbers exactly", () => {
    expect(matchArgs({ atSec: 12.4999 }, { atSec: 12.5 }, r)).toEqual([]);
    expect(matchArgs({ atSec: 12.6 }, { atSec: 12.5 }, r)).toHaveLength(1);
    expect(matchArgs({ volumePercent: 25.4 }, { volumePercent: 25 }, r)).toHaveLength(1);
  });

  it("supports $contains, $includes and $oneOf", () => {
    expect(matchArgs({ mood: "Dark, Suspenseful" }, { mood: { $contains: "suspense" } }, r)).toEqual([]);
    expect(matchArgs({ ops: ["a", "b", "c"] }, { ops: { $includes: ["c", "a"] } }, r)).toEqual([]);
    expect(matchArgs({ ops: ["a"] }, { ops: { $includes: ["a", "b"] } }, r)).toHaveLength(1);
    expect(matchArgs({ atSec: 38 }, { atSec: { $oneOf: [25, 38] } }, r)).toEqual([]);
  });

  it("treats missing fields as mismatches", () => {
    expect(matchArgs({}, { clip: "c1" }, r)).toEqual([{ field: "clip", expected: "c1", actual: undefined }]);
  });
});
