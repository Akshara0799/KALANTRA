/**
 * Kalantra Studio actions as Tantra tools (docs/PRODUCTION_V1.md T-04): review links and comments,
 * the team, revisions, the media library, the project's AI policy and alerts. They are requests to
 * backend-ts through the signed-in session (StudioPort), judged by the same permission engine:
 * giving people access is `share`, changing governance is `account`, both always asked for.
 *
 * Actions that move files run in the app (StudioCall `method: "APP"`): saving a revision, sending a
 * clip or the review copy, bringing a library file into the bin, the editing lock. Not offered:
 * opening a revision (it replaces the project under the running plan) and relinking missing media
 * (the Media page's guided steps).
 */
import { z } from "zod";
import { defineTool, findAsset, type AnyTool, type StudioCall } from "@kalantra/tantra-contracts";
import { blocking, check, ref, verdict } from "../common";

const P = "/api/v1/projects/{project}";
const id = (what: string) =>
  z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/)
    .describe(`The ${what}'s id, from the list tool.`);

/** An id from an answer, safe to put in a path; undefined otherwise. */
const answerId = (response: unknown): string | undefined => {
  const value = obj(response).id;
  const text = typeof value === "number" ? String(value) : value;
  return typeof text === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(text) ? text : undefined;
};

/** The answer as an object (read tools hand it to the model as it is). */
const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" ? (v as Record<string, unknown>) : {};

function readTool(options: {
  name: string;
  summary: string;
  whenToUse: string;
  call: StudioCall;
  request: string;
}): AnyTool {
  return defineTool({
    name: options.name,
    version: "1.0.0",
    owner: "tantra",
    category: "studio",
    summary: options.summary,
    whenToUse: options.whenToUse,
    actionClass: "read",
    input: z.object({}),
    refs: {},
    binding: { kind: "studio", call: () => options.call },
    describeEffect: () => options.summary,
    examples: [{ request: options.request, input: {} }],
  });
}

export const listReviewLinks = readTool({
  name: "studio.list_review_links",
  summary: "List the project's review links (label, expiry, revoked).",
  whenToUse: "'Which review links are open?' Before revoking one.",
  call: { method: "GET", path: `${P}/review/links` },
  request: "Which review links are still open?",
});

export const listReviewComments = readTool({
  name: "studio.list_review_comments",
  summary: "List reviewers' comments on the project (who, when in the cut, text, resolved).",
  whenToUse: "'What did the client say?', 'any open notes?'.",
  call: { method: "GET", path: `${P}/review/comments` },
  request: "What did the reviewers say?",
});

export const listMembers = readTool({
  name: "studio.list_members",
  summary: "List the project's team: names, emails, roles, whether they joined.",
  whenToUse: "'Who is on this project?' Before changing a role or removing someone.",
  call: { method: "GET", path: `${P}/collaborators` },
  request: "Who can see this project?",
});

export const listRevisions = readTool({
  name: "studio.list_revisions",
  summary: "List the project's revisions on Kalantra Studio (label, author, date).",
  whenToUse: "'What revisions are there?', 'when was the last one saved?'.",
  call: { method: "GET", path: `${P}/revisions` },
  request: "List the saved revisions.",
});

export const listSharedProjects = readTool({
  name: "studio.list_shared_projects",
  summary: "List the projects other people shared with this account, with roles and latest revisions.",
  whenToUse: "'What projects do I have access to?'.",
  call: { method: "GET", path: "/api/v1/shared-projects" },
  request: "Which projects are shared with me?",
});

export const listLibrary = readTool({
  name: "studio.list_library",
  summary: "List the project's shared media library on Kalantra Studio (files, sizes, tags).",
  whenToUse: "'What's in the shared library?' Before removing a file.",
  call: { method: "GET", path: `${P}/media` },
  request: "What files are in the team library?",
});

