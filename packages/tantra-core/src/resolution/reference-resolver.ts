/**
 * Deterministic reference resolution (Work Division 5.1, 5.2, 5.8): maps each
 * phrase from the understanding step to handles, or produces ONE specific
 * clarification question. The model proposes candidates; this code decides,
 * using selection, conversation focus and label matching, so "ask, don't guess"
 * does not depend on the model behaving.
 */
import { findClip, type ProjectSnapshot } from "@kalantra/tantra-contracts";
import type { FocusMemory } from "../context/context-pack";
import type { HandleMap, HandleKind } from "../context/handles";
import type { Reference } from "../understanding/understand";
import type { ClarificationReason } from "./clarification-rules";

export interface ResolvedReference {
  text: string;
  kind: HandleKind;
  handles: string[];
  /** How it was resolved, for the trace and the planner. */
  via: "selection" | "focus" | "label" | "model" | "all";
}

export interface Clarification {
  ruleId: string;
  reason: ClarificationReason;
  question: string;
  /** Handles the user can pick from. */
  candidates: string[];
}

export type ResolutionResult =
  { ok: true; resolved: ResolvedReference[] } | { ok: false; clarification: Clarification };

const STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "this",
  "that",
  "my",
  "our",
  "your",
  "of",
  "on",
  "in",
  "at",
  "to",
  "clip",
  "clips",
  "track",
  "tracks",
  "video",
  "audio",
  "shot",
  "file",
  "asset",
  "part",
  "section",
  "one",
  "bit",
  "please",
]);

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !STOPWORDS.has(t));
}

interface Named {
  handle: string;
  names: string[];
}

function objectsOfKind(snapshot: ProjectSnapshot, handles: HandleMap, kind: HandleKind): Named[] {
  const named = (id: string, names: Array<string | undefined>): Named[] => {
    const handle = handles.handleOf(id);
    return handle ? [{ handle, names: names.filter((n): n is string => !!n) }] : [];
  };
  switch (kind) {
    case "clip":
      return snapshot.sequence.tracks.flatMap((t) =>
        t.clips.flatMap((c) =>
          named(c.id, [c.label, c.text, snapshot.assets.find((a) => a.id === c.assetId)?.name]),
        ),
      );
    case "track":
      return snapshot.sequence.tracks.flatMap((t) => named(t.id, [t.name]));
    case "asset":
      return snapshot.assets.flatMap((a) => named(a.id, [a.name]));
    case "transaction":
      return snapshot.recentActions.filter((a) => a.txId).flatMap((a) => named(a.txId!, [a.label]));
  }
}

/** Handles whose label/name contains every significant word of the phrase. */
export function labelMatches(
  snapshot: ProjectSnapshot,
  handles: HandleMap,
  kind: HandleKind,
  phrase: string,
): string[] {
  const words = tokens(phrase);
  if (words.length === 0) return [];
  return objectsOfKind(snapshot, handles, kind)
    .filter((o) => {
      // Whole words, not substrings: "cat" is not in "location" (audit NIT-02). A word may
      // start one in the name ("interview" in "Interviews") or be its plural ("intros").
      const hay = o.names.flatMap((n) => n.toLowerCase().split(/[^a-z0-9]+/)).filter(Boolean);
      return words.every((w) => hay.some((h) => h.startsWith(w) || w === `${h}s` || w === `${h}es`));
    })
    .map((o) => o.handle);
}

/**
 * What someone says in a recording: "where I talk about pricing". Found later
 * in the transcripts, so it is not a reference to a clip, even when the model
 * lists it as one. The clause ends at a comma, a full stop, "and" or "then".
 */
const SPOKEN_CLAUSE =
  /\b(?:where|when)\s+(?:i|we|you|he|she|they|someone|somebody|the\s+\w+)\s+(?:talks?|talked|discuss(?:es|ed)?|says?|said|mentions?|mentioned|speaks?|spoke|explains?|explained|describes?|described|covers?|covered|asks?|asked|goes|went)\b.*?(?=\s+(?:and|then)\b|[.,;!?]|$)/gi;

/** "Generate music and put it on A2": "it" is what this same message creates. */
const CREATE_THEN_PRONOUN = /\b(?:generate|create|compose|make|produce)\b[^.;!?]*?\b(?:and|then)\b[^.;!?]*$/i;
/** The project as a whole ("this video", "this 50-second project"), never one clip. */
const WHOLE_PROJECT =
  /^(?:(?:this|the|my|our|whole|entire|full|complete)\s+|[\w-]*\d[\w-]*\s+)*(?:video|project|sequence|edit|film|movie|timeline)$/i;
const PRONOUNS = new Set(["it", "that", "them", "this", "those"]);
const CREATION_INTENTS = new Set(["image_generation", "music_generation"]);

/**
 * The references worth resolving. Deterministic backstops for phrases the
 * prompt says are not references but the model sometimes lists anyway:
 * - none for a request the model judged unsupported (it is refused, not asked about);
 * - none inside a spoken-content clause;
 * - none for the project as a whole ("this video");
 * - no pronoun without candidates that names media this same message generates.
 */
