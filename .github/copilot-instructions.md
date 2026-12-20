# GitHub Copilot Instructions — Federated AI Workspace

This repository follows [`AGENTS.md`](../AGENTS.md) as the single source of truth for AI coding agents.

Before proposing or implementing any cross-service or contract change, read:
1. [`AGENTS.md`](../AGENTS.md) — Workspace boundaries, contract guardrails, and dual-layer memory rules.
2. [`docs/00-flow-overview.md`](../docs/00-flow-overview.md) — End-to-end topology, retry, and DLQ flow.
3. [`docs/01-contracts-and-topics.md`](../docs/01-contracts-and-topics.md) — Event schemas, topics/queues, ownership, and producer/consumer matrix.
4. Relevant service sheets in `docs/services/*.md`.

Always run `node scripts/validate-brain.mjs --base-ref origin/main` before finishing changes to contracts, docs, or plans.
