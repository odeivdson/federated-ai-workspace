import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import {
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
} from "./validate-brain.mjs";

test("isSafeRepoName rejects traversal, separators, and empty values", () => {
  assert.equal(isSafeRepoName("svc-01-ingest"), true);
  assert.equal(isSafeRepoName("my.service_v2"), true);
  assert.equal(isSafeRepoName(""), false);
  assert.equal(isSafeRepoName("."), false);
  assert.equal(isSafeRepoName(".."), false);
  assert.equal(isSafeRepoName("../escape"), false);
  assert.equal(isSafeRepoName("a/b"), false);
  assert.equal(isSafeRepoName("a\\b"), false);
  assert.equal(isSafeRepoName("svc with space"), false);
});

test("parseArgs validates --base-ref, --config, and unknown flags", () => {
  assert.deepEqual(parseArgs(["--strict", "--base-ref", "origin/main"]), {
    strict: true,
    baseRef: "origin/main",
    configPath: "repos.example.json",
  });
  assert.deepEqual(parseArgs(["--config", "repos.local.json"]), {
    strict: false,
    baseRef: null,
    configPath: "repos.local.json",
  });
  assert.throws(() => parseArgs(["--base-ref"]), /requires a valid git ref/);
  assert.throws(() => parseArgs(["--base-ref", "--output=x"]), /requires a valid git ref/);
  assert.throws(() => parseArgs(["--config"]), /requires a valid path/);
  assert.throws(() => parseArgs(["--config", "--strict"]), /requires a valid path/);
  assert.throws(() => parseArgs(["--unknown"]), /Unknown option/);
});

test("compareSchemaObjects allows additive optional properties", () => {
  const errors = [];
  const oldSchema = {
    type: "object",
    required: ["id"],
    properties: { id: { type: "string" } },
    additionalProperties: true,
  };
  const newSchema = {
    type: "object",
    required: ["id"],
    properties: {
      id: { type: "string" },
      note: { type: "string" },
    },
    additionalProperties: true,
  };
  compareSchemaObjects(oldSchema, newSchema, "$", "test.schema.json", errors);
  assert.deepEqual(errors, []);
});

test("compareSchemaObjects catches breaking changes in items, enum, const, bounds, and additionalProperties", () => {
  const errors = [];
  const oldSchema = {
    type: "object",
    required: ["id"],
    properties: {
      id: { type: "string", minLength: 1 },
      eventType: { const: "order.ingested.v1" },
      status: { enum: ["NEW", "PENDING"] },
      amount: { type: "number", minimum: 0, maximum: 100 },
      patternField: { type: "string", pattern: "^[a-z]+$" },
      items: {
        type: "array",
        items: {
          type: "object",
          required: ["sku"],
          properties: {
            sku: { type: "string" },
            qty: { type: "integer" },
          },
        },
      },
    },
    additionalProperties: true,
  };
  const newSchema = {
    type: "object",
    required: ["id", "extraReq"],
    properties: {
      id: { type: "string", minLength: 3 },
      eventType: { const: "order.ingested.v2" },
      status: { enum: ["NEW"] },
      amount: { type: "number", minimum: 1, maximum: 50 },
      patternField: { type: "string", pattern: "^[0-9]+$" },
      items: {
        type: "array",
        items: {
          type: "object",
          required: ["sku", "unitPrice"],
          properties: {
            sku: { type: "string" },
          },
        },
      },
    },
    additionalProperties: false,
  };

  compareSchemaObjects(oldSchema, newSchema, "$", "test.schema.json", errors);
  assert.ok(errors.some((e) => e.includes("additionalProperties tightened to false")));
  assert.ok(errors.some((e) => e.includes("newly required field(s) [\"extraReq\"]")));
  assert.ok(errors.some((e) => e.includes("minLength tightened")));
  assert.ok(errors.some((e) => e.includes("const changed")));
  assert.ok(errors.some((e) => e.includes("enum value(s) removed")));
  assert.ok(errors.some((e) => e.includes("minimum tightened")));
  assert.ok(errors.some((e) => e.includes("maximum tightened")));
  assert.ok(errors.some((e) => e.includes("pattern changed")));
  assert.ok(errors.some((e) => e.includes("$.items[].qty") && e.includes("removed")));
  assert.ok(errors.some((e) => e.includes("$.items[]") && e.includes("unitPrice")));
});

test("compareSchemaObjects catches breaking changes inside allOf and $ref", () => {
  const errors = [];
  const oldSchema = {
    allOf: [
      { $ref: "order.envelope.v1.schema.json" },
      { type: "object", required: ["a"], properties: { a: { type: "string" } } },
    ],
  };
  const newSchema = {
    allOf: [
      { $ref: "other.envelope.v2.schema.json" },
    ],
  };
  compareSchemaObjects(oldSchema, newSchema, "$", "test.schema.json", errors);
  assert.ok(errors.some((e) => e.includes("subschema constraint(s) removed")));
  assert.ok(errors.some((e) => e.includes("$ref changed")));
});