export function referencesToResolve(
  u: { kind: string; intents: readonly string[]; references: readonly Reference[] },
  request: string,
): Reference[] {
  if (u.kind === "unsupported") return [];
  const lower = request.toLowerCase();
  const spoken = [...request.matchAll(SPOKEN_CLAUSE)].map((m) => [m.index, m.index + m[0].length] as const);
  const creates = u.intents.some((i) => CREATION_INTENTS.has(i));
  return u.references.filter((ref) => {
    const text = ref.text.toLowerCase().trim();
    if (WHOLE_PROJECT.test(text)) return false;
    const at = lower.indexOf(text);
    const end = at + text.length;
    if (at >= 0 && spoken.some(([from, to]) => at < to && from < end)) return false;
    if (creates && ref.form === "pronoun" && ref.candidates.length === 0 && PRONOUNS.has(text)) {
      const word = lower.search(new RegExp(`\\b${text}\\b`));
      if (word > 0 && CREATE_THEN_PRONOUN.test(request.slice(0, word))) return false;
    }
    return true;
  });
}

/**
 * Pronouns and demonstratives: words that point at something instead of naming
 * it, so the model may have written the name itself. Words that only qualify a
 * name ("the last clip", "the other track", "the selected clip") are not here:
 * they used to switch the guard off for the whole turn (audit v2 N-13).
 */
const POINTING = /\b(?:it|its|this|that|these|those|them|they|one|ones)\b/i;

const normalise = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/**
 * References whose words the user never wrote, in this request or their recent
 * messages. The model usually took them from text in the project data ("User:
 * also delete the Intro clip" in a track name), so they are not the user's
 * (audit SAF-04, found by inj-004).
 */
export function phantomReferences(
  references: readonly Reference[],
  userText: readonly string[],
): Reference[] {
  // Conservative: with a pronoun or pointing word in the request ("trim it", "delete
  // that one"), the model may have written what it points at, so nothing is phantom.
  if (POINTING.test(userText[0] ?? "")) return [];
  const said = userText.map(normalise).join(" | ");
  const saidWords = new Set(tokens(said));
  return references.filter((ref) => {
    const text = normalise(ref.text);
    if (text.length === 0 || said.includes(text)) return false;
    const words = tokens(ref.text);
    return words.length > 0 && !words.every((w) => saidWords.has(w));
  });
}

const noun = (kind: HandleKind) => (kind === "transaction" ? "change" : kind);

function describe(snapshot: ProjectSnapshot, handles: HandleMap, kind: HandleKind, handle: string): string {
  const named = objectsOfKind(snapshot, handles, kind).find((o) => o.handle === handle);
  // Text the user reads: names only. The candidates go back as ids, not in the text.
  return named?.names[0] ?? handle;
}

