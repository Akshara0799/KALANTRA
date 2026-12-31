import { describe, expect, it } from "vitest";
import { toManifest, ToolManifestSchema, type AnyTool, type ToolContext } from "@kalantra/tantra-contracts";
import { createToolRegistry } from "../registry";
import { STUDIO_TOOLS } from "../studio/studio";
import { ENGINE_COMMANDS } from "./catalog.generated";
import { catalogCommand, commandHints, EDITOR_REACH_TOOLS, findCommands, TOOL_FOR_CLASS } from "./general";

const ctx = {} as ToolContext;
const tool = (name: string) => EDITOR_REACH_TOOLS.find((t) => t.name === name)!;
const issues = (t: AnyTool, input: unknown) => t.preconditions?.(t.input.parse(input) as never, ctx) ?? [];

describe("the engine command catalog (T-01, T-10)", () => {
  it("gives every command one action class with a general tool to run it", () => {
    expect(ENGINE_COMMANDS.length).toBeGreaterThan(800);
    for (const c of ENGINE_COMMANDS) expect(TOOL_FOR_CLASS[c.actionClass], c.id).toBeDefined();
    expect(new Set(ENGINE_COMMANDS.map((c) => c.id)).size).toBe(ENGINE_COMMANDS.length);
  });

  it("leaves out what Tantra must never run", () => {
    for (const id of ["history.commit", "edit.undo", "edit.redo", "file.open", "prefs.set", "command.list"]) {
      expect(catalogCommand(id), id).toBeUndefined();
    }
  });

  it("judges common commands as what they are", () => {
    expect(catalogCommand("playhead.start")?.actionClass).toBe("navigate");
    expect(catalogCommand("markers.add")?.actionClass).toBe("reversible_edit");
    expect(catalogCommand("markers.clearAll")?.actionClass).toBe("destructive_edit");
    expect(catalogCommand("lumetri.applyPreset")?.actionClass).toBe("reversible_edit");
    expect(catalogCommand("export.queue.start")?.actionClass).toBe("export");
    expect(catalogCommand("export.presets.list")?.actionClass).toBe("read");
    expect(catalogCommand("file.save")?.actionClass).toBe("file_write");
  });
});

