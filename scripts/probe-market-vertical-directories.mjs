#!/usr/bin/env node
// Probe the read-only market-public MCP face for the three vertical
// directories & series story (us-mkt-vertical-directories) and write a dated
// raw receipt.
//
// Usage:
//   node scripts/probe-market-vertical-directories.mjs [--snapshot <receipt.json>]
//   node scripts/probe-market-vertical-directories.mjs --from <receipt.json>
//
// Token resolution (never printed): MARKET_PUBLIC_MCP_TOKEN, then the local
// CLI registry key in ~/.facet/credentials.json (`key`). Endpoint:
// MARKET_PUBLIC_MCP_URL or the gateway's market-public route.
//
// Only read-only tools are called: tools/list, restaurant/flower/hotel
// universe, restaurant_series, hotel_series, flower_price_series, list_entities.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_MARKET_PUBLIC_URL,
  createMarketPublicClient,
} from "../lib/market-concept-read.js";
import {
  VERTICALS,
  analyzeVerticalReceipt,
  captureVerticalReceipt,
} from "../lib/market-vertical-directories.js";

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

function summarize(receipt, analysis) {
  return {
    schema: receipt.schema,
    captured_at: receipt.captured_at,
    tools_registered: analysis.tools.registered,
    verticals: Object.fromEntries(
      VERTICALS.map((v) => [
        v,
        {
          tool: analysis.verticals[v].tool,
          status: analysis.verticals[v].status,
          count: analysis.verticals[v].count,
          documented: analysis.verticals[v].documented_company_count,
        },
      ]),
    ),
    series_probes: analysis.series_probes.map((p) => ({
      label: p.label,
      tool: p.tool,
      status: p.status,
      points: p.points,
      ...(p.reasons?.length ? { reasons: p.reasons } : {}),
      ...(p.error ? { error: p.error } : {}),
    })),
    list_entities: analysis.list_entities,
    discrepancies: analysis.discrepancies.map((d) => ({ id: d.id, severity: d.severity })),
  };
}

async function main() {
  const snapshotPath = arg("snapshot");
  const fromPath = arg("from");

  if (fromPath) {
    const receipt = JSON.parse(fs.readFileSync(fromPath, "utf8"));
    const analysis = analyzeVerticalReceipt(receipt);
    console.log(JSON.stringify({ from: fromPath, ...summarize(receipt, analysis) }, null, 2));
    return;
  }

  const url = String(process.env.MARKET_PUBLIC_MCP_URL || DEFAULT_MARKET_PUBLIC_URL).trim();
  const token = process.env.MARKET_PUBLIC_MCP_TOKEN?.trim() || localRegistryKey();
  if (!token) {
    console.error("missing token: set MARKET_PUBLIC_MCP_TOKEN or provide ~/.facet/credentials.json key");
    process.exit(2);
  }
  const client = createMarketPublicClient({ url, token, timeoutMs: 30_000 });
  const receipt = await captureVerticalReceipt({ client });
  const analysis = analyzeVerticalReceipt(receipt);
  if (snapshotPath) {
    fs.mkdirSync(path.dirname(path.resolve(snapshotPath)), { recursive: true });
    fs.writeFileSync(snapshotPath, `${JSON.stringify(receipt, null, 2)}\n`);
  }
  console.log(JSON.stringify({ endpoint: url, ...summarize(receipt, analysis) }, null, 2));
}

main().catch((err) => {
  console.error(`probe-market-vertical-directories failed: ${err?.message || err}`);
  process.exit(1);
});