# Contributing

This repository is the **architectural brain** of the federated multi-repo workspace. Independent microservice source code lives under `repo/*` (gitignored) and is **never** committed here.

## Day-1 Squad Setup

1. Copy `repos.example.json` to `repos.local.json` (gitignored) and set your squad's real Git `baseUrl`, `urlSuffix`, and repositories.
2. Validate your local config:
   - Windows: `powershell -ExecutionPolicy Bypass -File .\scripts\bootstrap-workspace.ps1 -CheckConfig`
   - Linux/macOS/WSL: `./scripts/bootstrap-workspace.sh --check-config`
3. Bootstrap the workspace:
   - Windows: `powershell -ExecutionPolicy Bypass -File .\scripts\bootstrap-workspace.ps1`
   - Linux/macOS/WSL: `./scripts/bootstrap-workspace.sh`
4. (Optional) To attach `federated-ai-skills`, copy `.ai/workspace.context.yaml.example` to `.ai/workspace.context.yaml`.

## Contract Evolution & ADRs

- **Additive changes (`v1`):** Only optional fields with safe consumer defaults are allowed in an existing major version.
- **Breaking changes (`v2`):** Removing/renaming fields, deleting schemas, or tightening constraints requires a new major version (`v2`), an update to `docs/01-contracts-and-topics.md`, and an ADR under `docs/adr/`.

## Pre-PR Verification

Run locally before opening a PR:

```bash
node scripts/validate-brain.mjs --base-ref origin/main
node scripts/validate-brain.mjs --config repos.local.json
node --test scripts/validate-brain.test.mjs
```

Keep PRs focused and atomic—one contract, service sheet, ADR, or script change per PR whenever possible.