describe("general editor tools (T-02, T-03)", () => {
  it.each(EDITOR_REACH_TOOLS.map((t) => [t.name, t] as const))(
    "%s has a valid manifest and a runnable example",
    (_n, t) => {
      expect(ToolManifestSchema.safeParse(toManifest(t)).success).toBe(true);
      for (const example of t.examples) {
        expect(t.input.safeParse(example.input).success).toBe(true);
        expect(issues(t, example.input)).toEqual([]);
      }
    },
  );

  it("registers with the typed and studio tools, each verified (Rule 5)", () => {
    expect(() => createToolRegistry([...EDITOR_REACH_TOOLS, ...STUDIO_TOOLS])).not.toThrow();
  });

  it("refuses a command of another class, naming the right tool", () => {
    const [wrong] = issues(tool("editor.run_edit"), {
      command: "markers.clearAll",
      params: { target: "program" },
    });
    expect(wrong).toMatchObject({ code: "WRONG_TOOL", blocking: true });
    expect(wrong!.message).toContain("editor.run_destructive");
    expect(issues(tool("ui.run"), { command: "export.queue.start" })[0]?.code).toBe("WRONG_TOOL");
  });

  it("refuses a command that is not in the catalog", () => {
    expect(issues(tool("editor.run_edit"), { command: "history.commit" })[0]?.code).toBe("UNKNOWN_COMMAND");
    expect(issues(tool("editor.query"), { command: "made.up" })[0]?.code).toBe("UNKNOWN_COMMAND");
  });

  it("compiles to one engine command with its parameters", () => {
    const t = tool("editor.run_edit");
    if (t.binding.kind !== "editor") throw new Error("not an editor tool");
    const input = t.input.parse({ command: "markers.add", params: { target: "program", name: "Here" } });
    expect(t.binding.compile(input as never, ctx)).toEqual([
      { type: "engine.run", command: "markers.add", params: { target: "program", name: "Here" } },
    ]);
    const nav = tool("ui.navigate");
    if (nav.binding.kind !== "editor") throw new Error("not an editor tool");
    expect(nav.binding.compile({ page: "Color", tab: "curves" } as never, ctx)).toEqual([
      { type: "engine.run", command: "kalantra.ui.navigate", params: { page: "Color", tab: "curves" } },
    ]);
  });

  it("finds commands by words, with the tool that runs each", async () => {
    const found = findCommands("add marker");
    expect(found[0]?.id.startsWith("markers.add")).toBe(true);
    expect(
      findCommands("marker", "destructive_edit").every((c) => c.actionClass === "destructive_edit"),
    ).toBe(true);
    const t = tool("editor.find_commands");
    if (t.binding.kind !== "read") throw new Error("not a read tool");
    const rows = (await t.binding.run(t.input.parse({ query: "add marker" }) as never, ctx)) as Array<{
      runWith: string;
    }>;
    expect(rows[0]?.runWith).toBe("editor.run_edit");
  });

  it("answers a read-only command through the editor, or says it cannot", async () => {
    const t = tool("editor.query");
    if (t.binding.kind !== "read") throw new Error("not a read tool");
    const input = t.input.parse({ command: "captions.list" }) as never;
    expect(await t.binding.run(input, ctx)).toEqual({
      error: "This editor does not answer commands to Tantra.",
    });
    const asked: string[] = [];
    const query = (command: string) => {
      asked.push(command);
      return Promise.resolve([{ text: "Hello" }]);
    };
    expect(await t.binding.run(input, { ...ctx, query })).toEqual([{ text: "Hello" }]);
    expect(asked).toEqual(["captions.list"]);
  });

  it("checks that showing a page changed nothing in the project", () => {
    const nav = tool("ui.navigate");
    const none = { clipsCreated: [], clipsDeleted: [], clipsModified: [] };
    const verify = (changes: typeof none) =>
      nav.verify!({ input: { page: "Color" }, changes, before: {}, after: {} } as never);
    expect(verify(none).passed).toBe(true);
    expect(verify({ ...none, clipsModified: ["c1"] as never }).passed).toBe(false);
  });
});

describe("command hints for the planner", () => {
  it("ranks the command a request names first", () => {
    const first = (request: string) => findCommands(request, undefined, 1)[0]?.id;
    expect(first("Move the playhead to the start of the sequence")).toBe("playhead.start");
    expect(first("Add a marker named Check here at the playhead")).toBe("markers.add");
    expect(findCommands("What markers are on the sequence?", undefined, 6).map((c) => c.id)).toContain(
      "markers.find",
    );
  });

  it("folds variants into the command they vary", () => {
    const ids = findCommands("add a marker", undefined, 10).map((c) => c.id);
    expect(ids).toContain("markers.add");
    expect(ids.some((id) => id.startsWith("markers.add."))).toBe(false);
  });

  it("lists each command with the tool that runs it, and nothing for empty words", () => {
    const text = commandHints("go to the start of the sequence")!;
    expect(text).toContain('playhead.start "Go to Sequence Start" {} -> ui.run');
    expect(commandHints("please do it now")).toBeUndefined();
  });
});

