import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import {
  isSafeRepoName,
  isCommentLine,
  isSkippedSecretFile,
  isSafeChannelConfigKey,
  isSafeChannelValue,
  redactSnippet,
  extractChannelLiterals,
  extractTableLiterals,
  getChangedFilesSince,
  parseArgs,
  scanService,
  analyzeCrossService,
  computeMatrixDrift,
  formatMarkdown,
} from "./discover-service-facts.mjs";

test("parseArgs validates modes, --only, --changed-since, --check-drift, and caps", () => {
  assert.deepEqual(parseArgs(["--service", "svc-01-ingest"]), {
    service: "svc-01-ingest",
    all: false,
    only: null,
    changedSince: null,
    checkDrift: false,
    strict: false,
    format: "md",
    outPath: null,
    configPath: null,
    targetDir: null,
    maxPerCategory: 25,
    maxPerFile: 5,
  });

  const onlyArgs = parseArgs([
    "--only",
    "svc-01, svc-02",
    "--changed-since",
    "origin/main",
    "--check-drift",
    "--strict",
    "--max-per-file",
    "3",
  ]);
  assert.deepEqual(onlyArgs.only, ["svc-01", "svc-02"]);
  assert.equal(onlyArgs.changedSince, "origin/main");
  assert.equal(onlyArgs.checkDrift, true);
  assert.equal(onlyArgs.strict, true);
  assert.equal(onlyArgs.maxPerFile, 3);

  assert.throws(() => parseArgs([]), /Specify one of/);
  assert.throws(() => parseArgs(["--service", "svc-a", "--all"]), /only one/);
  assert.throws(() => parseArgs(["--only", "../escape"]), /Unsafe repository name/);
  assert.throws(() => parseArgs(["--all", "--changed-since", "--evil"]), /valid git ref/);
  assert.throws(() => parseArgs(["--all", "--max-per-file", "0"]), /positive integer/);
});

test("isSkippedSecretFile skips real env and keys while allowing .env.example", () => {
  assert.equal(isSkippedSecretFile(".env"), true);
  assert.equal(isSkippedSecretFile(".env.local"), true);
  assert.equal(isSkippedSecretFile(".env.production"), true);
  assert.equal(isSkippedSecretFile("server.pem"), true);
  assert.equal(isSkippedSecretFile("private.key"), true);
  assert.equal(isSkippedSecretFile(".env.example"), false);
  assert.equal(isSkippedSecretFile(".env.sample"), false);
});

test("redactSnippet hides URL creds, Bearer tokens, and ADO.NET/Azure keys", () => {
  assert.equal(
    redactSnippet('const url = "postgres://admin:supersecret@db:5432/app";').includes("supersecret"),
    false
  );
  assert.equal(redactSnippet("Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abc").includes("eyJhb"), false);
  assert.equal(redactSnippet("Server=x;User Id=sa;Pwd=TopSecret123;").includes("TopSecret123"), false);
  assert.equal(redactSnippet("AccountKey=abcDEF123==;SharedAccessKey=xyz987").includes("abcDEF123"), false);
  assert.equal(redactSnippet("x-api-key: my-key-123").includes("my-key-123"), false);
  assert.equal(isSafeRepoName("svc-01"), true);
});

test("isCommentLine detects single-line, block, and SQL comments", () => {
  assert.equal(isCommentLine("  // TODO retry backoff"), true);
  assert.equal(isCommentLine("  # python comment"), true);
  assert.equal(isCommentLine("  /* block comment"), true);
  assert.equal(isCommentLine("  * doc line"), true);
  assert.equal(isCommentLine("  -- sql comment"), true);
  assert.equal(isCommentLine('  producer.produce("order.ingested")'), false);
});

test("extractChannelLiterals filters HTTP headers/metadata and filenames", () => {
  const found = extractChannelLiterals(
    'produce("order.ingested", "svc-02-dlq", "correlation-id", "x-custom-header", "content-type", "application/json", "appsettings.json")'
  );
  assert.deepEqual(found.sort(), ["order.ingested", "svc-02-dlq"]);
});

