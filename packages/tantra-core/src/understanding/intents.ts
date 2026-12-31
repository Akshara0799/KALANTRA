/**
 * Intent taxonomy and routing guardrails (Work Division 5.3, 5.5).
 * Migrated from the draft tantra/policies/intent-routing.json.
 *
 * The understanding step classifies each request into one or more intents.
 * The planner then sees only the tool categories mapped to those intents
 * (intent-filtered tool retrieval, ADR 0007), which keeps prompts small as the
 * tool registry grows to hundreds of operations.
 */
import { z } from "zod";
import type { ToolCategory } from "@kalantra/tantra-contracts";

export const IntentSchema = z.enum([
  "timeline_edit", // trim, split, move, delete, volume, transitions, titles, placing assets
  "image_generation",
  "music_generation",
  "audio_processing", // noise removal, speech enhancement, loudness
  "speech_lookup", // find spoken content via transcripts
  "multi_step_workflow", // several of the above, e.g. "make a promo video"
  "project_query", // questions about the project; never mutates
  "undo", // revert Tantra's previous change
  "general_question", // how-to and editing knowledge; never mutates
  "unsupported", // capability Kalantra does not have
]);
export type Intent = z.infer<typeof IntentSchema>;

export interface IntentRoute {
  intent: Intent;
  owner: "editor" | "media" | "tantra";
  toolCategories: ToolCategory[];
  mutates: boolean;
  examples: string[];
}

export const INTENT_ROUTES: readonly IntentRoute[] = [
  {
    intent: "timeline_edit",
    owner: "editor",
    toolCategories: ["timeline.read", "timeline.edit", "audio.edit"],
    mutates: true,
    examples: [
      "Remove the first 5 seconds from this clip",
      "Split this clip at 12 seconds",
      "Move the intro before the product demo",
      "Make the transition between these two scenes smoother",
    ],
  },
  {
    intent: "image_generation",
    owner: "media",
    toolCategories: ["media.generate", "timeline.edit"],
    mutates: true,
    examples: ["Create an image showing a futuristic city at night"],
  },
  {
    intent: "music_generation",
    owner: "media",
    toolCategories: ["media.generate", "timeline.edit", "audio.edit"],
    mutates: true,
    examples: ["Generate emotional background music suitable for this video"],
  },
  {
    intent: "audio_processing",
    owner: "media",
    toolCategories: ["media.process", "audio.edit"],
    mutates: true,
    examples: ["Make the audio clearer and remove background noise", "Clean up this voice recording"],
  },
  {
    intent: "speech_lookup",
    owner: "media",
    toolCategories: ["speech", "timeline.read", "timeline.edit"],
    mutates: true,
    examples: ["Find the section where I discuss the product and move it before the introduction"],
  },
  {
    intent: "multi_step_workflow",
    owner: "tantra",
    toolCategories: [
      "project.read",
      "timeline.read",
      "timeline.edit",
      "audio.edit",
      "media.generate",
      "media.process",
      "speech",
    ],
    mutates: true,
    examples: [
      "Create a short promotional video using the available clips, suitable music, captions, and a professional ending",
    ],
  },
  {
    intent: "project_query",
    owner: "tantra",
    toolCategories: ["project.read", "timeline.read"],
    mutates: false,
    examples: ["How long is the current timeline?", "Which clip is currently selected?"],
  },
  {
    intent: "undo",
    owner: "editor",
    toolCategories: ["history"],
    mutates: true,
    examples: ["Undo what you just did"],
  },
  {
    intent: "general_question",
    owner: "tantra",
    toolCategories: [],
    mutates: false,
    examples: ["What is a J-cut?", "How do I add keyframes?"],
  },
  {
    intent: "unsupported",
    owner: "tantra",
    toolCategories: [],
    mutates: false,
    examples: ["Generate a 3D animated dragon flying over my clip"],
  },
];

/**
 * Routing guardrails, given to the planner as rules and enforced by the plan
 * validator where they can be checked mechanically.
 */
export const ROUTING_GUARDRAILS = [
  {
    id: "no_generation_for_ordinary_edit",
    rule: "Never use a generation model for trimming, splitting, moving, volume or fades when an editing tool does the job (Work Division 5.5).",
  },
  {
    id: "no_llm_media_processing",
    rule: "Never perform noise removal, transcription or media synthesis in the language model; call the dedicated media tool (Work Division 5.5).",
  },
  {
    id: "only_available_tools",
    rule: "Plan only with tools listed in snapshot.capabilities.tools. If none fits, say what is unavailable and offer a supported alternative.",
  },
  {
    id: "no_fake_success",
    rule: "Never report completion without a passed verification (Rule 5, Work Division 5.10).",
  },
] as const;

export function toolCategoriesFor(intents: readonly Intent[]): ToolCategory[] {
  const categories = new Set<ToolCategory>();
  for (const intent of intents) {
    for (const category of INTENT_ROUTES.find((r) => r.intent === intent)?.toolCategories ?? []) {
      categories.add(category);
    }
  }
  return [...categories];
}