export const getAiPolicy = readTool({
  name: "studio.get_ai_policy",
  summary: "Read the project's AI policy: cloud consent, local-only, budget and this month's spend.",
  whenToUse: "'How much have we spent on AI?', 'is cloud AI allowed?'.",
  call: { method: "GET", path: `${P}/governance` },
  request: "How much of the AI budget is left?",
});

export const listAlerts = readTool({
  name: "studio.list_alerts",
  summary: "List alerts for this account: failed sign-ins, budget and cap warnings, server errors.",
  whenToUse: "'Any alerts?', 'did we hit the budget?'.",
  call: { method: "GET", path: "/api/v1/alerts" },
  request: "Do I have any alerts?",
});

export const createReviewLink = defineTool({
  name: "studio.create_review_link",
  version: "1.0.0",
  owner: "tantra",
  category: "studio",
  summary: "Create a review link people open without an account (watch the review copy, comment, approve).",
  whenToUse: "'Share this cut with the client', 'make a review link for a week'.",
  whenNotToUse: "Inviting a teammate to edit: studio.invite_member.",
  actionClass: "share",
  input: z.object({
    label: z.string().min(1).max(120).describe("Shown to reviewers, e.g. the client's name or the cut."),
    days: z.number().int().min(1).max(90).default(7).describe("How long the link works."),
    allowDownload: z.boolean().default(false).describe("Whether reviewers may download the review copy."),
    watermark: z.boolean().default(true).describe("Draw 'REVIEW COPY' over the reviewer's player."),
  }),
  refs: {},
  binding: {
    kind: "studio",
    call: (i) => ({
      method: "POST",
      path: `${P}/review/links`,
      body: {
        label: i.label,
        expires_hours: i.days * 24,
        allow_download: i.allowDownload,
        watermark: i.watermark,
      },
    }),
  },
  describeEffect: (i) =>
    `Create a ${i.days}-day review link "${i.label}"${i.allowDownload ? ", downloads allowed" : ""}${i.watermark ? ", watermarked" : ""}. Anyone with the link can watch and comment.`,
  verify: ({ response }) => {
    const r = obj(response);
    return verdict([
      check("link created", typeof r.share_path === "string", "a review address", r.share_path ?? "none"),
    ]);
  },
  outputNames: ["link"],
  outputs: ({ response }) => ({ link: String(obj(response).id ?? "") }),
  studioUndo: ({ response }) => {
    const link = answerId(response);
    return link ? { method: "POST", path: `${P}/review/links/${link}/revoke` } : undefined;
  },
  examples: [
    { request: "Make a review link for the client for 3 days.", input: { label: "Client", days: 3 } },
  ],
});

export const revokeReviewLink = defineTool({
  name: "studio.revoke_review_link",
  version: "1.0.0",
  owner: "tantra",
  category: "studio",
  summary: "Revoke a review link: it stops working at once.",
  whenToUse: "'Turn off the client's link', 'revoke the old review links'.",
  actionClass: "share",
  input: z.object({ link: id("review link") }),
  refs: {},
  binding: { kind: "studio", call: (i) => ({ method: "POST", path: `${P}/review/links/${i.link}/revoke` }) },
  describeEffect: (i) => `Revoke review link ${i.link}.`,
  verify: ({ response }) =>
    verdict([check("link revoked", obj(response).ok !== false, "revoked", JSON.stringify(response ?? null))]),
  examples: [{ request: "Revoke the client's review link.", input: { link: "a1b2c3" } }],
});

export const resolveReviewComment = defineTool({
  name: "studio.resolve_review_comment",
  version: "1.0.0",
  owner: "tantra",
  category: "studio",
  summary: "Mark a reviewer's comment as resolved.",
  whenToUse: "'Mark the client's note about the title as done'.",
  actionClass: "reversible_edit",
  input: z.object({ comment: id("comment") }),
  refs: {},
  binding: {
    kind: "studio",
    call: (i) => ({ method: "POST", path: `${P}/review/comments/${i.comment}/resolve`, body: {} }),
  },
  describeEffect: (i) => `Mark comment ${i.comment} resolved.`,
  verify: ({ response }) =>
    verdict([
      check(
        "comment resolved",
        obj(response).resolved !== false,
        "resolved",
        JSON.stringify(response ?? null),
      ),
    ]),
  examples: [{ request: "Mark that note as resolved.", input: { comment: "c1" } }],
});

