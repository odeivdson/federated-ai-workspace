#!/usr/bin/env node
/**
 * Deterministic validator for the Federated AI Workspace architectural brain.
 * Zero external dependencies (Node.js built-ins only), zero LLM token cost.
 *
 * Validates:
 * 1. repos.example.json structure and required fields.
 * 2. Service sheets in docs/services/*.md contain all required template sections.
 * 3. Async topics/queues declared in service sheets exist in docs/01-contracts-and-topics.md.
 * 4. FinOps & freshness guardrails on service sheets (size <= 4 KB, no raw code dumps, Last Verified <= 90 days).
 * 5. JSON Schemas in contracts/*.schema.json are valid JSON and match docs/01-contracts-and-topics.md.
 * 6. Optional --base-ref <git-ref> breaking-change detection for existing contracts/*.schema.json.
 * 7. Execution plans in plans/*.md contain all required template sections.
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");

const MAX_SHEET_BYTES = 4096;
const MAX_CODE_BLOCK_LINES = 10;
const MAX_STALE_DAYS = 90;

const REQUIRED_SERVICE_SECTIONS = [
  "## 1. Responsibility & Domain Boundaries",
  "## 2. Inputs",
  "## 3. Outputs",
  "## 4. Persistence & Idempotency",
  "## 5. Error Handling, Retries, Reprocessing & DLQ",
  "## 6. Known Attention Points",
];

function relPath(filePath) {
  return path.relative(ROOT, filePath).split(path.sep).join("/");
}

function parseContractsTopics(contractsDoc) {
  const topics = new Set();
  const eventTypes = new Set();

  if (!fs.existsSync(contractsDoc)) {
    return { topics, eventTypes };
  }

  let inMatrix = false;
  const lines = fs.readFileSync(contractsDoc, "utf8").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith("## Producer / Consumer Matrix")) {
      inMatrix = true;
      continue;
    }
    if (inMatrix && line.startsWith("## ")) {
      break;
    }
    if (!inMatrix || !line.startsWith("|")) {
      continue;
    }
    const cols = line
      .replace(/^\|+|\|+$/g, "")
      .split("|")
      .map((c) => c.trim().replace(/^`|`$/g, ""));
    if (cols.length < 2) {
      continue;
    }
    if (cols[0] === "Topic / Queue" || cols[0].startsWith("---")) {
      continue;
    }
    topics.add(cols[0]);
    eventTypes.add(cols[1]);
  }

  return { topics, eventTypes };
}

function extractServiceTopics(sheetText) {
  const found = [];
  let section = null;
  for (const rawLine of sheetText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.startsWith("## 2. Inputs")) {
      section = "inputs";
      continue;
    }
    if (line.startsWith("## 3. Outputs")) {
      section = "outputs";
      continue;
    }
    if (line.startsWith("## ")) {
      section = null;
      continue;
    }
    if (!section || !line.startsWith("|")) {
      continue;
    }

    const cols = line
      .replace(/^\|+|\|+$/g, "")
      .split("|")
      .map((c) => c.trim());
    if (cols.length < 2) {
      continue;
    }
    const col0 = cols[0].replace(/^`|`$/g, "").trim();
    const col1 = cols[1].replace(/^`|`$/g, "").trim();

    if (col0 === "Source" || col0 === "Target" || col0.startsWith("---")) {
      continue;
    }

    const isHttp =
      col1.toUpperCase().includes("HTTP") ||
      col0.startsWith("/") ||
      col0.startsWith("http");
    if (isHttp) {
      continue;
    }

    if (col1.includes("Topic") || col1.includes("Queue") || col1.includes("Event")) {
      const m = cols[0].match(/`([^`]+)`/);
      const topicName = m ? m[1] : col0;
      if (topicName) {
        found.push(topicName);
      }
    }
  }
  return found;
}

function checkSheetFinopsAndFreshness(sheetPath, text, warnings) {
  const rel = relPath(sheetPath);
  const sizeBytes = Buffer.byteLength(text, "utf8");
  if (sizeBytes > MAX_SHEET_BYTES) {
    warnings.push(
      `${rel} is ${sizeBytes} bytes (> ${MAX_SHEET_BYTES}B FinOps budget); keep service sheets concise (~1-2 KB).`
    );
  }

  let inFence = false;
  let fenceLines = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().startsWith("```")) {
      if (inFence) {
        if (fenceLines > MAX_CODE_BLOCK_LINES) {
          warnings.push(
            `${rel} contains a ${fenceLines}-line code block (> ${MAX_CODE_BLOCK_LINES}); never copy raw source code into service sheets.`
          );
        }
        inFence = false;
        fenceLines = 0;
      } else {
        inFence = true;
        fenceLines = 0;
      }
    } else if (inFence) {
      fenceLines += 1;
    }
  }

  const m = text.match(/\*\*Last Verified:\*\*\s*`?(\d{4}-\d{2}-\d{2})`?/);
  if (m) {
    const parsed = new Date(`${m[1]}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime())) {
      warnings.push(`${rel} has invalid Last Verified date: '${m[1]}'`);
    } else {
      const now = new Date();
      const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
      const ageDays = Math.floor((todayUtc - parsed.getTime()) / (1000 * 60 * 60 * 24));
      if (ageDays > MAX_STALE_DAYS) {
        warnings.push(
          `${rel} Last Verified is ${ageDays} days old (${m[1]} > ${MAX_STALE_DAYS}d).`
        );
      }
    }
  }
}

function validateReposExample(errors) {
  const cfgPath = path.join(ROOT, "repos.example.json");
  if (!fs.existsSync(cfgPath)) {
    errors.push("Missing repos.example.json");
    return;
  }

  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  } catch (err) {
    errors.push(`Invalid JSON in repos.example.json: ${err.message}`);
    return;
  }

  if (!Array.isArray(cfg.repositories) || cfg.repositories.length === 0) {
    errors.push("repos.example.json must contain a non-empty 'repositories' array");
    return;
  }

  const seen = new Set();
  cfg.repositories.forEach((repo, idx) => {
    if (!repo || typeof repo.name !== "string" || !repo.name) {
      errors.push(`repos.example.json repositories[${idx}] is missing 'name'`);
      return;
    }
    if (seen.has(repo.name)) {
      errors.push(`repos.example.json contains duplicate repository name: ${repo.name}`);
    }
    seen.add(repo.name);
  });
}

function validateServiceSheets(knownTopics, errors, warnings) {
  const servicesDir = path.join(ROOT, "docs", "services");
  if (!fs.existsSync(servicesDir)) {
    errors.push("Missing docs/services directory");
    return 0;
  }

  const sheets = fs
    .readdirSync(servicesDir)
    .filter((f) => f.endsWith(".md") && f !== "_service-template.md")
    .sort()
    .map((f) => path.join(servicesDir, f));

  for (const sheet of sheets) {
    const text = fs.readFileSync(sheet, "utf8");
    const rel = relPath(sheet);

    for (const reqSection of REQUIRED_SERVICE_SECTIONS) {
      if (!text.includes(reqSection)) {
        errors.push(`${rel} missing required section: '${reqSection}'`);
      }
    }

    for (const topic of extractServiceTopics(text)) {
      if (!knownTopics.has(topic)) {
        errors.push(
          `${rel} references topic '${topic}' which is not listed in docs/01-contracts-and-topics.md`
        );
      }
    }

    checkSheetFinopsAndFreshness(sheet, text, warnings);
  }

  return sheets.length;
}

function compareSchemaObjects(oldObj, newObj, jsonPath, relFile, errors) {
  const oldReq = new Set(Array.isArray(oldObj?.required) ? oldObj.required : []);
  const newReq = Array.isArray(newObj?.required) ? newObj.required : [];
  const addedReq = newReq.filter((r) => !oldReq.has(r)).sort();
  if (addedReq.length > 0) {
    errors.push(
      `Breaking change in ${relFile} at '${jsonPath}': newly required field(s) ${JSON.stringify(
        addedReq
      )}. Create a new major version (e.g., v2) instead.`
    );
  }

  const oldProps = oldObj?.properties ?? {};
  const newProps = newObj?.properties ?? {};
  for (const [propName, oldProp] of Object.entries(oldProps)) {
    const propPath = `${jsonPath}.${propName}`;
    if (!(propName in newProps)) {
      errors.push(
        `Breaking change in ${relFile} at '${propPath}': property removed. Create a new major version (e.g., v2) instead.`
      );
      continue;
    }
    const newProp = newProps[propName];
    if (oldProp && typeof oldProp === "object" && newProp && typeof newProp === "object") {
      if (oldProp.type && newProp.type && oldProp.type !== newProp.type) {
        errors.push(
          `Breaking change in ${relFile} at '${propPath}': type changed from '${oldProp.type}' to '${newProp.type}'.`
        );
      }
      if ("properties" in oldProp || "required" in oldProp) {
        compareSchemaObjects(oldProp, newProp, propPath, relFile, errors);
      }
    }
  }
}

function checkBreakingContracts(baseRef, schemas, errors) {
  for (const schemaPath of schemas) {
    const rel = relPath(schemaPath);
    const proc = spawnSync("git", ["-C", ROOT, "show", `${baseRef}:${rel}`], {
      encoding: "utf8",
    });
    if (proc.status !== 0) {
      continue;
    }
    try {
      const oldSchema = JSON.parse(proc.stdout);
      const newSchema = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
      compareSchemaObjects(oldSchema, newSchema, "$", rel, errors);
    } catch {
      // Invalid JSON already reported
    }
  }
}

function validateContracts(knownEventTypes, baseRef, errors) {
  const contractsDir = path.join(ROOT, "contracts");
  if (!fs.existsSync(contractsDir)) {
    return 0;
  }

  const schemas = fs
    .readdirSync(contractsDir)
    .filter((f) => f.endsWith(".schema.json"))
    .sort()
    .map((f) => path.join(contractsDir, f));

  for (const schemaPath of schemas) {
    const rel = relPath(schemaPath);
    let data;
    try {
      data = JSON.parse(fs.readFileSync(schemaPath, "utf8"));
    } catch (err) {
      errors.push(`Invalid JSON in ${rel}: ${err.message}`);
      continue;
    }

    if (!data.$schema || !data.title) {
      errors.push(`${rel} must define '$schema' and 'title'`);
    }

    const stemEvent = path.basename(schemaPath, ".schema.json");
    if (stemEvent !== "order.envelope.v1" && !knownEventTypes.has(stemEvent)) {
      errors.push(`${rel} event '${stemEvent}' is not listed in docs/01-contracts-and-topics.md`);
    }
  }

  if (baseRef) {
    checkBreakingContracts(baseRef, schemas, errors);
  }

  return schemas.length;
}

function validatePlans(errors) {
  const plansDir = path.join(ROOT, "plans");
  if (!fs.existsSync(plansDir)) {
    return 0;
  }

  const requiredPlanSections = [
    "## 1. Objective & Scope",
    "## 2. Contract & Architecture Impact",
    "## 3. Execution Steps",
  ];

  const plans = fs
    .readdirSync(plansDir)
    .filter((f) => f.endsWith(".md") && f !== "README.md" && f !== "_plan-template.md")
    .sort()
    .map((f) => path.join(plansDir, f));

  for (const planPath of plans) {
    const text = fs.readFileSync(planPath, "utf8");
    const rel = relPath(planPath);
    for (const reqSection of requiredPlanSections) {
      if (!text.includes(reqSection)) {
        errors.push(`${rel} missing required section: '${reqSection}'`);
      }
    }
  }

  return plans.length;
}

function parseArgs(argv) {
  let strict = false;
  let baseRef = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--strict") {
      strict = true;
    } else if (arg === "--base-ref") {
      baseRef = argv[i + 1] ?? null;
      i += 1;
    } else if (arg === "-h" || arg === "--help") {
      console.log("Usage: node scripts/validate-brain.mjs [--strict] [--base-ref <git-ref>]");
      process.exit(0);
    } else {
      console.error(`Unknown option: ${arg}`);
      process.exit(1);
    }
  }
  return { strict, baseRef };
}

function main() {
  const { strict, baseRef } = parseArgs(process.argv.slice(2));
  const errors = [];
  const warnings = [];

  validateReposExample(errors);

  const contractsDoc = path.join(ROOT, "docs", "01-contracts-and-topics.md");
  const { topics: knownTopics, eventTypes: knownEventTypes } = parseContractsTopics(contractsDoc);
  if (knownTopics.size === 0) {
    errors.push("No topics parsed from docs/01-contracts-and-topics.md");
  }

  const sheetCount = validateServiceSheets(knownTopics, errors, warnings);
  const schemaCount = validateContracts(knownEventTypes, baseRef, errors);
  const planCount = validatePlans(errors);

  if (warnings.length > 0) {
    console.error("WARN: FinOps / freshness advisories:");
    for (const w of warnings) {
      console.error(`  - ${w}`);
    }
    if (strict) {
      errors.push(...warnings);
    }
  }

  if (errors.length > 0) {
    console.error("FAIL: Architectural brain validation failed:");
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log(
    `OK: Brain validated (${sheetCount} service sheet(s), ${knownTopics.size} matrix topic(s), ${schemaCount} contract schema(s), ${planCount} execution plan(s)).`
  );
}

main();
