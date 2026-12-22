# Prompt 03: Sync Feature Memory from Git Diff

Use this prompt at the end of a feature or bug-fix branch inside `repo/<SERVICE_NAME>` to selectively update local and federated memory **without adding noise on trivial changes**.

---

```markdown
You are reviewing a completed feature in `repo/<SERVICE_NAME>`.

1. Inspect `git -C repo/<SERVICE_NAME> diff main...HEAD` (or the staged/latest commit diff).
2. Evaluate whether the diff modifies ANY of the following architectural dimensions:
   - Consumed or produced topics/queues or HTTP routes
   - Event payloads, schema fields, or headers (`Idempotency-Key`, `X-Correlation-Id`, `correlationId`)
   - Domain rules or state transitions
   - Retry/backoff/DLQ routing, idempotency, or database schema/indexes
3. Decision gate:
   - If NONE of those changed: reply "No architectural memory update required" and do NOT modify `README.md`, `docs/service-memory.md`, or `docs/services/<SERVICE_NAME>.md`.
   - If ANY of those changed:
     a. Update `repo/<SERVICE_NAME>/README.md` (only affected operational/config sections).
     b. Update `repo/<SERVICE_NAME>/docs/service-memory.md`.
     c. Update `docs/services/<SERVICE_NAME>.md` and, if contracts or cross-service flows changed, flag required updates to `docs/00-flow-overview.md` and `docs/01-contracts-and-topics.md`.
     d. If `docs/DEPENDENCIES.md` exists and the diff changed Kafka producers/consumers, HTTP routes, DB tables/collections, shared Redis keys, or retry/DLQ rules, update the matching row with `repo/file:line` and status `confirmed` or `inferred` (you can run `node scripts/discover-service-facts.mjs --service <SERVICE_NAME> --changed-since main --check-drift` for a zero-token rescan of changed files only).
```