export const inviteMember = defineTool({
  name: "studio.invite_member",
  version: "1.0.0",
  owner: "tantra",
  category: "studio",
  summary:
    "Invite someone to the project as editor or reviewer: makes a one-time invite code (no email is sent).",
  whenToUse: "'Invite Priya as an editor', 'add the client as a reviewer'.",
  whenNotToUse: "Sharing a cut with someone who should not join the project: studio.create_review_link.",
  actionClass: "share",
  input: z.object({
    name: z.string().min(1).max(120),
    email: z.string().email().max(254),
    role: z
      .enum(["editor", "reviewer"])
      .default("reviewer")
      .describe("editor can change the project; reviewer only reads."),
  }),
  refs: {},
  // An address from a comment or a file name is not the user asking to invite it.
  userWords: ["email"],
  studioUndo: ({ response }) => {
    const member = answerId(response);
    return member ? { method: "DELETE", path: `${P}/collaborators/${member}` } : undefined;
  },
  binding: {
    kind: "studio",
    call: (i) => ({
      method: "POST",
      path: `${P}/collaborators`,
      body: { name: i.name, email: i.email, role: i.role },
    }),
  },
  describeEffect: (i) =>
    `Invite ${i.name} (${i.email}) as ${i.role}. Their invite code is shown once; send it to them yourself.`,
  verify: ({ response }) => {
    const code = obj(response).invite_code;
    return verdict([
      check(
        "invite code (send it to them; shown once)",
        typeof code === "string",
        "an invite code",
        typeof code === "string" ? code : "none",
      ),
    ]);
  },
  examples: [
    {
      request: "Invite Priya as an editor.",
      input: { name: "Priya", email: "priya@example.com", role: "editor" },
    },
  ],
});

export const setMemberRole = defineTool({
  name: "studio.set_member_role",
  version: "1.0.0",
  owner: "tantra",
  category: "studio",
  summary: "Change a team member's role (editor or reviewer).",
  whenToUse: "'Make Sam a reviewer', 'let Priya edit'.",
  actionClass: "share",
  input: z.object({ member: id("member"), role: z.enum(["editor", "reviewer"]) }),
  refs: {},
  binding: {
    kind: "studio",
    call: (i) => ({ method: "PATCH", path: `${P}/collaborators/${i.member}`, body: { role: i.role } }),
  },
  describeEffect: (i) => `Make member ${i.member} ${i.role === "editor" ? "an editor" : "a reviewer"}.`,
  verify: ({ input: i, response }) =>
    verdict([check("role", obj(response).role === i.role, i.role, obj(response).role ?? "none")]),
  examples: [{ request: "Make Sam a reviewer.", input: { member: "m1", role: "reviewer" } }],
});

export const removeMember = defineTool({
  name: "studio.remove_member",
  version: "1.0.0",
  owner: "tantra",
  category: "studio",
  summary: "Remove someone from the project's team (their locks go too).",
  whenToUse: "'Remove Sam from the project'.",
  actionClass: "share",
  input: z.object({ member: id("member") }),
  refs: {},
  binding: { kind: "studio", call: (i) => ({ method: "DELETE", path: `${P}/collaborators/${i.member}` }) },
  describeEffect: (i) => `Remove member ${i.member} from the project.`,
  verify: ({ response }) =>
    verdict([check("removed", obj(response).ok !== false, "removed", JSON.stringify(response ?? null))]),
  examples: [{ request: "Remove Sam from the project.", input: { member: "m1" } }],
});

