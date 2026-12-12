# ADR-0002: Dual-Layer Selective Architectural Memory & Token FinOps

- **Status:** Accepted
- **Date:** 2026-12-12
- **Authors:** Deivdson Oliveira

## Context

Asking an AI agent to scan 9 full microservice codebases on every cross-service task wastes context window, increases latency, and inflates LLM token costs. Conversely, forcing developers to manually update documentation on every trivial PR creates fatigue and stale docs.

## Decision

We will enforce a **two-layer selective memory architecture**:
1. **Local Service Memory (`repo/<svc>/docs/service-memory.md`):** Updated **only** when a feature modifies inputs, outputs, event contracts, domain rules, retry/DLQ policies, idempotency, or persistence.
2. **Federated Brain (`docs/services/<svc>.md` + `docs/00-flow-overview.md` + `docs/01-contracts-and-topics.md`):** Concise (~1–2 KB) structured sheets that agents read instead of scanning raw source code across all 9 services.

## Alternatives Considered

- **Full-codebase RAG / indexing on every prompt:** Higher token/cost footprint and prone to retrieving outdated or internal implementation details instead of contract boundaries.
- **Updating docs on every commit regardless of scope:** Creates noisy diffs in trivial refactors and lowers developer adoption.

## Consequences

- **Positive:** Reduces cross-service discovery context by ~85–95% (FinOps token savings) while keeping contract and resilience boundaries accurate.
- **Negative:** Relies on team discipline (or Prompt 03 / CI reminders) to sync memory when contract-level changes occur.
