# Prompt 02: Consolidate End-to-End Flow & Contract Matrix

Use this prompt after mapping individual services. It reads **only** the service sheets in `docs/services/` (keeping context small and fast) to regenerate `docs/00-flow-overview.md` and `docs/01-contracts-and-topics.md`.

---

```markdown
You are acting as a Principal Distributed Systems Architect.

Context rule (token efficiency):
- Read ONLY `docs/services/*.md` (excluding `_service-template.md`), `docs/00-flow-overview.md`, and `docs/01-contracts-and-topics.md`.
- Do NOT scan raw source code in `repo/*` unless a service sheet explicitly flags an ambiguity.

Tasks:
1. Reconcile every producer and consumer across all service sheets:
   - Flag any orphan topic/queue (produced with no consumer, or consumed with no known producer).
   - Flag any mismatched partition keys or inconsistent retry/DLQ policies.
   - If `docs/DEPENDENCIES.md` exists, reconcile orphan topics, retry/re-entry loops, and any shared DB/Redis violations against the `No Shared Databases` principle (marking rows `confirmed` or `inferred` with `repo/file:line`).
   - *(Optional zero-token cross-check):* Run `node scripts/discover-service-facts.mjs --all` to surface shared messaging channels, single-service orphan candidates, and shared infra/connection config keys across cloned repos.
2. Update `docs/00-flow-overview.md`:
   - Keep the Mermaid diagram synchronized with both the happy path and the retry/compensation/DLQ paths.
3. Update `docs/01-contracts-and-topics.md`:
   - Ensure every topic, event type, producer, consumer, partition key, and DLQ policy matches the service sheets.
4. Output a concise reconciliation summary listing any cross-service gaps discovered.
```