test("extractTableLiterals extracts SQL, EF Core, and Mongo collection names", () => {
  assert.deepEqual(extractTableLiterals("CREATE TABLE IF NOT EXISTS public.orders (id uuid);"), [
    "public.orders",
  ]);
  assert.deepEqual(extractTableLiterals('builder.ToTable("outbox_messages");'), ["outbox_messages"]);
  assert.deepEqual(extractTableLiterals('db.GetCollection<Order>("orders")'), ["orders"]);
});

test("safe config channel value guards allow topic names and reject URLs/secrets", () => {
  assert.equal(isSafeChannelConfigKey("Kafka.Topics.OrderIngested"), true);
  assert.equal(isSafeChannelConfigKey("Kafka.ApiKey"), false);
  assert.equal(isSafeChannelValue("order.ingested"), true);
  assert.equal(isSafeChannelValue("postgres://u:p@host/db"), false);
  assert.equal(isSafeChannelValue("<replace-me>"), false);
});

test("scanService skips comments, enforces maxPerFile, and extracts safe topic config values", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "discover-facts-"));
  try {
    const svcDir = path.join(tmpDir, "svc-01-ingest");
    fs.mkdirSync(path.join(svcDir, "src"), { recursive: true });
    fs.writeFileSync(path.join(svcDir, "package.json"), JSON.stringify({ name: "svc-01-ingest" }));
    fs.writeFileSync(path.join(svcDir, ".env"), "DB_PASSWORD=LEAK_ME_NOT\n");
    fs.writeFileSync(path.join(svcDir, ".env.example"), "REDIS_URL=redis://localhost:6379\n");
    fs.writeFileSync(
      path.join(svcDir, "appsettings.json"),
      JSON.stringify({
        ConnectionStrings: { OrdersDb: "Server=prod;Pwd=SUPER_SECRET" },
        Kafka: { Topics: { OrderIngested: "order.ingested", SecretTopicKey: "DO_NOT_LEAK" } },
      })
    );
    fs.writeFileSync(
      path.join(svcDir, "src", "a_noisy.ts"),
      [
        "// retry backoff comment must be ignored",
        "retry(1); retry(2);",
        "retry(3);",
        "retry(4);",
        "retry(5);",
        "retry(6);",
      ].join("\n")
    );
    fs.writeFileSync(
      path.join(svcDir, "src", "orders.ts"),
      [
        'app.post("/api/v1/orders", async (req, res) => {',
        '  await producer.produce("order.created", payload);',
        '  await db.GetCollection("orders_shared").findOne();',
        "  retry(99);",
        "});",
      ].join("\n")
    );
    fs.writeFileSync(
      path.join(svcDir, "src", "orders.test.ts"),
      'producer.produce("ignored.test.topic");\n'
    );

    const res = scanService(svcDir, "svc-01-ingest", { maxPerCategory: 10, maxPerFile: 2 });
    assert.deepEqual(res.stack, ["Node.js"]);
    // maxPerFile=2 ensures a_noisy.ts does not starve orders.ts
    assert.ok(res.findings.resilience.some((h) => h.evidence.includes("a_noisy.ts")));
    assert.ok(res.findings.resilience.some((h) => h.evidence.includes("orders.ts")));
    assert.equal(
      res.findings.resilience.some((h) => h.snippet.includes("comment must be ignored")),
      false
    );

    const channelNames = res.channels.map((c) => c.name);
    assert.ok(channelNames.includes("order.ingested"));
    assert.ok(channelNames.includes("order.created"));
    assert.equal(channelNames.includes("do_not_leak"), false);

    assert.deepEqual(
      res.tables.map((t) => t.name),
      ["orders_shared"]
    );

    const md = formatMarkdown([res], null, null);
    assert.equal(md.includes("SUPER_SECRET"), false);
    assert.equal(md.includes("LEAK_ME_NOT"), false);
    assert.equal(md.includes("ignored.test.topic"), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("analyzeCrossService deduplicates per service, finds sharedTables, and ignores generic infra keys", () => {
  const results = [
    {
      service: "svc-01",
      channels: [
        { name: "order.ingested", evidence: "repo/svc-01/src/a.ts:4" },
        { name: "order.ingested", evidence: "repo/svc-01/src/b.ts:8" },
        { name: "orphan.only", evidence: "repo/svc-01/src/a.ts:9" },
      ],
      tables: [{ name: "orders_shared", evidence: "repo/svc-01/src/a.ts:12" }],
      configKeys: [
        { key: "DATABASE_URL", evidence: "repo/svc-01/.env.example:1" },
        { key: "ConnectionStrings.SharedOrdersDb", evidence: "repo/svc-01/appsettings.json:1" },
      ],
    },
    {
      service: "svc-02",
      channels: [{ name: "order.ingested", evidence: "repo/svc-02/src/c.ts:7" }],
      tables: [{ name: "orders_shared", evidence: "repo/svc-02/src/c.ts:10" }],
      configKeys: [
        { key: "DATABASE_URL", evidence: "repo/svc-02/.env.example:1" },
        { key: "ConnectionStrings.SharedOrdersDb", evidence: "repo/svc-02/appsettings.json:1" },
      ],
    },
  ];
  const cross = analyzeCrossService(results);
  assert.equal(cross.sharedChannels.length, 1);
  assert.equal(cross.sharedChannels[0].refs.length, 2);
  assert.equal(cross.sharedTables.length, 1);
  assert.equal(cross.sharedTables[0].table, "orders_shared");
  assert.equal(cross.singleServiceChannels.length, 1);
  assert.equal(cross.singleServiceChannels[0].channel, "orphan.only");
  assert.equal(cross.sharedInfraKeys.length, 1);
  assert.equal(cross.sharedInfraKeys[0].key, "ConnectionStrings.SharedOrdersDb");
});

test("getChangedFilesSince returns only files changed since ref", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "discover-git-"));
  try {
    spawnSync("git", ["init", "-q", "-b", "main", tmpDir]);
    fs.writeFileSync(path.join(tmpDir, "old.ts"), "const a = 1;\n");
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
      "init",
    ]);
    spawnSync("git", ["-C", tmpDir, "checkout", "-q", "-b", "feat"]);
    fs.writeFileSync(path.join(tmpDir, "new.ts"), "const b = 2;\n");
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
      "add new",
    ]);

    const res = getChangedFilesSince(tmpDir, "main");
    assert.equal(res.ok, true);
    assert.deepEqual([...res.files], ["new.ts"]);

    const bad = getChangedFilesSince(tmpDir, "--evil");
    assert.equal(bad.ok, false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("computeMatrixDrift flags undocumented channels against contracts matrix", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "discover-drift-"));
  try {
    const matrixPath = path.join(tmpDir, "01-contracts-and-topics.md");
    fs.writeFileSync(
      matrixPath,
      [
        "## Producer / Consumer Matrix",
        "| Topic / Queue | Event Type | Producer | Consumer(s) |",
        "| --- | --- | --- | --- |",
        "| `order.ingested` | `order.ingested.v1` | `svc-01` | `svc-02` |",
      ].join("\n")
    );
    const drift = computeMatrixDrift(
      [
        {
          service: "svc-01",
          channels: [
            { name: "order.ingested", evidence: "repo/svc-01/a.ts:1" },
            { name: "order.undocumented", evidence: "repo/svc-01/a.ts:2" },
          ],
        },
      ],
      matrixPath
    );
    assert.equal(drift.knownTopicCount, 1);
    assert.equal(drift.undocumented.length, 1);
    assert.equal(drift.undocumented[0].channel, "order.undocumented");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
