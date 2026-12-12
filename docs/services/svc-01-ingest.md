# Service Sheet: `svc-01-ingest`

- **Repository:** `repo/svc-01-ingest`
- **Owner / Domain:** Order Intake Gateway
- **Runtime / Stack:** `.NET 10` / `PostgreSQL` / `Transactional Outbox`
- **Last Verified:** `2026-12-12`

## 1. Responsibility & Domain Boundaries

- **Owns:** HTTP/Webhook ingestion, schema validation, API-level idempotency (`Idempotency-Key`), and atomic persistence of initial order + `order.ingested.v1` outbox event.
- **Does NOT Own:** Customer/catalog enrichment (`svc-02-enrich`), risk scoring (`svc-03-risk-check`), or downstream saga state (`svc-07-orchestrator`).

## 2. Inputs

| Source | Type (Topic / Queue / HTTP) | Consumer Group / Route | Commit / Ack Strategy |
| --- | --- | --- | --- |
| External Client / BFF | `HTTP POST /api/v1/orders` | `Idempotency-Key` + `X-Correlation-Id` | Synchronous `202 Accepted` after DB commit |

## 3. Outputs

| Target | Type (Topic / Queue / HTTP) | Partition / Routing Key | Trigger Condition |
| --- | --- | --- | --- |
| `order.ingested` | Event Topic (`order.ingested.v1`) | `orderId` | Atomic outbox relay after `orders` insert |

## 4. Persistence & Idempotency

- **Primary Store:** PostgreSQL (`orders`, `idempotency_keys`, `outbox_messages`)
- **Outbox / Atomic Pattern:** Single-round-trip writeable CTE inserting idempotency key, order, and outbox event atomically.
- **Idempotency Mechanism:** `UNIQUE` constraint on `idempotency_keys.key` + SHA-256 canonical payload hash (`422` on payload mismatch, cached `202` replay on match).

## 5. Error Handling, Retries, Reprocessing & DLQ

- **Transient Errors:** HTTP `503`/`500` returned to caller for safe client retry with the same `Idempotency-Key`.
- **Permanent / Poison-Pill Errors:** Domain validation failures return RFC 9457 `400 ProblemDetails` immediately (no outbox row written).
- **Reprocessing Procedure:** Outbox Relay uses `FOR UPDATE SKIP LOCKED`; unpublished rows are retried safely with at-least-once semantics.

## 6. Known Attention Points

- **Latency / Bottlenecks:** Keep `idempotency_keys` pruned (24h TTL) and maintain partial index on `outbox_messages (created_at) WHERE published_at IS NULL`.
- **Concurrency / Ordering:** Partition key `orderId` preserves per-order ordering downstream; horizontal API replicas are stateless.
