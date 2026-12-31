# ADR 0004: Own deterministic pipeline, no agent framework

- Status: Accepted (2026-12-12)

## Context

LangGraph, Mastra, OpenAI Agents SDK and the AI SDK's own agent loop were considered. Tantra's hardest requirements are approval gates, one transaction per plan, verification, rollback and audit (ENG-027, ENG-028, Rule 5, Rule 6).

## Decision

Tantra is a fixed pipeline (context -> understand -> resolve -> plan -> validate -> approve -> execute -> verify -> report) driven by a typed state machine. The LLM is used only in the understand, plan and report steps, and always produces schema-validated structured output. Everything else is ordinary, unit-tested code.

## Consequences

- Full control and testability of the safety-critical path.
- We write and own a few hundred lines of orchestration.
- We do not get framework features such as durable checkpoints for free; the FSM is serialisable so we can add them.
