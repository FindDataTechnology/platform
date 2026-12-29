#!/usr/bin/env node
// Probe the read-only market-public MCP face for the name→entity story
// (us-mkt-name-to-entity) and write a dated raw receipt.
//
// Usage:
//   node scripts/probe-market-entity-resolve.mjs [--snapshot <receipt.json>]
//   node scripts/probe-market-entity-resolve.mjs --from <receipt.json>
//
// Token resolution (never printed): MARKET_PUBLIC_MCP_TOKEN, then the local
// CLI registry key in ~/.facet/credentials.json (`key`). Endpoint:
// MARKET_PUBLIC_MCP_URL or the gateway's market-public route.
//
// Only read-only tools are called: tools/list, resolve_entity,
// semantic_search_entities, list_entities.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_MARKET_PUBLIC_URL,
  createMarketPublicClient,
} from "../lib/market-concept-read.js";
import {
  ENTITY_RESOLVE_TOOLS,
  RECEIPT_SCHEMA,
  analyzeEntityResolveReceipt,
  normalizeEntityRow,
} from "../lib/market-entity-resolve.js";

const arg = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : null;
};

function localRegistryKey() {
  try {
    const file = path.join(os.homedir(), ".facet", "credentials.json");
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    return typeof doc?.key === "string" && doc.key.trim() ? doc.key.trim() : null;
  } catch {
    return null;
  }
}

const ENTITY_TYPES = [
  "bond",
  "city",
  "company",
  "country",
  "crypto",
  "currency_pair",
  "etf",
  "fund",
  "future",
  "index",
  "province",
  "region",
  "stock",
];

async function probeCall(fn) {
  try {
    return { ok: true, result: await fn() };
  } catch (err) {
    return { ok: false, error: String(err?.message || err).slice(0, 400) };
  }
}

export async function captureEntityResolveReceipt({ client, now = Date.now } = {}) {
  if (!client) throw new Error("captureEntityResolveReceipt requires an MCP client");
  const descriptors = await client.listTools();
  const toolNames = descriptors.map((t) => t?.name).filter(Boolean).sort();
  const tools = {};
  for (const name of ENTITY_RESOLVE_TOOLS) {
    const d = descriptors.find((t) => t?.name === name);
    if (d) {
      tools[name] = {
        name,
        description: d.description ?? null,
        input_schema: d.inputSchema ?? null,
      };
    }
  }

  const semanticQueries = ["卖白酒的上市公司", "茅台", "深圳", "liquor companies"];
  const semantic_search_probes = [];
  for (const query of semanticQueries) {
    const res = await probeCall(() => client.callTool("semantic_search_entities", { query, limit: 10 }));
    semantic_search_probes.push({ query, args: { query, limit: 10 }, ...res });
  }

  const resolveProbes = [
    { label: "name_only_moutai", args: { name: "茅台" } },
    { label: "name_only_shenzhen", args: { name: "深圳" } },
    { label: "forward_crypto_yfinance", args: { entity_type: "crypto", entity_id: 5, source: "yfinance" } },
    { label: "reverse_yfinance_btc_usd", args: { source: "yfinance", identifier: "BTC-USD" } },
    { label: "reverse_wikidata_unmatched", args: { source: "wikidata", identifier: "Q148" } },
    { label: "empty_args", args: {} },
  ];
  const resolve_entity_probes = [];
  for (const probe of resolveProbes) {
    const res = await probeCall(() => client.callTool("resolve_entity", probe.args));
    resolve_entity_probes.push({ label: probe.label, args: probe.args, ...res });
  }

  const list_entities = [];
  for (const entityType of ENTITY_TYPES) {
    const res = await probeCall(() => client.callTool("list_entities", { entity_type: entityType, limit: 100 }));
    if (res.ok && Array.isArray(res.result?.rows)) {
      const rows = res.result.rows.map(normalizeEntityRow);
      list_entities.push({
        entity_type: entityType,
        total_count: res.result.total_count ?? rows.length,
        rows_count: rows.length,
        rows,
      });
    } else {
      list_entities.push({
        entity_type: entityType,
        total_count: null,
        rows_count: 0,
        rows: [],
        ...(res.ok ? {} : { error: res.error }),
      });
    }
  }

  return {
    schema: RECEIPT_SCHEMA,
    captured_at: new Date(typeof now === "function" ? now() : now).toISOString(),
    tool_names: toolNames,
    tools,
    resolve_entity_probes,
    semantic_search_probes,
    list_entities,
  };
}

async function main() {
  const snapshotPath = arg("snapshot");
  const fromPath = arg("from");

  if (fromPath) {
    const receipt = JSON.parse(fs.readFileSync(fromPath, "utf8"));
    console.log(JSON.stringify(analyzeEntityResolveReceipt(receipt), null, 2));
    return;
  }

  const url = String(process.env.MARKET_PUBLIC_MCP_URL || DEFAULT_MARKET_PUBLIC_URL).trim();
  const token = process.env.MARKET_PUBLIC_MCP_TOKEN?.trim() || localRegistryKey();
  if (!token) {
    console.error("missing token: set MARKET_PUBLIC_MCP_TOKEN or provide ~/.facet/credentials.json key");
    process.exit(2);
  }
  const client = createMarketPublicClient({ url, token, timeoutMs: 30_000 });
  const receipt = await captureEntityResolveReceipt({ client });
  const analysis = analyzeEntityResolveReceipt(receipt);
  if (snapshotPath) {
    fs.mkdirSync(path.dirname(path.resolve(snapshotPath)), { recursive: true });
    fs.writeFileSync(snapshotPath, `${JSON.stringify(receipt, null, 2)}\n`);
  }
  console.log(JSON.stringify({ endpoint: url, ...analysis }, null, 2));
}

main().catch((err) => {
  console.error(`probe-market-entity-resolve failed: ${err?.message || err}`);
  process.exit(1);
});