# AGENTS.md — Federated AI Workspace (Architectural Brain)

You are operating inside a **Federated AI Workspace** (`order-pipeline-workspace` template).

## 1. Workspace Topology & Git Boundaries

- **This repository (`.`):** Is the **architectural brain** and shared context hub. It stores end-to-end flows, event contracts, service memory sheets, and operational prompts.
- **Service repositories (`repo/<service-name>/`):** Contain the actual microservice source code. Each folder under `repo/` is an **independent Git repository** with its own commit history, CI/CD, and local `AGENTS.md`.
- **Never** treat this workspace as a monorepo or commit files from `repo/*` into this meta-repository.

## 2. Mandatory Context Loading Before Cross-Service Work

Before proposing or implementing any change that crosses a microservice boundary, you MUST read:
1. `docs/00-flow-overview.md` — End-to-end pipeline, retry, and DLQ topology.
2. `docs/01-contracts-and-topics.md` — Event schemas, topics/queues, and producer/consumer matrix.
3. The relevant service sheets in `docs/services/<service-name>.md` (or local `repo/<service-name>/docs/service-memory.md` if not yet consolidated).

## 3. Contract & Reprocessing Guardrails

- **Do NOT** alter event names, payload fields, partition keys, consumer group semantics, or retry/DLQ/reprocessing rules in one service without:
  1. Explicitly listing every impacted upstream producer and downstream consumer.
  2. Checking backward compatibility (additive optional fields vs. breaking schema changes).
  3. Flagging required updates in `docs/01-contracts-and-topics.md` and affected service sheets.

## 4. Dual-Layer Architectural Memory Consolidation

- Each microservice maintains its own local memory at `repo/<svc>/docs/service-memory.md` (or `repo/<svc>/.ai/service-memory.md`).
- When consolidating into this meta-repository:
  - Summarize into `docs/services/<svc>.md` following `docs/services/_service-template.md`.
  - Keep sheets concise and factual (inputs, outputs, idempotency, persistence, retry/DLQ, known bottlenecks)—never copy raw source code into `docs/`.
  - Update `docs/00-flow-overview.md` and `docs/01-contracts-and-topics.md` only when topology, contracts, or failure semantics change.
- **Cross-service evidence map (`docs/DEPENDENCIES.md`):** When `docs/DEPENDENCIES.md` exists (copied from `docs/_dependencies-template.md`), update the matching row with `repo/file:line` and status `confirmed` or `inferred` whenever a change in `repo/*` modifies Kafka producers/consumers, HTTP routes, DB tables/collections, shared Redis keys, or retry/DLQ rules. Keep `docs/00-flow-overview.md` and `docs/01-contracts-and-topics.md` as the canonical source for event topology and contracts (do not duplicate JSON schemas in `docs/DEPENDENCIES.md`).

## 5. Optional Reusable Skills (`federated-ai-skills`)

- If `.ai/skills/` (from `federated-ai-skills`) and `.ai/workspace.context.yaml` are present, resolve `{{NAMESPACE_KEY}}` placeholders from `.ai/workspace.context.yaml` before executing a skill or agent.
