# GitHub Copilot Instructions — Federated AI Workspace

This repository follows [`AGENTS.md`](../AGENTS.md) as the single source of truth for AI coding agents.

Before proposing or implementing any cross-service or contract change, read:
1. [`AGENTS.md`](../AGENTS.md) — Workspace boundaries, contract guardrails, and dual-layer memory rules.
2. [`docs/00-flow-overview.md`](../docs/00-flow-overview.md) — End-to-end topology, retry, and DLQ flow.
3. [`docs/01-contracts-and-topics.md`](../docs/01-contracts-and-topics.md) — Event schemas, topics/queues, ownership, and producer/consumer matrix.
4. Relevant service sheets in `docs/services/*.md` (keep section headings in English so `scripts/validate-brain.mjs` parses them).
5. `docs/DEPENDENCIES.md` (if present, copied from [`docs/_dependencies-template.md`](../docs/_dependencies-template.md)) for `repo/file:line` evidence, HTTP calls, shared DB/Redis resources, and `confirmed`/`inferred` status.
6. Active execution plans in `plans/` (excluding `plans/_plan-template.md`).

Always run `node scripts/validate-brain.mjs --base-ref origin/main` before finishing changes to contracts, docs, or plans.
