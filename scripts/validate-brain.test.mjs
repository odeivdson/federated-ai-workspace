import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import {
  isSafeRepoName,
  compareSchemaObjects,
  checkBreakingContracts,
  parseArgs,
  parseContractsTopics,
  extractServiceTopics,
  checkSheetFinopsAndFreshness,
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

test("parseArgs validates --base-ref and unknown flags", () => {
  assert.deepEqual(parseArgs(["--strict", "--base-ref", "origin/main"]), {
    strict: true,
    baseRef: "origin/main",
  });
  assert.throws(() => parseArgs(["--base-ref"]), /requires a valid git ref/);
  assert.throws(() => parseArgs(["--base-ref", "--output=x"]), /requires a valid git ref/);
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
