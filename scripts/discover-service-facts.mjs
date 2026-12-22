#!/usr/bin/env node
/**
 * Deterministic, zero-dependency service fact extractor for Federated AI Workspace.
 * Saves LLM tokens by extracting code-level evidence (repo/file:line) locally before
 * running Prompts 01/02/03 or populating docs/DEPENDENCIES.md.
 *
 * Read-only by default: never modifies docs/services/*.md or docs/DEPENDENCIES.md.
 * Never prints secret values (config/env files emit key names only; safe topic/queue
 * values without URLs/credentials may be extracted for messaging channel discovery).
 *
 * Usage:
 *   node scripts/discover-service-facts.mjs --service <name> [--changed-since <ref>] [--format md|json] [--out <path>]
 *   node scripts/discover-service-facts.mjs (--all | --only <a,b>) [--changed-since <ref>] [--check-drift] [--strict]
 */

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseContractsTopics } from "./validate-brain.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, "..");

const MAX_FILE_BYTES = 512 * 1024;
const DEFAULT_MAX_PER_CATEGORY = 25;
const DEFAULT_MAX_PER_FILE = 5;

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "bin",
  "obj",
  "dist",
  "build",
  "out",
  "target",
  "vendor",
  "coverage",
  "__pycache__",
  ".next",
  ".nuxt",
  ".venv",
  "venv",
]);

const CODE_EXTENSIONS = new Set([
  ".cs",
  ".fs",
  ".go",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".ts",
  ".tsx",
  ".java",
  ".kt",
  ".py",
  ".sql",
  ".proto",
  ".avsc",
]);

const STACK_MANIFESTS = [
  { match: (f) => f.endsWith(".csproj") || f.endsWith(".sln"), label: ".NET" },
  { match: (f) => f === "go.mod", label: "Go" },
  { match: (f) => f === "package.json", label: "Node.js" },
  { match: (f) => f === "pom.xml" || f.startsWith("build.gradle"), label: "Java/Kotlin (JVM)" },
  { match: (f) => f === "pyproject.toml" || f === "requirements.txt", label: "Python" },
  { match: (f) => f === "Cargo.toml", label: "Rust" },
  { match: (f) => f === "Dockerfile" || /^docker-compose.*\.ya?ml$/i.test(f), label: "Docker" },
];

const IGNORED_CHANNEL_LITERALS = new Set([
  "content-type",
  "content-length",
  "content-encoding",
  "correlation-id",
  "trace-id",
  "request-id",
  "user-agent",
  "idempotency-key",
  "cache-control",
  "retry-after",
  "authorization",
  "group-id",
  "consumer-group",
  "dead-letter",
  "accept-encoding",
  "accept-language",
  "x-correlation-id",
  "x-request-id",
  "x-trace-id",
  "x-api-key",
]);

const GENERIC_INFRA_KEYS = new Set([
  "DATABASE_URL",
  "REDIS_URL",
  "CONNECTION_STRING",
  "CONNECTIONSTRING",
  "KAFKA_BROKERS",
  "KAFKA_BOOTSTRAP_SERVERS",
  "RABBITMQ_URL",
  "MONGO_URL",
  "MONGODB_URI",
  "POSTGRES_URL",
  "DB_HOST",
  "DB_PORT",
  "DB_NAME",
  "DB_USER",
  "DB_PASSWORD",
  "REDIS_HOST",
  "REDIS_PORT",
]);

