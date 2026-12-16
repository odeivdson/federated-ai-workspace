# Event Contracts (`contracts/`)

This directory holds machine-readable JSON Schemas for the asynchronous events documented in [`docs/01-contracts-and-topics.md`](../docs/01-contracts-and-topics.md).

## Conventions

- **Naming:** `<event-type>.schema.json` (e.g., `order.ingested.v1.schema.json`).
- **Envelope:** Every event MUST conform to [`order.envelope.v1.schema.json`](order.envelope.v1.schema.json).
- **Backward Compatibility:**
  - Within the same major version (`v1`), only **additive optional** fields are allowed.
  - Breaking changes require a new version (`v2`), dual-publishing during migration, and updating `docs/01-contracts-and-topics.md`.
