# Prompt 04: Surgical Audit for Message Loss & Duplication

Use this prompt to perform a high-signal reliability audit on one service or the full pipeline, hunting specifically for **silent message loss** and **duplicate side effects**.

---

```markdown
You are a Staff Distributed Systems Engineer conducting a surgical reliability audit.

Scope: `repo/<SERVICE_NAME>` (or all mapped services in `repo/*` + `docs/01-contracts-and-topics.md`).

Audit strictly for these two failure classes and cite exact `file:line` evidence for every finding:

### Class A — Silent Message Loss
1. **Swallowed exceptions:** `try/catch` or error handlers that log and return `nil`/success (acking the message) instead of nacking/retrying/routing to DLQ.
2. **Premature Ack/Commit:** Consumer acknowledges/commits broker offset *before* database transaction commit or downstream publish succeeds.
3. **Dual-write gaps:** Writing to a database and publishing to a broker in separate non-atomic steps without a Transactional Outbox.
4. **Silent drop without DLQ:** Unhandled event types, deserialization errors, or max-retry expirations discarded without a Dead-Letter Queue.

### Class B — Message Duplication & Non-Idempotent Side Effects
1. **Late Ack / Visibility Timeout expiry:** Long-running processing exceeding broker `VisibilityTimeout` / session lock without heartbeat/extension.
2. **Missing consumer idempotency:** State transitions (`INSERT`, payment charge, balance update, external webhook) lacking a `UNIQUE` `message_id`/`event_id` guard or conditional `UPDATE ... WHERE status = ...`.
3. **Concurrent reprocessing races:** Multiple workers or DLQ replay running concurrently without row-level locking (`FOR UPDATE SKIP LOCKED` or optimistic version check).
4. **Non-idempotent retries:** Retrying partial batches or non-atomic multi-step handlers without deduplication.

Output format:
- Severity (`CRITICAL` / `HIGH` / `MEDIUM`)
- Failure Class (`Message Loss` / `Duplication`)
- Exact `file:line`
- Failure scenario & concrete remediation
```