const PATTERNS = {
  inboundHttp: [
    /\[Http(Get|Post|Put|Delete|Patch)\b[^\]]*\]/i,
    /\bMap(Get|Post|Put|Delete|Patch)\s*\(\s*["'`][^"'`]+["'`]/,
    /@(Get|Post|Put|Delete|Patch|Request)Mapping\s*\([^)]*\)/,
    /\b(app|router)\.(get|post|put|delete|patch)\s*\(\s*["'`][^"'`]+["'`]/i,
    /@(app|router)\.(get|post|put|delete|patch|route)\s*\(\s*["'][^"']+["']/i,
    /\b(http\.HandleFunc|r\.(GET|POST|PUT|DELETE|PATCH))\s*\(\s*["'`][^"'`]+["'`]/,
  ],
  outboundCalls: [
    /\bHttpClient\b|\bIHttpClientFactory\b|\bAddHttpClient\b/,
    /\b(axios|got|undici)\s*\.\s*(get|post|put|delete|patch|request)\b/i,
    /\bfetch\s*\(/,
    /\bhttp\.(Get|Post|NewRequest)\s*\(/,
    /\b(RestTemplate|WebClient|FeignClient)\b/,
    /\b(httpx|requests)\.(get|post|put|delete|patch|request)\s*\(/i,
  ],
  messaging: [
    /@(KafkaListener|RabbitListener|SqsListener|JmsListener)\b/,
    /\b(Kafka|RabbitMQ|SQS|SNS|ServiceBus|MassTransit|Confluent\.Kafka)\b/i,
    /\b(ProduceAsync|Produce|Consume|Publish|Subscribe|QueueDeclare|BasicConsume|BasicPublish|SendMessage|ReceiveMessage)\s*\(/i,
    /\b(topic|queue|routingKey|routing_key|consumerGroup|consumer_group|groupId|group\.id)\b/i,
    /\b[a-z0-9_.-]*(dlq|dead[-_]?letter)[a-z0-9_.-]*/i,
  ],
  resilience: [
    /\b(retry|retries|backoff|visibility[_-]?timeout|circuit[_-]?breaker|polly|max[_-]?retry|dead[-_]?letter)\b/i,
  ],
  persistence: [
    /\b(CREATE\s+TABLE|ALTER\s+TABLE)\s+[`"\[]?[a-zA-Z0-9_.-]+/i,
    /\b(DbSet<|Table\(|ToTable\(|GetCollection|FindOneAndUpdate|CREATE\s+INDEX)\b/i,
    /\b(Redis|IDistributedCache|StackExchange\.Redis|ioredis|StringGet|StringSet|HGET|HSET)\b/i,
    /\b(outbox|OutboxMessage|outbox_messages)\b/i,
  ],
  idempotency: [
    /\b(Idempotency-Key|idempotency[_-]?key|idempotent|event[_-]?id|message[_-]?id|SKIP\s+LOCKED)\b/i,
  ],
  configCodeKeys: [
    /process\.env\.([A-Z][A-Z0-9_]*)/g,
    /os\.Getenv\(\s*["']([A-Z][A-Z0-9_]*)["']\s*\)/g,
    /Environment\.GetEnvironmentVariable\(\s*["']([A-Z][A-Z0-9_]*)["']\s*\)/g,
    /GetConnectionString\(\s*["']([^"']+)["']\s*\)/g,
  ],
};

function isSafeRepoName(name) {
  return (
    typeof name === "string" &&
    name.length > 0 &&
    name !== "." &&
    name !== ".." &&
    /^[A-Za-z0-9._-]+$/.test(name)
  );
}

function isTestFile(relFile) {
  return /(\.test\.|\.spec\.|Tests?\.cs$|_test\.go$|Test\.java$|\/__tests__\/|\/tests?\/)/i.test(
    relFile
  );
}

function isCommentLine(line) {
  const t = line.trim();
  return (
    t.startsWith("//") ||
    t.startsWith("#") ||
    t.startsWith("/*") ||
    t.startsWith("*") ||
    t.startsWith("*/") ||
    t.startsWith("--")
  );
}

function redactSnippet(text) {
  return text
    .replace(/:\/\/[^/@\s]+@/g, "://***@")
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer ***")
    .replace(
      /\b(password|passwd|pwd|secret|token|api[_-]?key|x-api-key|connectionstring|accountkey|sharedaccesskey|sas|user\s+id)\s*[:=]\s*["']?[^"',;\s}]+/gi,
      "$1=***"
    )
    .trim()
    .slice(0, 140);
}

function isEnvExampleFile(baseName) {
  return /^\.env\.(example|sample|template)$/i.test(baseName);
}

function isSkippedSecretFile(baseName) {
  if (isEnvExampleFile(baseName)) {
    return false;
  }
  return /^\.env(\.|$)/i.test(baseName) || /\.(pem|key|pfx|p12|jks)$/i.test(baseName);
}

function isConfigFile(baseName) {
  return (
    isEnvExampleFile(baseName) ||
    /^appsettings(\.[^.]+)?\.json$/i.test(baseName) ||
    /^application(\.[^.]+)?\.(ya?ml|properties)$/i.test(baseName)
  );
}

function isSafeChannelConfigKey(key) {
  if (/(secret|password|passwd|token|api[_-]?key|connection|credential|auth)/i.test(key)) {
    return false;
  }
  return /(topic|queue|dlq|exchange|routing[_-]?key)/i.test(key);
}

function isSafeChannelValue(val) {
  if (typeof val !== "string") {
    return false;
  }
  const v = val.trim();
  if (v.length < 3 || v.length > 120) {
    return false;
  }
  if (/[:/@;,\s<>$]/.test(v)) {
    return false;
  }
  if (/(secret|password|passwd|token|key=)/i.test(v)) {
    return false;
  }
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v);
}

function flattenJsonEntries(obj, prefix = "", out = []) {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    return out;
  }
  for (const [key, val] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${key}` : key;
    if (val && typeof val === "object" && !Array.isArray(val)) {
      flattenJsonEntries(val, full, out);
    } else {
      out.push({ key: full, value: val });
    }
  }
  return out;
}

function extractConfigData(baseName, content, relEvidence, addConfigKey, addChannel) {
  if (/\.json$/i.test(baseName)) {
    try {
      const parsed = JSON.parse(content);
      for (const { key, value } of flattenJsonEntries(parsed)) {
        addConfigKey(key, `${relEvidence}:1`);
        if (isSafeChannelConfigKey(key) && isSafeChannelValue(value)) {
          addChannel(value.trim().toLowerCase(), `${relEvidence}:1`);
        }
      }
      return;
    } catch {
      // Fallback line-based extraction for JSONC / commented appsettings
    }
  }

  const lines = content.split(/\r?\n/);
  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//")) {
      return;
    }
    const kv = trimmed.match(/^(?:export\s+)?["']?([A-Za-z_][A-Za-z0-9_.-]*)["']?\s*[:=]\s*["']?([^"',#\s]+)?/);
    if (kv) {
      const key = kv[1];
      const value = kv[2];
      addConfigKey(key, `${relEvidence}:${idx + 1}`);
      if (value && isSafeChannelConfigKey(key) && isSafeChannelValue(value)) {
        addChannel(value.trim().toLowerCase(), `${relEvidence}:${idx + 1}`);
      }
    }
  });
}

function extractChannelLiterals(text) {
  const candidates = [];
  const regex = /["'`]([a-z][a-z0-9_-]*(?:[.:-][a-z0-9_-]+)+)["'`]/gi;
  let match;
  while ((match = regex.exec(text)) !== null) {
    const val = match[1].toLowerCase();
    if (
      IGNORED_CHANNEL_LITERALS.has(val) ||
      val.startsWith("x-") ||
      val.startsWith("accept-") ||
      val.includes("http") ||
      val.endsWith(".json") ||
      val.endsWith(".yml") ||
      val.endsWith(".yaml") ||
      val.endsWith(".cs") ||
      val.endsWith(".ts") ||
      val.endsWith(".js") ||
      val.endsWith(".go") ||
      val.endsWith(".py") ||
      val.startsWith("application/") ||
      val.startsWith("text/") ||
      val.startsWith("system.") ||
      val.startsWith("microsoft.")
    ) {
      continue;
    }
    candidates.push(val);
  }
  return candidates;
}

function extractTableLiterals(text) {
  const found = [];
  const regexes = [
    /\b(?:CREATE|ALTER)\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"\[]?([a-zA-Z_][a-zA-Z0-9_.-]*)[`"\]]?/gi,
    /\b(?:ToTable|Table)\s*\(\s*["']([a-zA-Z_][a-zA-Z0-9_.-]*)["']/g,
    /\bGetCollection(?:<[^>]+>)?\s*\(\s*["']([a-zA-Z_][a-zA-Z0-9_.-]*)["']/g,
  ];
  for (const re of regexes) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      const name = m[1].toLowerCase();
      if (name && name.length >= 2) {
        found.push(name);
      }
    }
  }
  return found;
}

function getChangedFilesSince(serviceDir, gitRef) {
  if (!gitRef || gitRef.startsWith("-")) {
    return { ok: false, reason: `Invalid --changed-since ref '${gitRef}'`, files: null };
  }
  const verify = spawnSync(
    "git",
    ["-C", serviceDir, "rev-parse", "--verify", "--quiet", `${gitRef}^{commit}`],
    { encoding: "utf8" }
  );
  if (verify.status !== 0) {
    return { ok: false, reason: `Ref '${gitRef}' not reachable in ${serviceDir}`, files: null };
  }
  const diff = spawnSync(
    "git",
    ["-C", serviceDir, "diff", "--name-only", `${gitRef}...HEAD`],
    { encoding: "utf8" }
  );
  if (diff.status !== 0) {
    return { ok: false, reason: `git diff failed in ${serviceDir}`, files: null };
  }
  const set = new Set(
    diff.stdout
      .split(/\r?\n/)
      .map((l) => l.trim().replace(/\\/g, "/"))
      .filter(Boolean)
  );
  return { ok: true, reason: null, files: set };
}

function walkFiles(rootDir, currentDir, out) {
  let entries;
  try {
    entries = fs.readdirSync(currentDir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));

  for (const entry of entries) {
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name)) {
        continue;
      }
      walkFiles(rootDir, full, out);
      continue;
    }
    if (!entry.isFile()) {
      continue;
    }
    const rel = path.relative(rootDir, full).split(path.sep).join("/");
    out.push({ full, rel, base: entry.name });
  }
}

function scanService(serviceDir, serviceName, options = {}) {
  const maxPerCategory = options.maxPerCategory ?? DEFAULT_MAX_PER_CATEGORY;
  const maxPerFile = options.maxPerFile ?? DEFAULT_MAX_PER_FILE;
  const changedFilter = options.changedFiles ?? null;

  const files = [];
  walkFiles(serviceDir, serviceDir, files);

  const stackSet = new Set();
  const buckets = {
    inboundHttp: [],
    outboundCalls: [],
    messaging: [],
    resilience: [],
    persistence: [],
    idempotency: [],
  };
  const totalCounts = {
    inboundHttp: 0,
    outboundCalls: 0,
    messaging: 0,
    resilience: 0,
    persistence: 0,
    idempotency: 0,
  };
  const configKeys = [];
  const seenConfigKeys = new Set();
  const channelEvidence = new Map();
  const tableEvidence = new Map();

  const addChannel = (name, evidence) => {
    if (!channelEvidence.has(name)) {
      channelEvidence.set(name, evidence);
    }
  };
  const addTable = (name, evidence) => {
    if (!tableEvidence.has(name)) {
      tableEvidence.set(name, evidence);
    }
  };
  const addConfigKey = (key, evidence) => {
    if (seenConfigKeys.has(key)) {
      return;
    }
    seenConfigKeys.add(key);
    if (configKeys.length < maxPerCategory) {
      configKeys.push({ key, evidence });
    }
  };

  let scannedFiles = 0;

  for (const file of files) {
    for (const rule of STACK_MANIFESTS) {
      if (rule.match(file.base)) {
        stackSet.add(rule.label);
      }
    }

    if (changedFilter && !changedFilter.has(file.rel)) {
      continue;
    }
    if (isSkippedSecretFile(file.base) || isTestFile(file.rel)) {
      continue;
    }

    const ext = path.extname(file.base).toLowerCase();
    const isCfg = isConfigFile(file.base);
    if (!isCfg && !CODE_EXTENSIONS.has(ext)) {
      continue;
    }

    let stat;
    try {
      stat = fs.statSync(file.full);
    } catch {
      continue;
    }
    if (stat.size > MAX_FILE_BYTES) {
      continue;
    }

    let content;
    try {
      content = fs.readFileSync(file.full, "utf8");
    } catch {
      continue;
    }
    scannedFiles += 1;

    const relEvidence = `${options.repoPrefix ?? "repo"}/${serviceName}/${file.rel}`;

    if (isCfg) {
      extractConfigData(file.base, content, relEvidence, addConfigKey, addChannel);
      continue;
    }

    const perFileCounts = {
      inboundHttp: 0,
      outboundCalls: 0,
      messaging: 0,
      resilience: 0,
      persistence: 0,
      idempotency: 0,
    };

    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line.trim() || isCommentLine(line)) {
        continue;
      }
      const evidence = `${relEvidence}:${i + 1}`;

      for (const cat of [
        "inboundHttp",
        "outboundCalls",
        "messaging",
        "resilience",
        "persistence",
        "idempotency",
      ]) {
        if (PATTERNS[cat].some((re) => re.test(line))) {
          totalCounts[cat] += 1;
          if (buckets[cat].length < maxPerCategory && perFileCounts[cat] < maxPerFile) {
            perFileCounts[cat] += 1;
            buckets[cat].push({ evidence, snippet: redactSnippet(line) });
          }
          if (cat === "messaging") {
            for (const ch of extractChannelLiterals(line)) {
              addChannel(ch, evidence);
            }
          }
          if (cat === "persistence") {
            for (const tbl of extractTableLiterals(line)) {
              addTable(tbl, evidence);
            }
          }
        }
      }

      for (const keyRe of PATTERNS.configCodeKeys) {
        keyRe.lastIndex = 0;
        let km;
        while ((km = keyRe.exec(line)) !== null) {
          addConfigKey(km[1], evidence);
        }
      }
    }
  }

  return {
    service: serviceName,
    scannedFiles,
    stack: [...stackSet].sort(),
    counts: totalCounts,
    findings: buckets,
    configKeys,
    configKeyCount: seenConfigKeys.size,
    channels: [...channelEvidence.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, evidence]) => ({ name, evidence })),
    tables: [...tableEvidence.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, evidence]) => ({ name, evidence })),
    warnings: options.warnings ?? [],
  };
}

function groupByUniqueService(results, itemsAccessor) {
  const map = new Map(); // name -> Map<service, evidence>
  for (const res of results) {
    for (const item of itemsAccessor(res)) {
      if (!map.has(item.name)) {
        map.set(item.name, new Map());
      }
      if (!map.get(item.name).has(res.service)) {
        map.get(item.name).set(res.service, item.evidence);
      }
    }
  }
  return map;
}

function analyzeCrossService(results) {
  const channelMap = groupByUniqueService(results, (r) => r.channels ?? []);
  const tableMap = groupByUniqueService(results, (r) => r.tables ?? []);
  const configMap = groupByUniqueService(results, (r) =>
    (r.configKeys ?? [])
      .filter((ck) => !GENERIC_INFRA_KEYS.has(ck.key.toUpperCase()))
      .filter((ck) => /connection|database|db_|mongo|postgres|redis|kafka|broker|queue|topic/i.test(ck.key))
      .map((ck) => ({ name: ck.key, evidence: ck.evidence }))
  );

  const toEntry = ([name, svcMap]) => ({
    name,
    refs: [...svcMap.entries()].map(([service, evidence]) => ({ service, evidence })),
  });

  const sharedChannels = [];
  const singleServiceChannels = [];
  for (const entry of [...channelMap.entries()].sort(([a], [b]) => a.localeCompare(b)).map(toEntry)) {
    if (entry.refs.length >= 2) {
      sharedChannels.push({ channel: entry.name, refs: entry.refs });
    } else {
      singleServiceChannels.push({ channel: entry.name, refs: entry.refs });
    }
  }

  const sharedTables = [...tableMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(toEntry)
    .filter((e) => e.refs.length >= 2)
    .map((e) => ({ table: e.name, refs: e.refs }));

  const sharedInfraKeys = [...configMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(toEntry)
    .filter((e) => e.refs.length >= 2)
    .map((e) => ({ key: e.name, refs: e.refs }));

  return { sharedChannels, singleServiceChannels, sharedTables, sharedInfraKeys };
}

function computeMatrixDrift(results, contractsDocPath) {
  const { topics: knownTopics } = parseContractsTopics(contractsDocPath);
  const undocumented = [];
  const seen = new Map(); // channel -> Map<service, evidence>

  for (const res of results) {
    for (const ch of res.channels ?? []) {
      if (knownTopics.has(ch.name)) {
        continue;
      }
      if (!seen.has(ch.name)) {
        seen.set(ch.name, new Map());
      }
      if (!seen.get(ch.name).has(res.service)) {
        seen.get(ch.name).set(res.service, ch.evidence);
      }
    }
  }

  for (const [channel, svcMap] of [...seen.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    undocumented.push({
      channel,
      refs: [...svcMap.entries()].map(([service, evidence]) => ({ service, evidence })),
    });
  }

  return { knownTopicCount: knownTopics.size, undocumented };
}

function formatServiceMarkdown(res) {
  const lines = [];
  lines.push(`## Service Facts: \`${res.service}\``);
  lines.push("");
  lines.push(`- **Stack detected:** ${res.stack.length > 0 ? res.stack.join(", ") : "Unknown (no manifest found)"}`);
  lines.push(`- **Files scanned:** ${res.scannedFiles}`);
  lines.push(`- **Status:** All items below are deterministic candidates (\`inferred\`) — verify semantics before marking \`confirmed\`.`);
  for (const w of res.warnings ?? []) {
    lines.push(`- **WARN:** ${w}`);
  }
  lines.push("");

  const sections = [
    ["inboundHttp", "Inbound HTTP Routes"],
    ["outboundCalls", "Outbound HTTP / Client Calls"],
    ["messaging", "Messaging (Topics / Queues / DLQ)"],
    ["resilience", "Resilience (Retry / Backoff / DLQ)"],
    ["persistence", "Persistence / Outbox / Redis"],
    ["idempotency", "Idempotency Clues"],
  ];

  for (const [key, title] of sections) {
    const items = res.findings[key];
    const total = res.counts[key];
    lines.push(`### ${title} (${items.length}/${total})`);
    if (items.length === 0) {
      lines.push("- _None detected_");
    } else {
      for (const item of items) {
        lines.push(`- \`${item.evidence}\` — \`${item.snippet.replace(/`/g, "'")}\``);
      }
      if (total > items.length) {
        lines.push(`- _... ${total - items.length} more hit(s) truncated (raise \`--max-per-category\` / \`--max-per-file\` if needed)_`);
      }
    }
    lines.push("");
  }

  lines.push(`### Config / Env Keys (${res.configKeys.length}/${res.configKeyCount})`);
  if (res.configKeys.length === 0) {
    lines.push("- _None detected_");
  } else {
    for (const ck of res.configKeys) {
      lines.push(`- \`${ck.key}\` (\`${ck.evidence}\`)`);
    }
  }
  lines.push("");

  if (res.channels.length > 0) {
    lines.push("### Candidate Channels (Messaging Literals & Safe Config Values)");
    for (const ch of res.channels) {
      lines.push(`- \`${ch.name}\` (\`${ch.evidence}\`)`);
    }
    lines.push("");
  }

  if (res.tables.length > 0) {
    lines.push("### Candidate Tables / Collections");
    for (const tbl of res.tables) {
      lines.push(`- \`${tbl.name}\` (\`${tbl.evidence}\`)`);
    }
    lines.push("");
  }

  return lines.join("\n");
}

function formatMarkdown(results, cross, drift) {
  const parts = [
    "# Deterministic Service Facts (Zero-Token Scan)",
    "",
    "> Generated by `scripts/discover-service-facts.mjs`. Config secret values and real `.env` files are never printed. Verify business semantics before committing docs.",
    "",
  ];

  for (const res of results) {
    parts.push(formatServiceMarkdown(res));
  }

  if (cross && results.length >= 2) {
    parts.push("## Cross-Service Signals");
    parts.push("");
    parts.push("### Shared Messaging Channels (2+ services)");
    if (cross.sharedChannels.length === 0) {
      parts.push("- _None detected_");
    } else {
      for (const sc of cross.sharedChannels) {
        const refText = sc.refs.map((r) => `${r.service} (\`${r.evidence}\`)`).join(", ");
        parts.push(`- \`${sc.channel}\` — ${refText}`);
      }
    }
    parts.push("");
    parts.push("### Shared Tables / Collections (audit `No Shared Databases`)");
    if (cross.sharedTables.length === 0) {
      parts.push("- _None detected_");
    } else {
      for (const st of cross.sharedTables) {
        const refText = st.refs.map((r) => `${r.service} (\`${r.evidence}\`)`).join(", ");
        parts.push(`- \`${st.table}\` — ${refText}`);
      }
    }
    parts.push("");
    parts.push("### Single-Service Channels (possible orphan topics or external boundaries)");
    if (cross.singleServiceChannels.length === 0) {
      parts.push("- _None detected_");
    } else {
      for (const oc of cross.singleServiceChannels) {
        const ref = oc.refs[0];
        parts.push(`- \`${oc.channel}\` — ${ref.service} (\`${ref.evidence}\`)`);
      }
    }
    parts.push("");
    parts.push("### Shared Non-Generic Infra Config Keys (verify isolation)");
    if (cross.sharedInfraKeys.length === 0) {
      parts.push("- _None detected_");
    } else {
      for (const sk of cross.sharedInfraKeys) {
        const refText = sk.refs.map((r) => `${r.service} (\`${r.evidence}\`)`).join(", ");
        parts.push(`- \`${sk.key}\` — ${refText}`);
      }
    }
    parts.push("");
  }

  if (drift) {
    parts.push("## Contract Matrix Drift Check (`--check-drift`)");
    parts.push("");
    if (drift.undocumented.length === 0) {
      parts.push(`- OK: No undocumented channels found (compared against ${drift.knownTopicCount} matrix topic(s)).`);
    } else {
      for (const item of drift.undocumented) {
        const refText = item.refs.map((r) => `${r.service} (\`${r.evidence}\`)`).join(", ");
        parts.push(`- \`${item.channel}\` — not listed in \`docs/01-contracts-and-topics.md\` (${refText})`);
      }
    }
    parts.push("");
  }

  return parts.join("\n").trimEnd() + "\n";
}

function parseArgs(argv) {
  let service = null;
  let all = false;
  let only = null;
  let changedSince = null;
  let checkDrift = false;
  let strict = false;
  let format = "md";
  let outPath = null;
  let configPath = null;
  let targetDir = null;
  let maxPerCategory = DEFAULT_MAX_PER_CATEGORY;
  let maxPerFile = DEFAULT_MAX_PER_FILE;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--service") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("--service requires a valid repository name.");
      }
      service = next;
      i += 1;
    } else if (arg === "--all") {
      all = true;
    } else if (arg === "--only") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("--only requires a comma-separated list of repository names.");
      }
      only = next
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      if (only.length === 0) {
        throw new Error("--only requires at least one repository name.");
      }
      for (const name of only) {
        if (!isSafeRepoName(name)) {
          throw new Error(`Unsafe repository name in --only: '${name}'`);
        }
      }
      i += 1;
    } else if (arg === "--changed-since") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("--changed-since requires a valid git ref.");
      }
      changedSince = next;
      i += 1;
    } else if (arg === "--check-drift") {
      checkDrift = true;
    } else if (arg === "--strict") {
      strict = true;
    } else if (arg === "--format") {
      const next = argv[i + 1];
      if (next !== "md" && next !== "json") {
        throw new Error("--format must be 'md' or 'json'.");
      }
      format = next;
      i += 1;
    } else if (arg === "--out") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("--out requires a valid file path.");
      }
      outPath = next;
      i += 1;
    } else if (arg === "--config") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("--config requires a valid path.");
      }
      configPath = next;
      i += 1;
    } else if (arg === "--target-dir") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("--target-dir requires a valid directory path.");
      }
      targetDir = next;
      i += 1;
    } else if (arg === "--max-per-category") {
      const parsed = Number.parseInt(argv[i + 1], 10);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error("--max-per-category requires a positive integer.");
      }
      maxPerCategory = parsed;
      i += 1;
    } else if (arg === "--max-per-file") {
      const parsed = Number.parseInt(argv[i + 1], 10);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error("--max-per-file requires a positive integer.");
      }
      maxPerFile = parsed;
      i += 1;
    } else if (arg === "-h" || arg === "--help") {
      console.log(
        "Usage: node scripts/discover-service-facts.mjs (--service <name> | --all | --only <a,b>) [--changed-since <ref>] [--check-drift] [--strict] [--config <path>] [--target-dir <dir>] [--format md|json] [--out <path>] [--max-per-category <n>] [--max-per-file <n>]"
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  const modeCount = [Boolean(service), all, Boolean(only)].filter(Boolean).length;
  if (modeCount === 0) {
    throw new Error("Specify one of --service <name>, --only <a,b>, or --all.");
  }
  if (modeCount > 1 && !(all && only)) {
    throw new Error("Specify only one of --service, --only, or --all.");
  }
  if (service && !isSafeRepoName(service)) {
    throw new Error(`Unsafe repository name: '${service}'`);
  }

  return {
    service,
    all,
    only,
    changedSince,
    checkDrift,
    strict,
    format,
    outPath,
    configPath,
    targetDir,
    maxPerCategory,
    maxPerFile,
  };
}

function resolveTargetDir(configPath, targetDirOverride) {
  if (targetDirOverride) {
    return path.isAbsolute(targetDirOverride)
      ? targetDirOverride
      : path.join(ROOT, targetDirOverride);
  }
  const effectiveCfg =
    configPath ??
    (fs.existsSync(path.join(ROOT, "repos.local.json"))
      ? path.join(ROOT, "repos.local.json")
      : path.join(ROOT, "repos.example.json"));
  if (fs.existsSync(effectiveCfg)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(effectiveCfg, "utf8"));
      if (cfg.targetDir && typeof cfg.targetDir === "string") {
        return path.isAbsolute(cfg.targetDir)
          ? cfg.targetDir
          : path.join(ROOT, cfg.targetDir);
      }
    } catch {
      // Fallback to repo/
    }
  }
  return path.join(ROOT, "repo");
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`ERROR: ${err.message}`);
    process.exit(1);
  }

  const targetDir = resolveTargetDir(args.configPath, args.targetDir);
  const repoPrefix = path.relative(ROOT, targetDir).split(path.sep).join("/") || "repo";
  const services = [];

  if (args.service) {
    const svcDir = path.join(targetDir, args.service);
    if (!fs.existsSync(svcDir) || !fs.statSync(svcDir).isDirectory()) {
      console.error(`ERROR: Service directory not found: ${svcDir}`);
      process.exit(1);
    }
    services.push({ name: args.service, dir: svcDir });
  } else if (args.only) {
    for (const name of args.only) {
      const svcDir = path.join(targetDir, name);
      if (!fs.existsSync(svcDir) || !fs.statSync(svcDir).isDirectory()) {
        console.error(`ERROR: Service directory not found: ${svcDir}`);
        process.exit(1);
      }
      services.push({ name, dir: svcDir });
    }
  } else {
    if (!fs.existsSync(targetDir)) {
      console.error(`ERROR: Target directory not found: ${targetDir}`);
      process.exit(1);
    }
    for (const entry of fs.readdirSync(targetDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !isSafeRepoName(entry.name)) {
        continue;
      }
      services.push({ name: entry.name, dir: path.join(targetDir, entry.name) });
    }
    services.sort((a, b) => a.name.localeCompare(b.name));
    if (services.length === 0) {
      console.error(`WARN: No cloned service directories found under ${targetDir}.`);
      process.exit(0);
    }
  }

  const results = services.map((s) => {
    let changedFiles = null;
    const warnings = [];
    if (args.changedSince) {
      const diffRes = getChangedFilesSince(s.dir, args.changedSince);
      if (diffRes.ok) {
        changedFiles = diffRes.files;
      } else {
        warnings.push(`${diffRes.reason}; falling back to full scan.`);
      }
    }
    return scanService(s.dir, s.name, {
      maxPerCategory: args.maxPerCategory,
      maxPerFile: args.maxPerFile,
      repoPrefix,
      changedFiles,
      warnings,
    });
  });

  const cross = results.length >= 2 ? analyzeCrossService(results) : null;
  const drift = args.checkDrift
    ? computeMatrixDrift(results, path.join(ROOT, "docs", "01-contracts-and-topics.md"))
    : null;

  const output =
    args.format === "json"
      ? JSON.stringify({ services: results, crossService: cross, drift }, null, 2) + "\n"
      : formatMarkdown(results, cross, drift);

  if (args.outPath) {
    const dest = path.isAbsolute(args.outPath) ? args.outPath : path.join(ROOT, args.outPath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, output, "utf8");
    console.log(`OK: Wrote facts for ${results.length} service(s) to ${dest}`);
  } else {
    process.stdout.write(output);
  }

  if (args.strict && drift && drift.undocumented.length > 0) {
    process.exit(1);
  }
}

export {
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
};

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirectExecution) {
  main();
}
