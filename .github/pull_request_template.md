## Summary

<!-- Briefly describe what changed and why. -->

## Type of Change

- [ ] Service memory update (`docs/services/*.md`)
- [ ] Contract / schema update (`contracts/*.schema.json`, `docs/01-contracts-and-topics.md`)
- [ ] Execution plan (`plans/*.md`)
- [ ] ADR (`docs/adr/*.md`)
- [ ] Scripts / CI / Governance (`scripts/`, `.github/`)

## Verification Checklist

- [ ] `node scripts/validate-brain.mjs --base-ref origin/main` passed locally
- [ ] `node --test scripts/validate-brain.test.mjs` passed (if `scripts/` changed)
- [ ] Backward compatibility verified (additive optional fields only in `v1`; breaking changes use `v2` + ADR)
- [ ] Zero secrets, tokens, or `repos.local.json` / `repo/*` files committed
- [ ] Related Jira / ticket linked (if applicable)
