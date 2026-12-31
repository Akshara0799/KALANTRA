# ADR 0001: TypeScript for all of Tantra

- Status: Accepted (2026-12-12)
- Deciders: Person 4; confirmed with the team lead

## Context

Kalantra's editor is React + Vite + Tailwind (TypeScript). Tantra needs the same types as the editor (clips, tracks, commands) and must run inside the app, in Node for evals, and later in a desktop shell (Tauri/Electron). Python was considered because Person 3's models live in Python.

## Decision

Tantra is written in strict TypeScript. Contracts are Zod schemas, which give runtime validation, static types and JSON Schema from one definition. Python stays inside Person 3's media workers, behind the job API.

## Consequences

- No duplicated types across languages; no extra transport hop for every tool call and verification read.
- Teams not using TypeScript read the exported JSON Schemas (`pnpm schemas`).
- Tantra cannot import Python ML libraries directly. It doesn't need to: media work goes through jobs.
