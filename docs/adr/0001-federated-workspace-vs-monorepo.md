# ADR-0001: Federated Meta-Repo Workspace vs. Monorepo for Multi-Service AI Context

- **Status:** Accepted
- **Date:** 2026-12-12
- **Authors:** Deivdson Oliveira

## Context

Event-driven microservice architectures (e.g., 9+ decoupled services) often suffer from AI-agent context loss when each repository is opened in isolation. Merging all services into a single monorepo solves shared visibility but disrupts independent CI/CD pipelines, team ownership, and repository permissions.

## Decision

We will use a **Federated Meta-Repository** (`federated-ai-workspace`) as the architectural brain, while cloning individual microservices into `repo/<service-name>/` as **independent Git repositories** (gitignored by the meta-repo) and stitching them together via a generated `workspace.code-workspace`.

## Alternatives Considered

- **Single Monorepo:** Rejected because migrating existing multi-repo pipelines, permissions, and release cycles is disruptive and unnecessary just to share architectural context.
- **Ad-hoc local folders without a meta-repo:** Rejected because cross-service flows, event contracts, and operational prompts would remain undocumented or scattered across personal notes.

## Consequences

- **Positive:** Preserves independent Git histories and CI/CD per microservice while giving AI agents a unified multi-root workspace and shared architectural brain.
- **Negative:** Requires running `bootstrap-workspace` to sync repositories locally and periodically consolidating service memory into `docs/services/`.