export const removeLibraryFile = defineTool({
  name: "studio.remove_library_file",
  version: "1.0.0",
  owner: "tantra",
  category: "studio",
  summary: "Remove a file from the project's shared media library (copies already in bins stay).",
  whenToUse: "'Delete the old interview take from the team library'.",
  actionClass: "destructive_edit",
  input: z.object({ file: id("library file") }),
  refs: {},
  binding: { kind: "studio", call: (i) => ({ method: "DELETE", path: `${P}/media/${i.file}` }) },
  describeEffect: (i) => `Remove library file ${i.file} from Kalantra Studio.`,
  verify: ({ response }) =>
    verdict([check("removed", obj(response).ok !== false, "removed", JSON.stringify(response ?? null))]),
  examples: [{ request: "Remove that file from the library.", input: { file: "f1" } }],
});

export const setAiPolicy = defineTool({
  name: "studio.set_ai_policy",
  version: "1.0.0",
  owner: "tantra",
  category: "studio",
  summary:
    "Change the project's AI policy: cloud consent, local-only, monthly budget, the most Tantra may do on its own (owner only).",
  whenToUse:
    "'Raise the AI budget to $80', 'turn on local-only AI', 'allow cloud AI', 'Tantra should always ask first here'.",
  actionClass: "account",
  input: z.object({
    cloudConsent: z
      .boolean()
      .optional()
      .describe("Allow cloud AI (sends clip names, transcripts and prompts to providers)."),
    localOnlyAi: z.boolean().optional(),
    localOnlyProject: z.boolean().optional(),
    monthlyBudgetUsd: z.number().min(0).max(100_000).optional(),
    tantraMaxMode: z
      .enum(["assistant", "copilot", "autopilot"])
      .optional()
      .describe(
        "The most Tantra may do in this project: assistant only suggests, copilot asks first, autopilot may act.",
      ),
  }),
  refs: {},
  binding: {
    kind: "studio",
    call: (i) => ({
      method: "PATCH",
      path: `${P}/governance`,
      body: {
        ...(i.cloudConsent !== undefined ? { cloud_consent_granted: i.cloudConsent } : {}),
        ...(i.localOnlyAi !== undefined ? { local_only_ai: i.localOnlyAi } : {}),
        ...(i.localOnlyProject !== undefined ? { local_only_project: i.localOnlyProject } : {}),
        ...(i.monthlyBudgetUsd !== undefined ? { monthly_budget_usd: i.monthlyBudgetUsd } : {}),
        ...(i.tantraMaxMode !== undefined ? { tantra_max_mode: i.tantraMaxMode } : {}),
      },
    }),
  },
  describeEffect: (i) =>
    [
      i.cloudConsent !== undefined ? `cloud AI ${i.cloudConsent ? "allowed" : "not allowed"}` : "",
      i.localOnlyAi !== undefined ? `local-only AI ${i.localOnlyAi ? "on" : "off"}` : "",
      i.localOnlyProject !== undefined ? `local-only project ${i.localOnlyProject ? "on" : "off"}` : "",
      i.monthlyBudgetUsd !== undefined ? `monthly AI budget $${i.monthlyBudgetUsd.toFixed(2)}` : "",
    ]
      .filter(Boolean)
      .join(", ")
      .replace(/^./, (c) => `Set the project's AI policy: ${c}`) + ". It applies to everyone on the project.",
  verify: ({ input: i, response }) => {
    const r = obj(response);
    const checks = [];
    if (i.cloudConsent !== undefined)
      checks.push(
        check(
          "cloud consent",
          r.cloud_consent_granted === i.cloudConsent,
          i.cloudConsent,
          r.cloud_consent_granted,
        ),
      );
    if (i.localOnlyAi !== undefined)
      checks.push(check("local-only AI", r.local_only_ai === i.localOnlyAi, i.localOnlyAi, r.local_only_ai));
    if (i.localOnlyProject !== undefined)
      checks.push(
        check(
          "local-only project",
          r.local_only_project === i.localOnlyProject,
          i.localOnlyProject,
          r.local_only_project,
        ),
      );
    if (i.monthlyBudgetUsd !== undefined)
      checks.push(
        check(
          "budget",
          r.monthly_budget_usd === i.monthlyBudgetUsd,
          i.monthlyBudgetUsd,
          r.monthly_budget_usd,
        ),
      );
    return verdict(
      checks.length
        ? checks
        : [check("policy answered", typeof r.project_id === "string", "the policy", r.project_id ?? "none")],
    );
  },
  examples: [{ request: "Raise the AI budget to $80.", input: { monthlyBudgetUsd: 80 } }],
});

