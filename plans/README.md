# Execution Plans (`plans/`)

This directory hosts structured, versioned **execution plans** for cross-service initiatives, contract migrations, and complex features spanning one or more repositories under `repo/*`.

## Conventions

- **Naming:** `YYYY-MM-DD-<short-slug>.md` (e.g., `2026-12-16-order-cancellation-saga.md`).
- **Template:** Start every new plan from [`_plan-template.md`](_plan-template.md).
- **Lifecycle:** `Draft` -> `Approved` -> `In Progress` -> `Completed` (or `Superseded`).
- **Archive Hygiene:** Move finished or superseded plans to `plans/archive/` (or remove obsolete drafts) so AI agents read only active plans.
- **Cross-Service Rule:** Before finalizing a plan that touches shared events or multiple microservices, verify impact against:
  - [`docs/00-flow-overview.md`](../docs/00-flow-overview.md)
  - [`docs/01-contracts-and-topics.md`](../docs/01-contracts-and-topics.md)
  - [`contracts/`](../contracts/README.md)
