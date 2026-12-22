# Prompt 05: Plan a Cross-Service Feature or Contract Change

Use this prompt **before editing code** when a feature or refactor spans multiple microservices or touches shared event contracts. It keeps token usage low by reading only the architectural brain and outputs an incremental execution plan under `plans/`.

---

```markdown
You are acting as a Principal Distributed Systems Architect.

Feature / Change Request: <DESCRIBE_FEATURE_OR_TICKET>
Target Date & Slug: <YYYY-MM-DD>-<short-slug>

Context rule (FinOps / token efficiency):
1. Read ONLY `docs/00-flow-overview.md`, `docs/01-contracts-and-topics.md`, `contracts/*.schema.json`, and the relevant service sheets in `docs/services/*.md` (plus `docs/DEPENDENCIES.md` if present).
2. Do NOT scan full source code in `repo/*` yet unless a service sheet explicitly flags an ambiguity.
3. **Example-data guard:** If any target service lacks a real sheet in `docs/services/` (or only reference examples like `svc-01-ingest.md` exist), STOP and ask the developer to run `prompts/01-map-single-service.md` on the affected services first—never plan real features against example `order-pipeline-workspace` docs.

Tasks:
1. Identify all impacted upstream producers, downstream consumers, and saga/compensation paths.
2. Verify contract evolution safety:
   - If additive within `v1`, specify optional fields and safe consumer defaults.
   - If breaking (removing/renaming fields or changing types), require a `v2` schema and dual-publish rollout order (consumers before producers).
3. Verify idempotency, partition key (`orderId`), and DLQ/retry impact.
4. Write the execution plan to `plans/<YYYY-MM-DD>-<short-slug>.md` following `plans/_plan-template.md` exactly.
5. Stop and ask for human approval before modifying any code under `repo/*`.
```
