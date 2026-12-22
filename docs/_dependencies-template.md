# Cross-Service Dependency & Evidence Map (`order-pipeline-workspace`)

- **Last Verified:** `<YYYY-MM-DD>`
- **Scope:** `svc-01-ingest` .. `svc-09-dispatch` (adjust to your active `repos.local.json` set)
- **Evidence Rule:** Every row must cite `repo/path/file:line` or a config key; rows without observed evidence must be marked `inferred`.
- **Canonical Boundary:** [docs/00-flow-overview.md](00-flow-overview.md) and [docs/01-contracts-and-topics.md](01-contracts-and-topics.md) remain the canonical source for E2E event topology and event contracts. This document tracks **code-level evidence, synchronous HTTP calls, shared DB/Redis resources, and operational couplings** without duplicating JSON schemas.

## 1. Coupling & Recovery View (`mermaid`)

> Generic reference diagram grouped by role (Entry, Core, Integration/Output, Recovery). Replace labels locally with observed couplings—highlight synchronous HTTP calls and shared DB/Redis dependencies that do not appear in the event-only flow.

```mermaid
flowchart LR
    subgraph Entry["Entry"]
        S1["svc-01-ingest"]
        S2["svc-02-enrich"]
    end

    subgraph Core["Core"]
        S3["svc-03-risk-check"]
        S4["svc-04-pricing"]
        S5["svc-05-reserve"]
        S6["svc-06-payment"]
        S7["svc-07-orchestrator"]
    end

    subgraph Output["Integration / Output"]
        S8["svc-08-notify"]
        S9["svc-09-dispatch"]
    end

    subgraph Recovery["Recovery (Retry / DLQ / Reprocessor)"]
        Retry["Retry Queue / Backoff"]
        DLQ["Service DLQs"]
        Reproc["Manual / Automated Reprocessor"]
    end

    subgraph Shared["Shared Resources (Audit Target)"]
        SharedDB["Shared DB / Collection"]
        SharedCache["Shared Redis / Key Prefix"]
    end

    S1 -->|Kafka| S2
    S2 -->|Kafka| S3
    S3 -->|Kafka| S4
    S4 -->|Kafka| S5
    S5 -->|Kafka| S6
    S6 -->|Kafka| S7
    S7 -->|Kafka| S8
    S7 -->|Kafka| S9

    S2 -. "HTTP (sync example)" .-> S4
    S5 -. "DB (shared audit)" .-> SharedDB
    S6 -. "Redis (shared audit)" .-> SharedCache

    S2 & S3 & S4 & S5 & S6 & S7 & S8 & S9 -. "Transient error" .-> Retry
    Retry -. "Max retries" .-> DLQ
    DLQ -. "Controlled redrive" .-> Reproc
    Reproc -. "Re-entry" .-> S2
```

## 2. Reference Matrix (Evidence-Backed)

| Source | Destination | Type | Channel (Topic / Route / Collection / Key) | Evidence (`repo/file:line`) | Status |
| --- | --- | --- | --- | --- | --- |
| `svc-01-ingest` | `svc-02-enrich` | `Kafka` | `order.ingested` | `repo/svc-01-ingest/src/producer.ext:42` | `confirmed` |
| `svc-02-enrich` | `svc-04-pricing` | `HTTP` | `GET /v1/pricing/preview` | `<repo/path/file:line or config key>` | `inferred` |
| `svc-05-reserve` | `svc-07-orchestrator` | `DB` | `<db.collection_or_table>` | `<repo/path/file:line or config key>` | `inferred` |
| `svc-06-payment` | `svc-07-orchestrator` | `Redis` | `<key-prefix:*>` | `<repo/path/file:line or config key>` | `inferred` |

> Allowed `Status` values: `confirmed` (verified directly in code/config) or `inferred` (not yet verified at `file:line`).

## 3. Attention Points & Architectural Audit

- **Retry / Re-entry Loops:** Document any consumer or reprocessor that republishes to an upstream topic or triggers cyclic retries/DLQ redrives without idempotency guards.
  - _Example:_ `<svc-x -> retry/DLQ -> svc-y | Evidence: repo/file:line | Risk & Mitigation>`
- **Orphan Topics / Queues:** List topics produced with no known consumer or consumed with no known producer.
  - _Example:_ `<topic-name | Producer/Consumer only | Evidence: repo/file:line>`
- **Contract Drift:** Flag divergences between actual producer/consumer code and [docs/01-contracts-and-topics.md](01-contracts-and-topics.md) or `contracts/*.schema.json`.
  - _Example:_ `<topic-name / route | Observed vs. documented field | Evidence: repo/file:line>`
- **Shared DB / Redis Audit (`No Shared Databases` Principle):** Flag any violation of principle #1 in [docs/00-flow-overview.md](00-flow-overview.md#architectural-principles) where two or more services read/write the same database, table, collection, or Redis key prefix.
  - _Example:_ `<resource-name | Services sharing access | Evidence: repo/file:line | Status: confirmed/inferred>`

## 4. Quick Update Guide (3 Steps)

1. **Copy locally:** Copy `docs/_dependencies-template.md` to `docs/DEPENDENCIES.md` (gitignored by default so private repo names and internal topics stay out of the public template). *Teams using a private fork may remove `docs/DEPENDENCIES.md` from `.gitignore` to version and review it in PRs.*
2. **Bootstrap candidates (0 tokens):** Run `node scripts/discover-service-facts.mjs --all` to extract deterministic `repo/file:line` evidence, candidate shared channels, orphan topics, and shared DB/Redis config keys (marked `inferred` until verified).
3. **Update & reconcile before merge:** Whenever a PR or change in `repo/*` touches Kafka producers/consumers, HTTP routes, DB tables/collections, shared Redis keys, or retry/DLQ policies, update the matching row with `repo/file:line` (`confirmed` or `inferred`), keep `docs/00-flow-overview.md` and `docs/01-contracts-and-topics.md` synchronized, and record new findings in Section 3.
