# federated-ai-workspace

[![CI](https://github.com/odeivdson/federated-ai-workspace/actions/workflows/ci.yml/badge.svg)](https://github.com/odeivdson/federated-ai-workspace/actions/workflows/ci.yml)
![License](https://img.shields.io/badge/License-MIT-blue)
![Pattern](https://img.shields.io/badge/Architecture-Federated%20Workspace-blueviolet)
![AI-Ready](https://img.shields.io/badge/AI%20Agents-AGENTS.md%20%2B%20Prompts-brightgreen)

An open-source **reference template and context-engineering blueprint** for developing, maintaining, and auditing **multi-repo, event-driven microservice architectures** with AI coding agents—**without losing architectural memory across sessions** and **without forcing independent services into a monorepo**.

---

## The Real-World Problem

In event-driven systems (e.g., 9+ asynchronous microservices communicating over Kafka, RabbitMQ, or AWS SNS/SQS), AI coding agents face two structural failure modes:
1. **Context Amnesia Across Sessions:** Opening one microservice repo at a time hides upstream producers, downstream consumers, partition keys, and saga compensation rules.
2. **Monorepo Coupling:** Merging independent services into a monorepo just to give AI agents shared context breaks independent Git histories, team ownership, and CI/CD pipelines.

---

## Solution: Federated AI Workspace

This meta-repository acts as the **architectural brain** while cloning each microservice into `/repo/*` as an **independent Git repository**:

```text
federated-ai-workspace/               <-- Architectural Brain (this Git repo)
├── .ai/
│   └── workspace.context.yaml.example <-- Optional context for federated-ai-skills
├── .github/workflows/ci.yml          <-- Validation, E2E bootstrap & ADR governance CI
├── AGENTS.md                         <-- Cross-service rules & memory consolidation protocol
├── repos.example.json                <-- Provider-agnostic repo list (Azure DevOps / GitHub / GitLab)
├── workspace.code-workspace          <-- Auto-generated multi-root IDE workspace (gitignored)
├── contracts/                        <-- Machine-readable JSON Schemas (Draft 2020-12)
│   ├── order.envelope.v1.schema.json
│   └── order.ingested.v1.schema.json
├── docs/
│   ├── 00-flow-overview.md           <-- End-to-end Mermaid topology (happy path + retry/DLQ)
│   ├── 01-contracts-and-topics.md    <-- Event envelope & producer/consumer contract matrix
│   ├── adr/                          <-- Architecture Decision Records
│   └── services/
│       ├── _service-template.md      <-- Standardized, low-token service memory sheet
│       └── svc-01-ingest.md          <-- Reference service sheet example
├── plans/                            <-- Project & cross-service execution plans
│   └── _plan-template.md             <-- Standardized execution plan template
├── prompts/                          <-- Copy-paste operational prompts (01..05)
├── scripts/
│   ├── bootstrap-workspace.ps1       <-- Windows / PowerShell 5.1+ & 7+ bootstrap
│   ├── bootstrap-workspace.sh        <-- Linux / macOS / WSL Bash bootstrap
│   ├── validate-brain.mjs            <-- Zero-dependency brain & contract validator
│   └── validate-brain.test.mjs       <-- Node.js built-in unit tests (node --test)
├── templates/
│   ├── service-AGENTS.md.example     <-- Drop-in AGENTS.md for each microservice repo
│   ├── service-memory-drift-check.yml <-- GitHub Actions drift reminder template
│   └── azure-pipelines-memory-drift-check.yml <-- Azure Pipelines drift warning template
└── repo/                             <-- Independent Git clones (gitignored)
    ├── svc-01-ingest/                <-- Own .git, CI/CD, and docs/service-memory.md
    ├── ...
    └── svc-09-dispatch/
```

```mermaid
flowchart TB
    Meta["Meta-Repo: federated-ai-workspace (AGENTS.md + Contracts + E2E Flow)"]
    WS["workspace.code-workspace (Multi-Root IDE Context)"]
    S1["repo/svc-01-ingest (Independent .git + service-memory.md)"]
    S2["repo/svc-02-enrich (Independent .git + service-memory.md)"]
    S9["repo/svc-09-dispatch (Independent .git + service-memory.md)"]

    Meta --> WS
    S1 --> WS
    S2 --> WS
    S9 --> WS
    S1 -. "Prompt 01/03: Consolidate" .-> Meta
    S2 -. "Prompt 01/03: Consolidate" .-> Meta
    S9 -. "Prompt 01/03: Consolidate" .-> Meta
```

---

## Dual-Layer Memory Strategy

1. **Local Service Memory (`repo/<svc>/docs/service-memory.md`):**
   - Governed by `templates/service-AGENTS.md.example` inside each microservice repo.
   - Updated **only** when a feature changes inputs, outputs, event contracts, domain rules, retry/DLQ policies, idempotency, or persistence—preventing noise in trivial PRs.
2. **Federated Brain (`docs/services/*.md`, `docs/00-flow-overview.md`, `docs/01-contracts-and-topics.md`):**
   - Governed by root `AGENTS.md`.
   - Agents read the consolidated service sheets (~1–2 KB each) instead of scanning 9 full codebases, keeping token usage low and architectural decisions consistent.

---

## Quick Start (4 Steps)

### 1. Configure Your Repositories (`repos.local.json`)

Copy `repos.example.json` to `repos.local.json` (gitignored) and set your Git provider's `baseUrl` and `urlSuffix`:

- **Azure DevOps (HTTPS):** `"baseUrl": "https://dev.azure.com/your-org/your-project/_git"`, `"urlSuffix": ""`
- **GitHub / GitLab (HTTPS):** `"baseUrl": "https://github.com/your-org"`, `"urlSuffix": ".git"`
- **GitHub / GitLab (SSH):** `"baseUrl": "git@github.com:your-org"`, `"urlSuffix": ".git"`

```bash
cp repos.example.json repos.local.json
```

### 2. Bootstrap the Federated Workspace

**Windows (PowerShell):**
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\bootstrap-workspace.ps1
```

**macOS / Linux / WSL (Bash):**
```bash
chmod +x ./scripts/bootstrap-workspace.sh
./scripts/bootstrap-workspace.sh
```

> Both scripts clone missing repos, safely `git fetch --all --prune && git pull --ff-only` clean repos, skip repos with uncommitted changes, and generate `workspace.code-workspace`.
>
> **Morning Sync Options:**
> - Fast onboarding: add `-Shallow` (`--shallow`) for `--depth 1` clones, or `-Only "svc-01-ingest,svc-02-enrich"` (`--only`) to sync specific services.
> - First-time service setup: add `-InitAgents` (`--init-agents`) to copy `templates/service-AGENTS.md.example` into any service repo missing an `AGENTS.md`.
> - Per-repo overrides: individual entries in `repos.local.json` may specify optional `"url"` and `"branch"` fields.

### 3. Map & Consolidate Service Memory

Open `workspace.code-workspace` in your AI-enabled IDE and run:
1. [`prompts/01-map-single-service.md`](prompts/01-map-single-service.md) for each service.
2. [`prompts/02-consolidate-e2e-flow.md`](prompts/02-consolidate-e2e-flow.md) to synchronize the E2E flow and contract matrix.

### 4. Daily Developer Workflow (Self-Service)

Developers have full autonomy to run every step locally without waiting on platform teams:

1. **Morning Status Check (read-only):** See branch, ahead/behind, and dirty files across all services before pulling:
   - Windows: `powershell -ExecutionPolicy Bypass -File .\scripts\bootstrap-workspace.ps1 -Status`
   - Linux/macOS: `./scripts/bootstrap-workspace.sh --status`
2. **Morning Sync:** Pull clean repos safely (`git pull --ff-only`, skipping dirty ones):
   - Windows: `powershell -ExecutionPolicy Bypass -File .\scripts\bootstrap-workspace.ps1`
   - Linux/macOS: `./scripts/bootstrap-workspace.sh`
3. **Plan Cross-Service Work:** Run [`prompts/05-plan-cross-service-change.md`](prompts/05-plan-cross-service-change.md) to save an incremental plan under `plans/` before editing code.
4. **Sync Feature Memory & Audit Reliability:**
   - After implementing a feature: run [`prompts/03-sync-feature-memory.md`](prompts/03-sync-feature-memory.md).
   - Before production releases or incidents: run [`prompts/04-audit-message-loss-and-duplication.md`](prompts/04-audit-message-loss-and-duplication.md) to catch silent message loss and non-idempotent handlers.
5. **Pre-PR Self-Check (zero LLM tokens):**
   ```bash
   node scripts/validate-brain.mjs --base-ref origin/main
   ```

### Optional: Compose with `federated-ai-skills`

For reusable engineering skills (`spec-to-plan`, `contract-driven-implementation`, `test-edge-cases`, `legacy-impact-map`, `dlq-incident-triage`, `adr-writer`) and `pr-reviewer` / `context-curator` agents, attach [`federated-ai-skills`](https://github.com/odeivdson/federated-ai-skills):

```bash
git submodule add https://github.com/odeivdson/federated-ai-skills.git .ai/skills
cp .ai/workspace.context.yaml.example .ai/workspace.context.yaml
```

### Automated Governance & Anti-Drift

- **Validate architectural brain & contracts locally (zero LLM tokens):**
  ```bash
  node scripts/validate-brain.mjs --strict
  ```
- **Formal event schemas:** Machine-readable JSON Schemas live in [`contracts/`](contracts/README.md). Use `--base-ref origin/main` in `scripts/validate-brain.mjs` to catch breaking schema changes before opening a PR (and run `node --test scripts/validate-brain.test.mjs` to verify the validator itself).
- **Execution plans:** Store cross-service or feature execution plans in [`plans/`](plans/README.md) using [`plans/_plan-template.md`](plans/_plan-template.md).
- **Prevent drift in service PRs:** Copy [`templates/service-memory-drift-check.yml`](templates/service-memory-drift-check.yml) (GitHub Actions) or [`templates/azure-pipelines-memory-drift-check.yml`](templates/azure-pipelines-memory-drift-check.yml) (Azure DevOps) into each microservice repository.

---

## License

MIT — see [LICENSE](LICENSE).
