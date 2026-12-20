# Execution Plan: `<Title>`

- **Status:** `Draft` | `Approved` | `In Progress` | `Completed` | `Superseded`
- **Owner:** `<Team / Engineer>`
- **Date:** `<YYYY-MM-DD>`
- **Target Services:** `<e.g., repo/svc-01-ingest, repo/svc-07-orchestrator>`
- **Related ADR / Ticket:** `<e.g., ADR-0001 / PROJ-123>`

## 1. Objective & Scope

- **Goal:** `<Concise description of what will be delivered>`
- **Out of Scope:** `<Explicitly list what this plan will NOT change>`

## 2. Contract & Architecture Impact

- **Events / Topics Affected:** `<e.g., order.ingested.v1 (additive optional field) or None>`
- **Backward Compatibility:** `<Additive v1 / Dual-publish v2 / N/A>`
- **Idempotency & DLQ Impact:** `<e.g., New unique key or retry policy change, or None>`

## 3. Execution Steps

- [ ] **Step 1 — `<Contract / Schema Update>`**
  - Target: `<contracts/ or repo/<svc>>`
  - Verification: `<How this step is verified>`
- [ ] **Step 2 — `<Service Implementation>`**
  - Target: `<repo/<svc>>`
  - Verification: `<Unit/integration tests>`
- [ ] **Step 3 — `<Rollout & Observability>`**
  - Target: `<Deployment order: consumers before producers on additive/v2 changes>`
  - Verification: `<Smoke check / metrics / zero DLQ spike>`

## 4. Rollback Plan

- `<How to safely revert without losing messages or breaking in-flight events>`

## 5. Post-Execution Memory Sync

- [ ] Run `prompts/03-sync-feature-memory.md` in each modified `repo/<svc>` (if boundaries changed).
- [ ] Update `docs/00-flow-overview.md` and `docs/01-contracts-and-topics.md` (if topology/contracts changed).
- [ ] Run `node scripts/validate-brain.mjs --base-ref origin/main`.
