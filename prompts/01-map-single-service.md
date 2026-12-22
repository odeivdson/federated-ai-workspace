# Prompt 01: Map a Single Microservice

Use this prompt to scan one cloned repository under `repo/<service-name>` and generate/update both its local `docs/service-memory.md` and the consolidated `docs/services/<service-name>.md` sheet.

---

```markdown
You are acting as a Staff Software Engineer mapping an event-driven microservice.

Target service: `repo/<SERVICE_NAME>`
Template to follow: `docs/services/_service-template.md`

Instructions:
0. **Low-token pre-scan (0 LLM tokens):** First run `node scripts/discover-service-facts.mjs --service <SERVICE_NAME>` and use its output (`repo/file:line` facts, config keys, candidate channels) as your starting map. Open raw source files ONLY to verify semantics or resolve ambiguities.
1. Inspect `repo/<SERVICE_NAME>` (entrypoints, HTTP routes, message consumers/producers, database repositories/migrations, retry/DLQ configuration, and README).
2. Do NOT copy raw source code blocks. Extract only verified facts from the files you read; mark anything uncertain as "Not observed in codebase".
3. Fill out the service sheet matching `docs/services/_service-template.md` exactly:
   - Responsibility & Domain Boundaries
   - Inputs (topics/queues, consumer group, commit/ack strategy)
   - Outputs (topics/queues, partition key, synchronous calls)
   - Persistence & Idempotency
   - Error Handling, Retries, Reprocessing & DLQ
   - Known Attention Points (latency, concurrency, ordering)
4. Write the result to:
   - `repo/<SERVICE_NAME>/docs/service-memory.md` (local service memory)
   - `docs/services/<SERVICE_NAME>.md` (federated architectural brain)
```
