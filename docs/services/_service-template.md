# Service Sheet: `<svc-name>`

- **Repository:** `repo/<svc-name>`
- **Owner / Domain:** `<e.g., Order Intake / Payment / Risk>`
- **Runtime / Stack:** `<e.g., .NET 10 / Go 1.25 / Python / Node.js>`
- **Last Verified:** `<YYYY-MM-DD>`

## 1. Responsibility & Domain Boundaries

- **Owns:** `<Core business responsibility and state owned by this service>`
- **Does NOT Own:** `<Explicitly list adjacent responsibilities handled by upstream/downstream services>`

## 2. Inputs

| Source | Type (Topic / Queue / HTTP) | Consumer Group / Route | Commit / Ack Strategy |
| --- | --- | --- | --- |
| `<e.g., order.ingested>` | `<Topic / Queue>` | `<cg-svc-02>` | `<Manual ack after DB commit>` |

## 3. Outputs

| Target | Type (Topic / Queue / HTTP) | Partition / Routing Key | Trigger Condition |
| --- | --- | --- | --- |
| `<e.g., order.enriched>` | `<Topic / Queue>` | `<orderId>` | `<On enrichment success>` |

## 4. Persistence & Idempotency

- **Primary Store:** `<e.g., PostgreSQL / DynamoDB / Stateless>`
- **Outbox / Atomic Pattern:** `<e.g., Transactional Outbox table or N/A>`
- **Idempotency Mechanism:** `<e.g., UNIQUE constraint on (message_id) / Idempotency-Key header + request hash>`

## 5. Error Handling, Retries, Reprocessing & DLQ

- **Transient Errors:** `<e.g., Exponential backoff, max 3 retries before DLQ>`
- **Permanent / Poison-Pill Errors:** `<e.g., Route immediately to <svc>-dlq without acking>`
- **Reprocessing Procedure:** `<e.g., Replay from DLQ after fix; safe due to consumer idempotency>`

## 6. Known Attention Points

- **Latency / Bottlenecks:** `<e.g., External enrichment API p99 ~350ms>`
- **Concurrency / Ordering:** `<e.g., Partitioned by orderId; max 10 concurrent workers>`

## Operational Links (Optional — no secrets)

- **Dashboard / Metrics:** `<URL or name>`
- **Logs / APM:** `<Query link or service name>`
- **Alerts Channel / Owner:** `<#team-channel / @team>`
- **DLQ Runbook:** `<Link or procedure reference>`
