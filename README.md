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
├── AGENTS.md                         <-- Cross-service rules & memory consolidation protocol
├── repos.example.json                <-- Provider-agnostic repo list (Azure DevOps / GitHub / GitLab)
├── workspace.code-workspace          <-- Auto-generated multi-root IDE workspace (gitignored)
├── docs/
│   ├── 00-flow-overview.md           <-- End-to-end Mermaid topology (happy path + retry/DLQ)
│   ├── 01-contracts-and-topics.md    <-- Event envelope & producer/consumer contract matrix
│   └── services/
│       └── _service-template.md      <-- Standardized, low-token service memory sheet
├── prompts/                          <-- Copy-paste operational prompts (map, consolidate, sync, audit)
├── scripts/
│   ├── bootstrap-workspace.ps1       <-- Windows / PowerShell 5.1+ & 7+ bootstrap
│   └── bootstrap-workspace.sh        <-- Linux / macOS / WSL Bash bootstrap
├── templates/
│   └── service-AGENTS.md.example     <-- Drop-in AGENTS.md for each microservice repo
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

> Both scripts clone missing repos, safely `git fetch --all --prune && git pull --ff-only` clean repos, skip repos with uncommitted changes, and generate `workspace.code-workspace`. You can also override settings via CLI flags (`-BaseUrl`, `-TargetDir`, `-Branch` or `--base-url`, `--target-dir`, `--branch`).

### 3. Map & Consolidate Service Memory

Open `workspace.code-workspace` in your AI-enabled IDE and run:
1. [`prompts/01-map-single-service.md`](prompts/01-map-single-service.md) for each service.
2. [`prompts/02-consolidate-e2e-flow.md`](prompts/02-consolidate-e2e-flow.md) to synchronize the E2E flow and contract matrix.

### 4. Sync Features & Audit Reliability

- After implementing a feature: run [`prompts/03-sync-feature-memory.md`](prompts/03-sync-feature-memory.md).
- Before production releases or incidents: run [`prompts/04-audit-message-loss-and-duplication.md`](prompts/04-audit-message-loss-and-duplication.md) to catch silent message loss and non-idempotent handlers.

### Optional: Compose with `federated-ai-skills`

For reusable engineering skills (`spec-to-plan`, `contract-driven-implementation`, `test-edge-cases`, `legacy-impact-map`, `dlq-incident-triage`, `adr-writer`) and `pr-reviewer` / `context-curator` agents, attach [`federated-ai-skills`](https://github.com/odeivdson/federated-ai-skills):

```bash
git submodule add https://github.com/odeivdson/federated-ai-skills.git .ai/skills
```

---

## License

MIT — see [LICENSE](LICENSE).