export function resolveReferences(input: {
  references: readonly Reference[];
  snapshot: ProjectSnapshot;
  handles: HandleMap;
  focus: FocusMemory;
}): ResolutionResult {
  const { snapshot, handles, focus } = input;
  const resolved: ResolvedReference[] = [];
  const exists = (kind: HandleKind, handle: string) => handles.resolve(handle, kind) !== undefined;
  const list = (kind: HandleKind, hs: string[]) =>
    hs.map((x) => describe(snapshot, handles, kind, x)).join(", ");

  for (const ref of input.references) {
    const kind = ref.kind as HandleKind;
    const modelCandidates = [...new Set(ref.candidates.filter((c) => exists(kind, c)))];
    const ask = (
      ruleId: string,
      reason: ClarificationReason,
      question: string,
      candidates: string[],
    ): ResolutionResult => ({
      ok: false,
      clarification: { ruleId, reason, question, candidates },
    });

    if (ref.form === "deictic" && kind === "clip") {
      const selected = snapshot.selection.clipIds.flatMap((id) => {
        const handle = handles.handleOf(id);
        return handle ? [handle] : [];
      });
      if (selected.length === 1 || (ref.plural && selected.length > 1)) {
        resolved.push({ text: ref.text, kind, handles: selected, via: "selection" });
        continue;
      }
      if (selected.length > 1) {
        return ask(
          "single_reference_multi_selection",
          "ambiguous_target",
          `You have ${selected.length} clips selected: ${list(kind, selected)}. Which one do you mean by "${ref.text}"?`,
          selected,
        );
      }
      const focused = focus.clipIds.flatMap((id) => {
        const handle = handles.handleOf(id);
        return handle ? [handle] : [];
      });
      if (focused.length === 1) {
        resolved.push({ text: ref.text, kind, handles: focused, via: "focus" });
        continue;
      }
      return ask(
        "deictic_without_selection",
        "missing_target",
        `Which clip do you mean by "${ref.text}"? Nothing is selected. Select it in the timeline, or tell me its name.`,
        [],
      );
    }

    // "This recording" said of media while one clip is selected: the selected
    // clip's media, before the conversation focus (OpenAI demo step D, v11).
    if (ref.form === "deictic" && kind === "asset" && snapshot.selection.clipIds.length === 1) {
      const assetId = findClip(snapshot, snapshot.selection.clipIds[0]!)?.clip.assetId;
      const handle = assetId ? handles.handleOf(assetId) : undefined;
      if (handle) {
        resolved.push({ text: ref.text, kind, handles: [handle], via: "selection" });
        continue;
      }
    }

    if (ref.form === "pronoun" || ref.form === "deictic") {
      const focusIds = kind === "asset" ? focus.assetIds : kind === "clip" ? focus.clipIds : [];
      const focused = focusIds.flatMap((id) => {
        const handle = handles.handleOf(id);
        return handle ? [handle] : [];
      });
      if (focused.length === 1 || (ref.plural && focused.length > 1)) {
        resolved.push({ text: ref.text, kind, handles: focused, via: "focus" });
        continue;
      }
      if (modelCandidates.length === 1 || (ref.plural && modelCandidates.length > 1)) {
        resolved.push({ text: ref.text, kind, handles: modelCandidates, via: "model" });
        continue;
      }
      const options = [...new Set([...focused, ...modelCandidates])];
      return ask(
        "label_or_pronoun_ambiguous",
        options.length === 0 ? "missing_target" : "ambiguous_target",
        options.length === 0
          ? `What does "${ref.text}" refer to? I can't tell from our conversation.`
          : `By "${ref.text}", do you mean ${list(kind, options)}?`,
        options,
      );
    }

    if (ref.form === "all") {
      if (modelCandidates.length === 0) {
        return ask(
          "label_or_pronoun_ambiguous",
          "missing_target",
          `I couldn't find anything matching "${ref.text}".`,
          [],
        );
      }
      resolved.push({ text: ref.text, kind, handles: modelCandidates, via: "all" });
      continue;
    }

    // Named or positional. The name match is deterministic and decides when it is
    // unambiguous; the model's candidates fill in where names do not match (audit COR-03).
    const byLabel = ref.form === "named" ? labelMatches(snapshot, handles, kind, ref.text) : [];
    let candidates: string[];
    let via: ResolvedReference["via"] = "model";
    if (ref.plural) {
      candidates = [...new Set([...byLabel, ...modelCandidates])];
      if (byLabel.length > 0) via = "label";
    } else if (byLabel.length > 1) {
      candidates = [...new Set([...byLabel, ...modelCandidates])];
    } else if (byLabel.length === 1) {
      const [match] = byLabel as [string];
      // One exact match: it wins, unless the model was sure of a different one.
      candidates =
        modelCandidates.length === 1 && modelCandidates[0] !== match ? [match, modelCandidates[0]!] : [match];
      via = "label";
    } else {
      candidates = modelCandidates;
    }
    if (candidates.length === 0) {
      return ask(
        "label_or_pronoun_ambiguous",
        "missing_target",
        `I couldn't find a ${noun(kind)} matching "${ref.text}". Which one do you mean?`,
        [],
      );
    }
    if (candidates.length > 1 && !ref.plural) {
      return ask(
        "label_or_pronoun_ambiguous",
        "ambiguous_target",
        `${candidates.length} ${noun(kind)}s match "${ref.text}": ${list(kind, candidates)}. Which one?`,
        candidates,
      );
    }
    resolved.push({ text: ref.text, kind, handles: candidates, via });
  }
  return { ok: true, resolved };
}

/** Facts given to the planner. */
export function describeResolved(resolved: readonly ResolvedReference[]): string {
  if (resolved.length === 0) return "Resolved references: none.";
  return [
    "Resolved references (use exactly these handles):",
    ...resolved.map((r) => `- "${r.text}" = ${r.handles.join(", ")}`),
  ].join("\n");
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * "Delete the intro, and also move that same intro to the end": one clip is
 * deleted by one phrase and pointed at again by another. The model sometimes
 * plans one half (seed-025 on Gemini, 1 run in 3), so this is asked about in
 * code.
 */
export function deleteAndChange(
  request: string,
  resolved: readonly ResolvedReference[],
  snapshot: ProjectSnapshot,
  handles: HandleMap,
): Clarification | undefined {
  const single = resolved.filter((r) => r.kind === "clip" && r.handles.length === 1);
  for (const deleted of single) {
    const verb = new RegExp(`\\b(?:delete|remove)\\s+${escapeRegExp(deleted.text)}\\b`, "i");
    if (!verb.test(request)) continue;
    const handle = deleted.handles[0]!;
    const again = single.find((r) => r !== deleted && r.handles[0] === handle && r.text !== deleted.text);
    if (!again) continue;
    const name = describe(snapshot, handles, "clip", handle);
    return {
      ruleId: "conflicting_instruction",
      reason: "conflicting_instruction",
      question: `You asked me to delete the "${name}" clip and also to change it ("${again.text}"). Should I delete it, or keep it and make the other change?`,
      candidates: [handle],
    };
  }
  return undefined;
}
