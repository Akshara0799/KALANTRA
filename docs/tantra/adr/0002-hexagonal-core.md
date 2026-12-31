# ADR 0002: Hexagonal core with ports

- Status: Accepted (2026-12-12)

## Context

The web app is not available yet, and the editor, job service and gateway are owned by other people. Tantra must be buildable, testable and demoable now, and the editor must work without Tantra (Work Division 1A).

## Decision

`tantra-core` depends only on interfaces (ports): `EditorPort`, `MediaToolsPort`, `ModelPort`, `StoragePort`, `TelemetryPort`, `Clock` (`packages/tantra-core/src/ports`). Simulated adapters (editor-sim, media-sim, scripted model) implement them for development and evals; real adapters are written at integration.

## Consequences

- Integration with each real system is one adapter.
- The simulators double as the reference behaviour of the contracts (Person 1 can run the same tests against the real command bus).
- Risk: a simulator can drift from the real editor. Mitigation: the adapter test suite is shared and run against both.
