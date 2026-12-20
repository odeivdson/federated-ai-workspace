# End-to-End Flow Overview (`order-pipeline-workspace`)

This document describes the reference asynchronous order-processing pipeline spanning 9 decoupled microservices (`svc-01-ingest` through `svc-09-dispatch`).

## Happy Path & Resilience Topology

```mermaid
flowchart LR
    Client["Client / Webhook"] --> S1["svc-01-ingest"]
    S1 -->|order.ingested| S2["svc-02-enrich"]
    S2 -->|order.enriched| S3["svc-03-risk-check"]
    S3 -->|order.risk.evaluated| S4["svc-04-pricing"]
    S4 -->|order.priced| S5["svc-05-reserve"]
    S5 -->|order.reserved| S6["svc-06-payment"]
    S6 -->|payment.authorized| S7["svc-07-orchestrator"]
    S7 -->|order.confirmed| S8["svc-08-notify"]
    S7 -->|order.ready_for_dispatch| S9["svc-09-dispatch"]

    subgraph Resilience["Retry, Compensation & DLQ Flow"]
        Retry["Transient Retry (Backoff / VisibilityTimeout)"]
        DLQ["Dead-Letter Queue (Poison Pills)"]
        Comp["Saga Compensation (svc-07-orchestrator)"]
    end

    S3 -. "Risk Rejected (order.risk.evaluated)" .-> S7
    S5 -. "Stock Unavailable (order.reserved)" .-> S7
    S6 -. "Payment Declined (payment.declined)" .-> S7
    S7 -. "Compensate (Release Reserve)" .-> S5
    S2 & S3 & S4 & S5 & S6 & S7 & S8 & S9 -. "Transient Failure" .-> Retry
    Retry -. "Max Retries Exceeded" .-> DLQ
```

## Architectural Principles

1. **No Shared Databases:** Each service owns its own persistence boundary and communicates asynchronously via versioned events.
2. **Partitioned Ordering:** Events are keyed by `orderId` so state transitions for the same order remain ordered within a partition.
3. **At-Least-Once + Idempotency:** Brokers guarantee at-least-once delivery; every consumer enforces idempotent state transitions (`messageId` / `eventId` deduplication).
4. **Saga Coordination:** `svc-07-orchestrator` tracks terminal milestones and triggers compensating commands (e.g., `reserve.release`) when downstream steps fail.
5. **DLQ Isolation:** Poison pills are routed to service-specific DLQs after bounded retries rather than blocking healthy traffic.
