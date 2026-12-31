import { describe, expect, it } from "vitest";
import type { Reference } from "../understanding/understand";
import { referencesToResolve } from "./reference-resolver";

const ref = (
  text: string,
  form: Reference["form"],
  candidates: string[] = [],
  kind: Reference["kind"] = "clip",
): Reference => ({
  text,
  kind,
  form,
  plural: false,
  candidates,
});

const texts = (refs: Reference[]) => refs.map((r) => r.text);

describe("referencesToResolve", () => {
  it("drops every reference of a request judged unsupported", () => {
    const u = {
      kind: "unsupported",
      intents: ["unsupported"],
      references: [ref("my clip", "pronoun", ["C1", "C2"])],
    };
    expect(referencesToResolve(u, "Generate a 3D animated dragon flying over my clip.")).toEqual([]);
  });

  it("drops phrases that mean the whole project", () => {
    const u = {
      kind: "edit",
      intents: ["music_generation"],
      references: [
        ref("this video", "deictic"),
        ref("the whole project", "named"),
        ref("this 50-second project", "deictic"),
        ref("the intro video", "named"),
      ],
    };
    const request =
      "Generate music for this video, the whole project, this 50-second project, not the intro video.";
    expect(texts(referencesToResolve(u, request))).toEqual(["the intro video"]);
  });

  it("drops phrases inside a spoken-content clause, keeps the rest", () => {
    const u = {
      kind: "edit",
      intents: ["speech_lookup", "timeline_edit"],
      references: [ref("the product", "named"), ref("the introduction", "named", ["C1"])],
    };
    const request = "Find the section where I discuss the product and move it before the introduction.";
    expect(texts(referencesToResolve(u, request))).toEqual(["the introduction"]);
  });

  it("drops a reference that contains the spoken clause", () => {
    const u = {
      kind: "edit",
      intents: ["speech_lookup", "timeline_edit"],
      references: [ref("the part where I talk about pricing", "named", ["C2", "C3"])],
    };
    expect(referencesToResolve(u, "Move the part where I talk about pricing to the very beginning.")).toEqual(
      [],
    );
  });

  it("keeps ordinary named references that mention talking", () => {
    const u = {
      kind: "edit",
      intents: ["timeline_edit"],
      references: [ref("the talk clip", "named", ["C2"])],
    };
    expect(texts(referencesToResolve(u, "Trim the talk clip by 2 seconds."))).toEqual(["the talk clip"]);
  });

  it("drops 'it' that names media generated in the same message", () => {
    const u = {
      kind: "edit",
      intents: ["music_generation", "timeline_edit"],
      references: [ref("it", "pronoun", [], "asset"), ref("A2", "named", ["T3"], "track")],
    };
    const request = "Generate calm background music and put it on A2 at 20 seconds.";
    expect(texts(referencesToResolve(u, request))).toEqual(["A2"]);
  });

  it("keeps 'it' that points at earlier media ('make it slower')", () => {
    const u = {
      kind: "edit",
      intents: ["music_generation"],
      references: [ref("it", "pronoun", [], "asset")],
    };
    expect(texts(referencesToResolve(u, "Make it slower."))).toEqual(["it"]);
  });

  it("keeps a pronoun that has candidates, and pronouns in edits that create nothing", () => {
    const withCandidates = {
      kind: "edit",
      intents: ["music_generation", "timeline_edit"],
      references: [ref("it", "pronoun", ["M2"], "asset")],
    };
    expect(texts(referencesToResolve(withCandidates, "Generate a new version and put it on A2."))).toEqual([
      "it",
    ]);
    const noCreation = { kind: "edit", intents: ["timeline_edit"], references: [ref("it", "pronoun")] };
    expect(texts(referencesToResolve(noCreation, "Make a cut and move it to the end."))).toEqual(["it"]);
  });
});
