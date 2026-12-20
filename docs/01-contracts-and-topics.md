# Event Contracts & Topics Matrix (`order-pipeline-workspace`)

## Standard Event Envelope

All asynchronous events MUST carry the following envelope fields (and propagate `correlationId` for distributed tracing):

```json
{
  "eventId": "uuid-v4",
  "eventType": "order.ingested.v1",
  "correlationId": "uuid-v4",
  "orderId": "uuid-v4",
  "occurredAt": "2026-12-12T10:00:00Z",
  "payload": {}
}
```

## Producer / Consumer Matrix

| Topic / Queue | Event Type | Producer | Consumer(s) | Partition Key | DLQ / Retry Policy | Owner | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `order.ingested` | `order.ingested.v1` | `svc-01-ingest` | `svc-02-enrich` | `orderId` | 3 retries -> `svc-02-enrich-dlq` | `TBD` | `Active` |
| `order.enriched` | `order.enriched.v1` | `svc-02-enrich` | `svc-03-risk-check` | `orderId` | 3 retries -> `svc-03-risk-check-dlq` | `TBD` | `Active` |
| `order.risk.evaluated` | `order.risk.evaluated.v1` | `svc-03-risk-check` | `svc-04-pricing`, `svc-07-orchestrator` | `orderId` | 3 retries -> per-consumer DLQ | `TBD` | `Active` |
| `order.priced` | `order.priced.v1` | `svc-04-pricing` | `svc-05-reserve` | `orderId` | 3 retries -> `svc-05-reserve-dlq` | `TBD` | `Active` |
| `order.reserved` | `order.reserved.v1` | `svc-05-reserve` | `svc-06-payment`, `svc-07-orchestrator` | `orderId` | 3 retries -> per-consumer DLQ | `TBD` | `Active` |
| `payment.authorized` | `payment.authorized.v1` | `svc-06-payment` | `svc-07-orchestrator` | `orderId` | 5 retries (backoff) -> `svc-07-orchestrator-dlq` | `TBD` | `Active` |
| `payment.declined` | `payment.declined.v1` | `svc-06-payment` | `svc-07-orchestrator` | `orderId` | 3 retries -> `svc-07-orchestrator-dlq` | `TBD` | `Active` |
| `reserve.release` | `reserve.release.v1` | `svc-07-orchestrator` | `svc-05-reserve` | `orderId` | 5 retries -> `svc-05-reserve-dlq` | `TBD` | `Active` |
| `order.confirmed` | `order.confirmed.v1` | `svc-07-orchestrator` | `svc-08-notify` | `orderId` | 3 retries -> `svc-08-notify-dlq` | `TBD` | `Active` |
| `order.ready_for_dispatch` | `order.ready_for_dispatch.v1` | `svc-07-orchestrator` | `svc-09-dispatch` | `orderId` | 3 retries -> `svc-09-dispatch-dlq` | `TBD` | `Active` |

## Contract Evolution Rules

1. **Additive changes only** within the same major version (`v1`): new fields must be optional with safe consumer defaults.
2. **Breaking changes** (renaming/removing fields or changing semantics) require a new version (`v2`), dual-publishing during migration, and explicit sign-off in this matrix.