describe("studio actions the app runs (file moves)", () => {
  const studio = (name: string) => STUDIO_TOOLS.find((t) => t.name === name)!;
  const call = (name: string, input: unknown, snapshot: unknown = {}) => {
    const t = studio(name);
    if (t.binding.kind !== "studio") throw new Error("not a studio tool");
    return t.binding.call(t.input.parse(input) as never, { snapshot } as never);
  };

  it("asks the app, not the backend, with the action's parameters", () => {
    expect(call("studio.save_revision", { label: "Picture lock" })).toEqual({
      method: "APP",
      path: "studio.saveRevision",
      body: { label: "Picture lock" },
    });
    expect(call("studio.send_clip", { asset: "12" })).toEqual({
      method: "APP",
      path: "studio.sendClip",
      body: { item: 12 },
    });
    expect(call("studio.add_library_file_to_bin", { file: "f1" })).toMatchObject({
      path: "studio.addToBin",
      body: { file: "f1" },
    });
    expect(call("studio.set_editing_lock", { on: false })).toMatchObject({
      path: "studio.setEditing",
      body: { on: false },
    });
  });

  it("sharing asks; bringing a file into the bin is an edit", () => {
    expect(studio("studio.save_revision").actionClass).toBe("share");
    expect(studio("studio.send_clip").actionClass).toBe("share");
    expect(studio("studio.send_review_copy").actionClass).toBe("share");
    expect(studio("studio.add_library_file_to_bin").actionClass).toBe("reversible_edit");
  });

  it("sends only a clip of this project's bin", () => {
    const t = studio("studio.send_clip");
    const snapshot = { assets: [{ id: "12", name: "Interview" }] } as never;
    expect(t.preconditions!({ asset: "12" } as never, { snapshot } as never)).toEqual([]);
    expect(t.preconditions!({ asset: "99" } as never, { snapshot } as never)[0]?.code).toBe(
      "ASSET_NOT_FOUND",
    );
  });

  it("checks the answer: a revision id, a library file, a file in the bin", () => {
    const verify = (name: string, response: unknown) =>
      studio(name).verify!({ input: { label: "v1", on: true }, response, changes: {} } as never).passed;
    expect(verify("studio.save_revision", { id: "r1" })).toBe(true);
    expect(verify("studio.save_revision", {})).toBe(false);
    expect(verify("studio.send_clip", { filename: "a.mov" })).toBe(true);
    expect(verify("studio.add_library_file_to_bin", { path: "/m/a.mov" })).toBe(true);
    expect(verify("studio.add_library_file_to_bin", {})).toBe(false);
  });
});

describe("taking studio actions back (T-13)", () => {
  const undoOf = (name: string, input: unknown, response: unknown) => {
    const t = STUDIO_TOOLS.find((x) => x.name === name)!;
    return t.studioUndo?.({ input: t.input.parse(input), response, changes: {} } as never);
  };

  it("revokes a link it made, removes a member it invited or a file it sent, releases a lock it took", () => {
    expect(undoOf("studio.create_review_link", { label: "c" }, { id: "L1" })).toEqual({
      method: "POST",
      path: "/api/v1/projects/{project}/review/links/L1/revoke",
    });
    expect(undoOf("studio.invite_member", { name: "P", email: "p@x.test" }, { id: "m1" })).toEqual({
      method: "DELETE",
      path: "/api/v1/projects/{project}/collaborators/m1",
    });
    expect(undoOf("studio.send_clip", { asset: "12" }, { id: "f9" })).toMatchObject({
      method: "DELETE",
      path: "/api/v1/projects/{project}/media/f9",
    });
    expect(undoOf("studio.send_review_copy", {}, { id: "f8" })).toMatchObject({
      path: "/api/v1/projects/{project}/media/f8",
    });
    expect(undoOf("studio.set_editing_lock", { on: true }, {})).toEqual({
      method: "APP",
      path: "studio.setEditing",
      body: { on: false },
    });
  });

  it("has nothing to run when it cannot be taken back, or the answer has no usable id", () => {
    expect(undoOf("studio.save_revision", { label: "v1" }, { id: "r1" })).toBeUndefined();
    expect(undoOf("studio.set_editing_lock", { on: false }, {})).toBeUndefined();
    expect(undoOf("studio.create_review_link", { label: "c" }, { id: "../../evil" })).toBeUndefined();
    expect(undoOf("studio.invite_member", { name: "P", email: "p@x.test" }, {})).toBeUndefined();
  });
});
