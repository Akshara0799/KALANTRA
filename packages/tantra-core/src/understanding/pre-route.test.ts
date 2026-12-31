import { describe, expect, it } from "vitest";
import { preRoute } from "./understand";

describe("preRoute (shared by typed and spoken input)", () => {
  it("approves with typed and transcribed phrasings while a plan waits", () => {
    for (const text of [
      "yes",
      "Yes, please.",
      "OK.",
      "go ahead",
      "apply that",
      "Yes, apply it!",
      "do it",
      "please proceed",
    ]) {
      expect(preRoute(text, true), text).toBe("approve");
    }
    expect(preRoute("yes", false)).toBeUndefined();
  });

  it("rejects with typed and transcribed phrasings while a plan waits", () => {
    for (const text of [
      "no",
      "No thanks.",
      "cancel that",
      "Don't apply it.",
      "do not apply",
      "never mind",
      "stop",
    ]) {
      expect(preRoute(text, true), text).toBe("reject");
    }
  });

  it("recognizes a plain undo in any punctuation", () => {
    for (const text of [
      "undo",
      "Undo that.",
      "please undo the last change",
      "Roll back, please.",
      "Can you undo that?",
      "Could you please undo it for me?",
    ]) {
      expect(preRoute(text, false), text).toBe("undo");
    }
  });

  it("recognizes a plain redo", () => {
    for (const text of ["redo", "Redo that.", "Can you redo it, please?", "redo the last change"]) {
      expect(preRoute(text, false), text).toBe("redo");
    }
    expect(preRoute("redo the intro with a faster cut", false)).toBeUndefined();
  });

  it("sends anything longer to understanding", () => {
    for (const text of [
      "yes and also trim the intro",
      "undo the trim on the demo clip",
      "no, trim the outro instead",
    ]) {
      expect(preRoute(text, true), text).toBeUndefined();
    }
  });
});