test("parseContractsTopics parses matrix topics and event types", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "brain-topics-"));
  try {
    const docPath = path.join(tmpDir, "01-contracts-and-topics.md");
    fs.writeFileSync(
      docPath,
      [
        "# Matrix",
        "## Producer / Consumer Matrix",
        "| Topic / Queue | Event Type | Producer |",
        "| --- | --- | --- |",
        "| `order.ingested` | `order.ingested.v1` | `svc-01` |",
        "| `order.priced` | `order.priced.v1` | `svc-04` |",
        "## Next Section",
        "| `ignored.topic` | `ignored.v1` | `svc-x` |",
      ].join("\n")
    );
    const { topics, eventTypes } = parseContractsTopics(docPath);
    assert.deepEqual([...topics].sort(), ["order.ingested", "order.priced"]);
    assert.deepEqual([...eventTypes].sort(), ["order.ingested.v1", "order.priced.v1"]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("extractServiceTopics extracts async topics and skips HTTP routes", () => {
  const sheet = [
    "## 2. Inputs",
    "| Source | Type | Consumer Group | Ack |",
    "| --- | --- | --- | --- |",
    "| External | `HTTP POST /api/v1/orders` | `Idempotency-Key` | `202` |",
    "| `order.ingested` | Event Topic | `cg-svc-02` | manual |",
    "## 3. Outputs",
    "| Target | Type | Key | Trigger |",
    "| --- | --- | --- | --- |",
    "| `order.enriched` | Event Topic (`order.enriched.v1`) | `orderId` | ok |",
    "| `/internal/health` | HTTP GET | n/a | ok |",
  ].join("\n");
  assert.deepEqual(extractServiceTopics(sheet), ["order.ingested", "order.enriched"]);
});

test("checkSheetFinopsAndFreshness flags oversized sheets, long code blocks, and stale dates", () => {
  const warnings = [];
  const bigCode = Array.from({ length: 12 }, (_, i) => `const x${i} = ${i};`).join("\n");
  const text = [
    "# Service Sheet",
    "- **Last Verified:** `2020-01-01`",
    "```js",
    bigCode,
    "```",
    "x".repeat(4200),
  ].join("\n");
  checkSheetFinopsAndFreshness("docs/services/fake.md", text, warnings);
  assert.ok(warnings.some((w) => w.includes("FinOps budget")));
  assert.ok(warnings.some((w) => w.includes("12-line code block")));
  assert.ok(warnings.some((w) => w.includes("Last Verified is")));
});

test("checkBreakingContracts fails on invalid or unreachable --base-ref instead of false green", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "brain-test-"));
  try {
    spawnSync("git", ["init", "-q", tmpDir]);
    const schemaPath = path.join(tmpDir, "contracts", "a.schema.json");
    fs.mkdirSync(path.dirname(schemaPath), { recursive: true });
    fs.writeFileSync(schemaPath, JSON.stringify({ $schema: "x", title: "a" }));

    const errors = [];
    checkBreakingContracts("origin/does-not-exist", [schemaPath], errors, tmpDir);
    assert.equal(errors.length, 1);
    assert.ok(errors[0].includes("Invalid or unreachable --base-ref"));

    const flagErrors = [];
    checkBreakingContracts("--output=/tmp/pwn", [schemaPath], flagErrors, tmpDir);
    assert.equal(flagErrors.length, 1);
    assert.ok(flagErrors[0].includes("Invalid --base-ref value"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("compareSchemaObjects catches minItems, maxItems, exclusive bounds, format, anyOf/oneOf, and $defs", () => {
  const errors = [];
  const oldSchema = {
    type: "object",
    properties: {
      items: { type: "array", minItems: 1, maxItems: 10 },
      price: { type: "number", exclusiveMinimum: 0, exclusiveMaximum: 100 },
      code: { type: "string" },
    },
    oneOf: [{ type: "object" }, { type: "null" }],
    anyOf: [{ type: "string" }, { type: "number" }],
    $defs: {
      money: { type: "number", minimum: 0 },
      removedDef: { type: "string" },
    },
  };
  const newSchema = {
    type: "object",
    properties: {
      items: { type: "array", minItems: 2, maxItems: 5 },
      price: { type: "number", exclusiveMinimum: 1, exclusiveMaximum: 50 },
      code: { type: "string", format: "uuid" },
    },
    oneOf: [{ type: "object" }],
    anyOf: [{ type: "string" }],
    $defs: {
      money: { type: "number", minimum: 5 },
    },
  };

  compareSchemaObjects(oldSchema, newSchema, "$", "test.schema.json", errors);
  assert.ok(errors.some((e) => e.includes("minItems tightened")));
  assert.ok(errors.some((e) => e.includes("maxItems tightened")));
  assert.ok(errors.some((e) => e.includes("exclusiveMinimum tightened")));
  assert.ok(errors.some((e) => e.includes("exclusiveMaximum tightened")));
  assert.ok(errors.some((e) => e.includes("format changed")));
  assert.ok(errors.some((e) => e.includes("$.oneOf")));
  assert.ok(errors.some((e) => e.includes("$.anyOf")));
  assert.ok(errors.some((e) => e.includes("$.$defs.removedDef") && e.includes("removed")));
  assert.ok(errors.some((e) => e.includes("$.$defs.money") && e.includes("minimum tightened")));
});

test("checkBreakingContracts detects deleted contract schema", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "brain-del-"));
  try {
    spawnSync("git", ["init", "-q", "-b", "main", tmpDir]);
    const contractsDir = path.join(tmpDir, "contracts");
    fs.mkdirSync(contractsDir, { recursive: true });
    const oldFile = path.join(contractsDir, "order.old.v1.schema.json");
    fs.writeFileSync(oldFile, JSON.stringify({ $schema: "x", title: "old" }));
    spawnSync("git", ["-C", tmpDir, "add", "."]);
    spawnSync("git", [
      "-C",
      tmpDir,
      "-c",
      "user.email=test@example.com",
      "-c",
      "user.name=Test",
      "commit",
      "-q",
      "-m",
      "add old schema",
    ]);
    fs.unlinkSync(oldFile);

    const errors = [];
    checkBreakingContracts("main", [], errors, tmpDir);
    assert.ok(errors.some((e) => e.includes("order.old.v1.schema.json") && e.includes("deleted")));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("validateReposFile validates custom config path", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "brain-cfg-"));
  try {
    const validCfg = path.join(tmpDir, "repos.valid.json");
    fs.writeFileSync(validCfg, JSON.stringify({ repositories: [{ name: "svc-a" }] }));
    const okErrors = [];
    validateReposFile(validCfg, okErrors);
    assert.deepEqual(okErrors, []);

    const badCfg = path.join(tmpDir, "repos.bad.json");
    fs.writeFileSync(
      badCfg,
      JSON.stringify({ repositories: [{ name: "../escape" }, { name: "svc-a" }, { name: "svc-a" }] })
    );
    const badErrors = [];
    validateReposFile(badCfg, badErrors);
    assert.ok(badErrors.some((e) => e.includes("unsafe repository name")));
    assert.ok(badErrors.some((e) => e.includes("duplicate repository name")));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("checkOrphanMatrixRows flags topics with missing producer or consumer", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "brain-orphan-"));
  try {
    const docPath = path.join(tmpDir, "01-contracts-and-topics.md");
    fs.writeFileSync(
      docPath,
      [
        "## Producer / Consumer Matrix",
        "| Topic / Queue | Event Type | Producer | Consumer(s) |",
        "| --- | --- | --- | --- |",
        "| `order.ok` | `order.ok.v1` | `svc-01` | `svc-02` |",
        "| `order.no_consumer` | `order.nc.v1` | `svc-01` | `TBD` |",
        "| `order.no_producer` | `order.np.v1` | `-` | `svc-03` |",
      ].join("\n")
    );
    const warnings = [];
    checkOrphanMatrixRows(docPath, warnings);
    assert.equal(warnings.length, 2);
    assert.ok(warnings.some((w) => w.includes("order.no_consumer") && w.includes("no consumer")));
    assert.ok(warnings.some((w) => w.includes("order.no_producer") && w.includes("no producer")));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("checkDependenciesFreshness flags stale dates and ignores placeholders", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "brain-deps-"));
  try {
    const placeholderPath = path.join(tmpDir, "DEPS-placeholder.md");
    fs.writeFileSync(placeholderPath, "- **Last Verified:** `<YYYY-MM-DD>`\n");
    const placeholderWarnings = [];
    checkDependenciesFreshness(placeholderPath, placeholderWarnings);
    assert.deepEqual(placeholderWarnings, []);

    const stalePath = path.join(tmpDir, "DEPS-stale.md");
    fs.writeFileSync(stalePath, "- **Last Verified:** `2020-01-01`\n");
    const staleWarnings = [];
    checkDependenciesFreshness(stalePath, staleWarnings);
    assert.equal(staleWarnings.length, 1);
    assert.ok(staleWarnings[0].includes("Last Verified is"));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
