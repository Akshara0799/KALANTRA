/**
 * Exports the Zod contracts as JSON Schema (draft 2020-12) into ../schemas so
 * that teams not working in TypeScript can read and validate against them.
 *
 * Run: pnpm schemas   (from the repo root)
 * The output is committed; a contract change shows up as a schema diff in review.
 */
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  CONTRACTS_VERSION,
  CommandResultSchema,
  EditorCommandSchema,
  EditorEventSchema,
  MediaJobEventSchema,
  MediaJobRequestSchema,
  MediaJobStatusSchema,
  ModelRequestSchema,
  ModelStreamEventSchema,
  ProjectSnapshotSchema,
  SpeechRequestSchema,
  TantraErrorSchema,
  TantraPolicySchema,
  ToolManifestSchema,
  TransactionInfoSchema,
  TransactionOutcomeSchema,
  TranscriptionResponseSchema,
  VoiceErrorSchema,
  VoiceListSchema,
  VoiceStatusSchema,
} from "../src/index";

const outDir = join(dirname(fileURLToPath(import.meta.url)), "..", "schemas");

const schemas: Record<string, { schema: z.ZodType; title: string; consumers: string }> = {
  "project-snapshot": {
    schema: ProjectSnapshotSchema,
    title: "ProjectSnapshot",
    consumers: "Person 1 produces, Person 4 reads",
  },
  "editor-command": {
    schema: EditorCommandSchema,
    title: "EditorCommand",
    consumers: "Person 4 produces, Person 1 executes",
  },
  "command-result": {
    schema: CommandResultSchema,
    title: "CommandResult",
    consumers: "Person 1 produces, Person 4 reads",
  },
  "transaction-info": { schema: TransactionInfoSchema, title: "TransactionInfo", consumers: "Person 1" },
  "transaction-outcome": {
    schema: TransactionOutcomeSchema,
    title: "TransactionOutcome",
    consumers: "Person 1",
  },
  "editor-event": {
    schema: EditorEventSchema,
    title: "EditorEvent",
    consumers: "Person 1 produces, Person 4 reads",
  },
  "media-job-request": {
    schema: MediaJobRequestSchema,
    title: "MediaJobRequest",
    consumers: "Person 4 produces, Person 2/3 execute",
  },
  "media-job-status": {
    schema: MediaJobStatusSchema,
    title: "MediaJobStatus",
    consumers: "Person 2/3 produce, Person 4 reads",
  },
  "media-job-event": {
    schema: MediaJobEventSchema,
    title: "MediaJobEvent",
    consumers: "Person 2 produces, Person 4 reads",
  },
  "model-request": {
    schema: ModelRequestSchema,
    title: "ModelRequest",
    consumers: "Person 4 produces, Person 2 gateway serves",
  },
  "model-stream-event": {
    schema: ModelStreamEventSchema,
    title: "ModelStreamEvent",
    consumers: "Person 2 gateway produces",
  },
  "voice-status": { schema: VoiceStatusSchema, title: "VoiceStatus", consumers: "Person 2 gateway produces" },
  "voice-transcription": {
    schema: TranscriptionResponseSchema,
    title: "TranscriptionResponse",
    consumers: "Person 2 gateway produces",
  },
  "voice-speech-request": {
    schema: SpeechRequestSchema,
    title: "SpeechRequest",
    consumers: "Person 4 produces, Person 2 gateway serves",
  },
  "voice-list": { schema: VoiceListSchema, title: "VoiceList", consumers: "Person 2 gateway produces" },
  "voice-error": { schema: VoiceErrorSchema, title: "VoiceError", consumers: "Person 2 gateway produces" },
  "tantra-error": { schema: TantraErrorSchema, title: "TantraError", consumers: "everyone" },
  "tantra-policy": {
    schema: TantraPolicySchema,
    title: "TantraPolicy",
    consumers: "Person 4 + Person 2 (engine-side re-check)",
  },
  "tool-manifest": {
    schema: ToolManifestSchema,
    title: "ToolManifest",
    consumers: "capability discovery, docs",
  },
};

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

for (const [file, { schema, title, consumers }] of Object.entries(schemas)) {
  // io: "input" documents what a producer must send (fields with defaults are optional).
  const json = z.toJSONSchema(schema, { io: "input", target: "draft-2020-12", unrepresentable: "any" });
  const doc = {
    $id: `https://kalantra.local/contracts/tantra/${CONTRACTS_VERSION}/${file}.schema.json`,
    title,
    "x-contracts-version": CONTRACTS_VERSION,
    "x-consumers": consumers,
    ...json,
  };
  writeFileSync(join(outDir, `${file}.schema.json`), JSON.stringify(doc, null, 2) + "\n");
}

console.log(`Wrote ${readdirSync(outDir).length} schemas to ${outDir}`);
