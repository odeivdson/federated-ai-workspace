# Contributing

This repository is the **architectural brain** of the federated multi-repo workspace. Independent microservice source code lives under `repo/*` (gitignored) and is **never** committed here.

## Day-1 Squad Setup (10 min)

1. Ensure Node.js `>= 20` (tested in CI on Node 20; compatible with newer Node LTS/Current).
2. Copy `repos.example.json` to `repos.local.json` (gitignored) and set your squad's real Git `baseUrl`, `urlSuffix`, and repositories.
3. Validate your local config:
   - Windows: `powershell -ExecutionPolicy Bypass -File .\scripts\bootstrap-workspace.ps1 -CheckConfig`
   - Linux/macOS/WSL: `./scripts/bootstrap-workspace.sh --check-config`
4. Bootstrap the workspace:
   - Windows: `powershell -ExecutionPolicy Bypass -File .\scripts\bootstrap-workspace.ps1`
   - Linux/macOS/WSL: `./scripts/bootstrap-workspace.sh`
5. *(Optional)* Enable the local pre-commit hook (zero dependencies):
   ```bash
   git config core.hooksPath .githooks
   ```
6. *(Optional)* To attach `federated-ai-skills`, copy `.ai/workspace.context.yaml.example` to `.ai/workspace.context.yaml`.

### Day-0 Reset (Moving from Example to Real Squad Services)

Before running `prompts/05-plan-cross-service-change.md` on a real feature:
1. Replace `repos.local.json` with your real service names (start with the 2–3 services touched by your first feature via `-Only` / `--only`).
2. Run `node scripts/discover-service-facts.mjs --service <svc>` (0 tokens) and then [`prompts/01-map-single-service.md`](prompts/01-map-single-service.md) on those services first—**keep section headings in English** (`## 1. Responsibility & Domain Boundaries`, `## 2. Inputs`, `## 3. Outputs`, etc.) so `scripts/validate-brain.mjs` parses them reliably.
3. In a **private fork**, replace or remove the reference example files (`docs/services/svc-01-ingest.md`, `contracts/order.*.schema.json`, and example rows in `docs/00-flow-overview.md` / `docs/01-contracts-and-topics.md`) so agents never mix example `order-pipeline-workspace` assumptions with your domain.
4. *(Optional)* Copy `docs/_dependencies-template.md` to `docs/DEPENDENCIES.md` (gitignored by default; unignore in private forks to review in PRs) to track `repo/file:line` evidence, HTTP calls, and shared DB/Redis resources.

## Squad Prompt Cheat Sheet

| Situation | Prompt to Run |
| :--- | :--- |
| Service not mapped yet (or major rewrite) | [`prompts/01-map-single-service.md`](prompts/01-map-single-service.md) |
| Multiple services changed; reconcile E2E flow | [`prompts/02-consolidate-e2e-flow.md`](prompts/02-consolidate-e2e-flow.md) |
| Feature spans multiple services or changes a contract (**before coding**) | [`prompts/05-plan-cross-service-change.md`](prompts/05-plan-cross-service-change.md) |
| Finished a feature that changed boundaries, contracts, retries, or DB | [`prompts/03-sync-feature-memory.md`](prompts/03-sync-feature-memory.md) |
| Pre-release check or suspicion of message loss / duplicate side effects | [`prompts/04-audit-message-loss-and-duplication.md`](prompts/04-audit-message-loss-and-duplication.md) |

## Contract Evolution, Ownership & ADRs

- **Additive changes (`v1`):** Only optional fields with safe consumer defaults are allowed in an existing major version.
- **Breaking changes (`v2`):** Removing/renaming fields, deleting schemas, or tightening constraints requires a new major version (`v2`), an update to `docs/01-contracts-and-topics.md` (including `Owner` and `Status`), and an ADR under `docs/adr/`.
- **Single-PR sync:** When a contract changes, update `contracts/`, `docs/01-contracts-and-topics.md`, and `docs/00-flow-overview.md` in the same PR to avoid parallel merge conflicts on the diagram/matrix.

## `plans/` Hygiene & 2-Week Adoption Signals

- **Plans hygiene:** Mark finished plans as `Status: Completed` and move stale/completed plans to `plans/archive/` (or delete obsolete drafts) so agents always read active plans only.
- **2-week health check (zero bureaucracy):**
  1. `%` of services with a sheet in `docs/services/` and `Last Verified <= 90 days` (`node scripts/validate-brain.mjs --strict`).
  2. Cross-service changes planned under `plans/` before editing `repo/*`.
  3. Memory drift checks enabled in active microservice repos (with `ARCH_REGEX` tuned to each stack).

## Pre-PR Verification

Run locally before opening a PR:

```bash
node scripts/validate-brain.mjs --base-ref origin/main
node scripts/validate-brain.mjs --config repos.local.json
node --test scripts/validate-brain.test.mjs
```

Keep PRs focused and atomic—one contract, service sheet, ADR, or script change per PR whenever possible.
