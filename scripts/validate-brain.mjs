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

function isSafeRepoName(name) {
  return (
    typeof name === "string" &&
    name.length > 0 &&
    name !== "." &&
    name !== ".." &&
    /^[A-Za-z0-9._-]+$/.test(name)
  );
}

function validateReposFile(configPath, errors) {
  const cfgPath = path.isAbsolute(configPath) ? configPath : path.join(ROOT, configPath);
  const label = path.relative(ROOT, cfgPath).split(path.sep).join("/") || configPath;
  if (!fs.existsSync(cfgPath)) {
    errors.push(`Missing ${label}`);
    return;
  }

  let cfg;
  try {
    cfg = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
  } catch (err) {
    errors.push(`Invalid JSON in ${label}: ${err.message}`);
    return;
  }

  if (!Array.isArray(cfg.repositories) || cfg.repositories.length === 0) {
    errors.push(`${label} must contain a non-empty 'repositories' array`);
    return;
  }

  const seen = new Set();
  cfg.repositories.forEach((repo, idx) => {
    if (!repo || typeof repo.name !== "string" || !repo.name) {
      errors.push(`${label} repositories[${idx}] is missing 'name'`);
      return;
    }
    if (!isSafeRepoName(repo.name)) {
      errors.push(
        `${label} repositories[${idx}] has unsafe repository name '${repo.name}'`
      );
    }
    if (seen.has(repo.name)) {
      errors.push(`${label} contains duplicate repository name: ${repo.name}`);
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
  if (!oldObj || typeof oldObj !== "object" || !newObj || typeof newObj !== "object") {
    return;
  }

  if (oldObj.type && newObj.type && oldObj.type !== newObj.type) {
    errors.push(
      `Breaking change in ${relFile} at '${jsonPath}': type changed from '${oldObj.type}' to '${newObj.type}'.`
    );
  }

  if (oldObj.$ref !== undefined && newObj.$ref !== oldObj.$ref) {
    errors.push(
      `Breaking change in ${relFile} at '${jsonPath}': $ref changed from '${oldObj.$ref}' to '${newObj.$ref ?? "none"}'.`
    );
  }

  if (oldObj.const !== undefined && newObj.const !== oldObj.const) {
    errors.push(
      `Breaking change in ${relFile} at '${jsonPath}': const changed from ${JSON.stringify(oldObj.const)} to ${JSON.stringify(newObj.const)}.`
    );
  }

  if (Array.isArray(oldObj.enum) && Array.isArray(newObj.enum)) {
    const newEnum = new Set(newObj.enum.map((v) => JSON.stringify(v)));
    const removed = oldObj.enum.filter((v) => !newEnum.has(JSON.stringify(v)));
    if (removed.length > 0) {
      errors.push(
        `Breaking change in ${relFile} at '${jsonPath}': enum value(s) removed ${JSON.stringify(removed)}.`
      );
    }
  }

  if (oldObj.pattern !== undefined && newObj.pattern !== oldObj.pattern) {
    errors.push(
      `Breaking change in ${relFile} at '${jsonPath}': pattern changed from ${JSON.stringify(oldObj.pattern)} to ${JSON.stringify(newObj.pattern)}.`
    );
  }

  if (newObj.format !== undefined && newObj.format !== oldObj.format) {
    errors.push(
      `Breaking change in ${relFile} at '${jsonPath}': format changed from ${JSON.stringify(oldObj.format ?? "none")} to ${JSON.stringify(newObj.format)}.`
    );
  }

  if (oldObj.additionalProperties !== false && newObj.additionalProperties === false) {
    errors.push(
      `Breaking change in ${relFile} at '${jsonPath}': additionalProperties tightened to false.`
    );
  }

  if (typeof newObj.minimum === "number" && (typeof oldObj.minimum !== "number" || newObj.minimum > oldObj.minimum)) {
    errors.push(
      `Breaking change in ${relFile} at '${jsonPath}': minimum tightened from ${oldObj.minimum ?? "none"} to ${newObj.minimum}.`
    );
  }
  if (typeof newObj.maximum === "number" && (typeof oldObj.maximum !== "number" || newObj.maximum < oldObj.maximum)) {
    errors.push(
      `Breaking change in ${relFile} at '${jsonPath}': maximum tightened from ${oldObj.maximum ?? "none"} to ${newObj.maximum}.`
    );
  }
  if (typeof newObj.exclusiveMinimum === "number" && (typeof oldObj.exclusiveMinimum !== "number" || newObj.exclusiveMinimum > oldObj.exclusiveMinimum)) {
    errors.push(
      `Breaking change in ${relFile} at '${jsonPath}': exclusiveMinimum tightened from ${oldObj.exclusiveMinimum ?? "none"} to ${newObj.exclusiveMinimum}.`
    );
  }
  if (typeof newObj.exclusiveMaximum === "number" && (typeof oldObj.exclusiveMaximum !== "number" || newObj.exclusiveMaximum < oldObj.exclusiveMaximum)) {
    errors.push(
      `Breaking change in ${relFile} at '${jsonPath}': exclusiveMaximum tightened from ${oldObj.exclusiveMaximum ?? "none"} to ${newObj.exclusiveMaximum}.`
    );
  }
  if (typeof newObj.minLength === "number" && (typeof oldObj.minLength !== "number" || newObj.minLength > oldObj.minLength)) {
    errors.push(
      `Breaking change in ${relFile} at '${jsonPath}': minLength tightened from ${oldObj.minLength ?? "none"} to ${newObj.minLength}.`
    );
  }
  if (typeof newObj.maxLength === "number" && (typeof oldObj.maxLength !== "number" || newObj.maxLength < oldObj.maxLength)) {
    errors.push(
      `Breaking change in ${relFile} at '${jsonPath}': maxLength tightened from ${oldObj.maxLength ?? "none"} to ${newObj.maxLength}.`
    );
  }
  if (typeof newObj.minItems === "number" && (typeof oldObj.minItems !== "number" || newObj.minItems > oldObj.minItems)) {
    errors.push(
      `Breaking change in ${relFile} at '${jsonPath}': minItems tightened from ${oldObj.minItems ?? "none"} to ${newObj.minItems}.`
    );
  }
  if (typeof newObj.maxItems === "number" && (typeof oldObj.maxItems !== "number" || newObj.maxItems < oldObj.maxItems)) {
    errors.push(
      `Breaking change in ${relFile} at '${jsonPath}': maxItems tightened from ${oldObj.maxItems ?? "none"} to ${newObj.maxItems}.`
    );
  }

  const oldReq = new Set(Array.isArray(oldObj.required) ? oldObj.required : []);
  const newReq = Array.isArray(newObj.required) ? newObj.required : [];
  const addedReq = newReq.filter((r) => !oldReq.has(r)).sort();
  if (addedReq.length > 0) {
    errors.push(
      `Breaking change in ${relFile} at '${jsonPath}': newly required field(s) ${JSON.stringify(
        addedReq
      )}. Create a new major version (e.g., v2) instead.`
    );
  }

  const oldProps = oldObj.properties ?? {};
  const newProps = newObj.properties ?? {};
  for (const [propName, oldProp] of Object.entries(oldProps)) {
    const propPath = `${jsonPath}.${propName}`;
    if (!(propName in newProps)) {
      errors.push(
        `Breaking change in ${relFile} at '${propPath}': property removed. Create a new major version (e.g., v2) instead.`
      );
      continue;
    }
    compareSchemaObjects(oldProp, newProps[propName], propPath, relFile, errors);
  }

  if (oldObj.items && typeof oldObj.items === "object" && !Array.isArray(oldObj.items)) {
    if (newObj.items && typeof newObj.items === "object" && !Array.isArray(newObj.items)) {
      compareSchemaObjects(oldObj.items, newObj.items, `${jsonPath}[]`, relFile, errors);
    }
  }

  for (const combiner of ["allOf", "anyOf", "oneOf"]) {
    if (Array.isArray(oldObj[combiner])) {
      if (!Array.isArray(newObj[combiner]) || newObj[combiner].length < oldObj[combiner].length) {
        errors.push(
          `Breaking change in ${relFile} at '${jsonPath}.${combiner}': subschema constraint(s) removed (was ${oldObj[combiner].length}, now ${Array.isArray(newObj[combiner]) ? newObj[combiner].length : 0}).`
        );
      }
      const count = Array.isArray(newObj[combiner])
        ? Math.min(oldObj[combiner].length, newObj[combiner].length)
        : 0;
      for (let i = 0; i < count; i += 1) {
        compareSchemaObjects(oldObj[combiner][i], newObj[combiner][i], `${jsonPath}.${combiner}[${i}]`, relFile, errors);
      }
    }
  }

  for (const defsKey of ["$defs", "definitions"]) {
    const oldDefs = oldObj[defsKey];
    const newDefs = newObj[defsKey] ?? {};
    if (oldDefs && typeof oldDefs === "object" && !Array.isArray(oldDefs)) {
      for (const [defName, oldDef] of Object.entries(oldDefs)) {
        const defPath = `${jsonPath}.${defsKey}.${defName}`;
        if (!(defName in newDefs)) {
          errors.push(
            `Breaking change in ${relFile} at '${defPath}': definition removed.`
          );
          continue;
        }
        compareSchemaObjects(oldDef, newDefs[defName], defPath, relFile, errors);
      }
    }
  }
}

function checkBreakingContracts(baseRef, schemas, errors, repoRoot = ROOT) {
  if (!baseRef || baseRef.startsWith("-")) {
    errors.push(`Invalid --base-ref value: '${baseRef}'`);
    return;
  }

  const verify = spawnSync(
    "git",
    ["-C", repoRoot, "rev-parse", "--verify", "--quiet", `${baseRef}^{commit}`],
    { encoding: "utf8" }
  );
  if (verify.status !== 0) {
    errors.push(
      `Invalid or unreachable --base-ref '${baseRef}'. Ensure the git ref exists (fetch history if running in a shallow clone).`
    );
    return;
  }

  const currentRelSet = new Set(
    schemas.map((schemaPath) => path.relative(repoRoot, schemaPath).split(path.sep).join("/"))
  );
  const baseTree = spawnSync(
    "git",
    ["-C", repoRoot, "ls-tree", "--name-only", baseRef, "contracts/"],
    { encoding: "utf8" }
  );
  if (baseTree.status === 0 && baseTree.stdout.trim()) {
    for (const entry of baseTree.stdout.split(/\r?\n/)) {
      const baseRel = entry.trim();
      if (!baseRel || !baseRel.endsWith(".schema.json")) {
        continue;
      }
      if (!currentRelSet.has(baseRel)) {
        errors.push(
          `Breaking change in ${baseRel}: contract schema deleted. Keep previous version or create a new major version (e.g., v2) instead.`
        );
      }
    }
  }

  for (const schemaPath of schemas) {
    const rel = path.relative(repoRoot, schemaPath).split(path.sep).join("/");
    const exists = spawnSync("git", ["-C", repoRoot, "cat-file", "-e", `${baseRef}:${rel}`], {
      encoding: "utf8",
    });
    if (exists.status !== 0) {
      // Schema did not exist in baseRef (newly added schema)
      continue;
    }

    const proc = spawnSync("git", ["-C", repoRoot, "show", `${baseRef}:${rel}`], {
      encoding: "utf8",
    });
    if (proc.status !== 0) {
      errors.push(`Failed to read '${rel}' from '${baseRef}': ${proc.stderr.trim()}`);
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
    const isEnvelopeSchema = /\.envelope\.v\d+$/.test(stemEvent);
    if (!isEnvelopeSchema && !knownEventTypes.has(stemEvent)) {
      errors.push(`${rel} event '${stemEvent}' is not listed in docs/01-contracts-and-topics.md`);
    }
  }

  if (baseRef) {
    checkBreakingContracts(baseRef, schemas, errors);
  }

  return schemas.length;
}

function checkOrphanMatrixRows(contractsDoc, warnings) {
  if (!fs.existsSync(contractsDoc)) {
    return;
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
    if (cols.length < 4 || cols[0] === "Topic / Queue" || cols[0].startsWith("---")) {
      continue;
    }
    const topic = cols[0];
    const producer = cols[2];
    const consumers = cols[3];
    const isMissing = (v) => !v || v === "-" || v.toUpperCase() === "TBD" || v.toUpperCase() === "NONE";
    if (isMissing(producer)) {
      warnings.push(
        `docs/01-contracts-and-topics.md topic '${topic}' has no producer declared (possible orphan topic).`
      );
    }
    if (isMissing(consumers)) {
      warnings.push(
        `docs/01-contracts-and-topics.md topic '${topic}' has no consumer declared (possible orphan topic).`
      );
    }
  }
}

function checkDependenciesFreshness(depsPath, warnings) {
  if (!fs.existsSync(depsPath)) {
    return;
  }
  const text = fs.readFileSync(depsPath, "utf8");
  const m = text.match(/\*\*Last Verified:\*\*\s*`?(\d{4}-\d{2}-\d{2})`?/);
  if (!m) {
    return;
  }
  const parsed = new Date(`${m[1]}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) {
    warnings.push(`${relPath(depsPath)} has invalid Last Verified date: '${m[1]}'`);
    return;
  }
  const now = new Date();
  const todayUtc = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const ageDays = Math.floor((todayUtc - parsed.getTime()) / (1000 * 60 * 60 * 24));
  if (ageDays > MAX_STALE_DAYS) {
    warnings.push(
      `${relPath(depsPath)} Last Verified is ${ageDays} days old (${m[1]} > ${MAX_STALE_DAYS}d).`
    );
  }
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
  let configPath = "repos.example.json";
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--strict") {
      strict = true;
    } else if (arg === "--base-ref") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("--base-ref requires a valid git ref argument.");
      }
      baseRef = next;
      i += 1;
    } else if (arg === "--config") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("--config requires a valid path argument.");
      }
      configPath = next;
      i += 1;
    } else if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: node scripts/validate-brain.mjs [--strict] [--base-ref <git-ref>] [--config <path>]"
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return { strict, baseRef, configPath };
}

function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(1);
  }
  const { strict, baseRef, configPath } = parsed;
  const errors = [];
  const warnings = [];

  validateReposFile(configPath, errors);

  const contractsDoc = path.join(ROOT, "docs", "01-contracts-and-topics.md");
  const { topics: knownTopics, eventTypes: knownEventTypes } = parseContractsTopics(contractsDoc);
  if (knownTopics.size === 0) {
    errors.push("No topics parsed from docs/01-contracts-and-topics.md");
  }

  checkOrphanMatrixRows(contractsDoc, warnings);
  checkDependenciesFreshness(path.join(ROOT, "docs", "DEPENDENCIES.md"), warnings);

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

export {
  isSafeRepoName,
  validateReposFile,
  compareSchemaObjects,
  checkBreakingContracts,
  parseArgs,
  parseContractsTopics,
  extractServiceTopics,
  checkSheetFinopsAndFreshness,
  checkOrphanMatrixRows,
  checkDependenciesFreshness,
};

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirectExecution) {
  main();
}