export const acknowledgeAlert = defineTool({
  name: "studio.acknowledge_alert",
  version: "1.0.0",
  owner: "tantra",
  category: "studio",
  summary: "Acknowledge an alert (it leaves the open list).",
  whenToUse: "'Dismiss the budget alert'.",
  actionClass: "account",
  input: z.object({ alert: id("alert") }),
  refs: {},
  binding: {
    kind: "studio",
    call: (i) => ({ method: "POST", path: `/api/v1/alerts/${i.alert}/ack`, body: {} }),
  },
  describeEffect: (i) => `Acknowledge alert ${i.alert}.`,
  verify: ({ response }) =>
    verdict([
      check("acknowledged", obj(response).ok !== false, "acknowledged", JSON.stringify(response ?? null)),
    ]),
  examples: [{ request: "Dismiss that alert.", input: { alert: "al1" } }],
});

/** Kalantra Studio tools: offered when the panel is signed in (they need the session). */
// ------------------------------------------------------------------ actions the app runs

const app = (command: string, body: Record<string, unknown> = {}): StudioCall => ({
  method: "APP",
  path: command,
  body,
});

export const saveRevision = defineTool({
  name: "studio.save_revision",
  version: "1.0.0",
  owner: "tantra",
  category: "studio",
  summary: "Save the project as a revision on Kalantra Studio, for the team to open.",
  whenToUse: "'Save a revision called picture lock', 'share this version with the team'.",
  whenNotToUse: "Saving the project file on this computer: editor.run_file_write (file.save).",
  actionClass: "share",
  input: z.object({
    label: z.string().min(1).max(120).describe("The revision's name, e.g. 'Picture lock v1'."),
  }),
  refs: {},
  binding: { kind: "studio", call: (i) => app("studio.saveRevision", { label: i.label }) },
  describeEffect: (i) =>
    `Save the project as revision "${i.label}" on Kalantra Studio; the team can open it.`,
  verify: ({ response }) => {
    const r = obj(response);
    return verdict([check("revision saved", r.id !== undefined, "a revision id", r.id ?? "none")]);
  },
  outputNames: ["revision"],
  outputs: ({ response }) => ({ revision: String(obj(response).id ?? "") }),
  examples: [{ request: "Save a revision called Picture lock.", input: { label: "Picture lock" } }],
});

export const sendClip = defineTool({
  name: "studio.send_clip",
  version: "1.0.0",
  owner: "tantra",
  category: "studio",
  summary: "Send a bin clip's file to the project's shared media library on Kalantra Studio.",
  whenToUse: "'Send the interview to the library', 'share this clip with the team'.",
  actionClass: "share",
  input: z.object({ asset: ref("the bin clip to send") }),
  refs: { asset: "asset" },
  preconditions: (i, { snapshot }) =>
    findAsset(snapshot, i.asset) && /^\d+$/.test(i.asset)
      ? []
      : [blocking("ASSET_NOT_FOUND", "That is not a clip in this project's bin.")],
  binding: { kind: "studio", call: (i) => app("studio.sendClip", { item: Number(i.asset) }) },
  describeEffect: (i, { snapshot }) =>
    `Send "${findAsset(snapshot, i.asset)?.name ?? i.asset}" to the Kalantra Studio library, for the team.`,
  verify: ({ response }) => {
    const r = obj(response);
    return verdict([
      check("clip in the library", typeof r.filename === "string", "a library file", r.filename ?? "none"),
    ]);
  },
  studioUndo: ({ response }) => {
    const file = answerId(response);
    return file ? { method: "DELETE", path: `${P}/media/${file}` } : undefined;
  },
  examples: [{ request: "Send the interview clip to the shared library.", input: { asset: "M1" } }],
});

