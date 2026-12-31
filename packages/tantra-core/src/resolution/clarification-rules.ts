/**
 * "Ask, don't guess" (Work Division 5.1, 5.2). Migrated from the draft
 * tantra/policies/safety-and-autonomy.json (clarification_policy).
 *
 * The reference resolver (Phase 2) evaluates these rules deterministically
 * against the snapshot and the conversation focus. A matching rule produces one
 * specific question that lists the candidates, instead of an edit to a guessed
 * target. The `id` values are referenced by eval scenarios.
 */
import { z } from "zod";

export const ClarificationReasonSchema = z.enum([
  "ambiguous_target",
  "missing_target",
  "missing_parameter",
  "conflicting_instruction",
  "out_of_range",
  "low_confidence",
]);
export type ClarificationReason = z.infer<typeof ClarificationReasonSchema>;

export interface ClarificationRule {
  id: string;
  reason: ClarificationReason;
  when: string;
  example: { request: string; question: string };
}

export const CLARIFICATION_RULES: readonly ClarificationRule[] = [
  {
    id: "deictic_without_selection",
    reason: "missing_target",
    when: "The user says 'this', 'this clip', 'the selected clip' or 'here', nothing is selected, and conversation focus is empty.",
    example: {
      request: "Remove the first 5 seconds from this clip.",
      question:
        "Which clip do you mean? Nothing is selected. Select it, or tell me its name (e.g. Intro, Demo).",
    },
  },
  {
    id: "single_reference_multi_selection",
    reason: "ambiguous_target",
    when: "The user refers to one clip ('this clip') while two or more clips are selected.",
    example: {
      request: "Split this clip in half.",
      question:
        "You have 2 clips selected: Intro and Demo. Which one should I split, or should I split both?",
    },
  },
  {
    id: "label_or_pronoun_ambiguous",
    reason: "ambiguous_target",
    when: "A label ('the interview clip') or pronoun ('it') matches zero or several candidates in the timeline and conversation focus.",
    example: {
      request: "Delete the interview clip.",
      question: "Two clips match 'interview': Interview Part 1 and Interview Part 2. Which one?",
    },
  },
  {
    id: "missing_required_parameter",
    reason: "missing_parameter",
    when: "A required value cannot be inferred, e.g. 'split the selected clip' with no time given and the playhead outside the clip.",
    example: {
      request: "Split the selected clip.",
      question:
        "Where should I split it? The playhead is outside the clip. Give a time, or move the playhead into it.",
    },
  },
  {
    id: "value_out_of_range",
    reason: "out_of_range",
    when: "The requested value cannot apply to the target, e.g. trimming 20 s from a 12 s clip.",
    example: {
      request: "Remove the first 20 seconds from the selected clip.",
      question: "The selected clip is only 12.0 s long. Do you want to delete it, or trim a shorter amount?",
    },
  },
  {
    id: "conflicting_instruction",
    reason: "conflicting_instruction",
    when: "Parts of the request contradict each other, e.g. delete a clip and also move it.",
    example: {
      request: "Delete the intro clip, and also move it to the end.",
      question: "Should I delete the Intro, or move it to the end? I can't do both.",
    },
  },
];