export const sendReviewCopy = defineTool({
  name: "studio.send_review_copy",
  version: "1.0.0",
  owner: "tantra",
  category: "studio",
  summary: "Send the newest finished export as the review copy reviewers watch.",
  whenToUse: "'Send the export to the reviewers', 'update the review copy' (export first).",
  whenNotToUse: "Making a review link: studio.create_review_link.",
  actionClass: "share",
  input: z.object({}),
  refs: {},
  binding: { kind: "studio", call: () => app("studio.sendReviewCopy") },
  describeEffect: () => "Send the newest finished export to Kalantra Studio as the review copy.",
  verify: ({ response }) => {
    const r = obj(response);
    return verdict([
      check("review copy sent", typeof r.filename === "string", "a review file", r.filename ?? "none"),
    ]);
  },
  studioUndo: ({ response }) => {
    const file = answerId(response);
    return file ? { method: "DELETE", path: `${P}/media/${file}` } : undefined;
  },
  examples: [{ request: "Send the latest export to the reviewers.", input: {} }],
});

export const addLibraryFileToBin = defineTool({
  name: "studio.add_library_file_to_bin",
  version: "1.0.0",
  owner: "tantra",
  category: "studio",
  summary: "Bring a file from the shared media library into this project's bin (downloaded, then imported).",
  whenToUse:
    "'Get the drone shots from the library', 'add the logo file to my bin' (list the library first).",
  actionClass: "reversible_edit",
  input: z.object({ file: id("library file") }),
  refs: {},
  binding: { kind: "studio", call: (i) => app("studio.addToBin", { file: i.file }) },
  describeEffect: (i) => `Download library file ${i.file} and import it into the bin.`,
  verify: ({ response }) => {
    const r = obj(response);
    return verdict([
      check("file imported", typeof r.path === "string", "a file in the bin", r.path ?? "none"),
    ]);
  },
  examples: [{ request: "Add the library file f1 to my bin.", input: { file: "f1" } }],
});

export const setEditingLock = defineTool({
  name: "studio.set_editing_lock",
  version: "1.0.0",
  owner: "tantra",
  category: "studio",
  summary: "Take or release the project's editing lock on Kalantra Studio (teammates see who is editing).",
  whenToUse: "'Lock the project while I edit', 'release the lock'.",
  actionClass: "share",
  input: z.object({ on: z.boolean().describe("true to take the lock, false to release it.") }),
  refs: {},
  binding: { kind: "studio", call: (i) => app("studio.setEditing", { on: i.on }) },
  describeEffect: (i) =>
    i.on
      ? "Take the project's editing lock (renewed while the app runs)."
      : "Release the project's editing lock.",
  verify: ({ input, response }) =>
    verdict([
      check(
        input.on ? "lock held" : "lock released",
        response !== undefined,
        "an answer",
        JSON.stringify(response ?? null),
      ),
    ]),
  studioUndo: ({ input }) => (input.on ? app("studio.setEditing", { on: false }) : undefined),
  examples: [{ request: "Lock the project while I edit.", input: { on: true } }],
});

export const STUDIO_TOOLS: readonly AnyTool[] = [
  listReviewLinks,
  listReviewComments,
  listMembers,
  listRevisions,
  listSharedProjects,
  listLibrary,
  getAiPolicy,
  listAlerts,
  createReviewLink,
  revokeReviewLink,
  resolveReviewComment,
  inviteMember,
  setMemberRole,
  removeMember,
  removeLibraryFile,
  setAiPolicy,
  acknowledgeAlert,
  saveRevision,
  sendClip,
  sendReviewCopy,
  addLibraryFileToBin,
  setEditingLock,
];
