#!/usr/bin/env node
// Probe the read-only market-public MCP face for the data coverage browse
// story (us-mkt-data-coverage-browse, acc-mkt-coverage-1 / acc-mkt-coverage-2)
// and write a dated raw receipt.
//
// Usage:
//   node scripts/probe-market-data-coverage.mjs --snapshot <receipt.json>
//   node scripts/probe-market-data-coverage.mjs --from <receipt.json>
//
// Token resolution (never printed): MARKET_PUBLIC_MCP_TOKEN, then the local
// CLI registry key in ~/.facet/credentials.json (`key`). Endpoint:
// MARKET_PUBLIC_MCP_URL or the gateway's market-public route.
//
// Only read-only tools are called: tools/list, list_concepts, data_stats,
// list_entities. No write/fetch/bind tools are touched.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  COVERAGE_RECEIPT_SCHEMA,
  COVERAGE_SCHEMA,
  COVERAGE_TOOLS,
  DEFAULT_MARKET_PUBLIC_URL,
  createMarketPublicClient,
  probeMarketDataCoverage,
} from "../lib/marketing-data-coverage.js";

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

function toolRecord(tool) {
  if (!tool) return null;
  return {
    name: tool.name ?? null,
    description: tool.description ?? null,
    input_schema: tool.inputSchema ?? tool.input_schema ?? null,
  };
}

export async function captureDataCoverageReceipt({ client, endpoint = null, now = () => new Date() } = {}) {
  const toolsList = await client.listTools();
  const toolNames = toolsList.map((t) => t.name).sort();
  const tools = {};
  for (const name of COVERAGE_TOOLS) {
    const rec = toolRecord(toolsList.find((t) => t.name === name));
    if (rec) tools[name] = rec;
  }
  const probed = await probeMarketDataCoverage(client, { now });
  const { raw, view, calls } = probed;
  const sampleConcept = view.concepts.find((c) => c.entity_type === "stock" && c.code === "price.close") ?? view.concepts[0] ?? null;
  const emptyConcept = view.coverage.by_concept.find((c) => c.has_data === false) ?? null;
  const receipt = {
    schema: COVERAGE_RECEIPT_SCHEMA,
    coverage_schema: COVERAGE_SCHEMA,
    captured_at: view.captured_at,
    ...(endpoint ? { endpoint } : {}),
    tool_names: toolNames,
    tools,
    sample: {
      verified_concept_id: sampleConcept?.concept_id ?? null,
      verified_concept_code: sampleConcept?.code ?? null,
      verified_concept_entity_type: sampleConcept?.entity_type ?? null,
      no_rows_concept_id: emptyConcept?.concept_id ?? null,
      entity_types: view.entity_directory.map((s) => s.entity_type),
    },
    raw_probes: {
      list_concepts: { ok: true, result: raw.list_concepts },
      data_stats_summary: { ok: true, result: raw.data_stats_summary },
      data_stats_detail: raw.data_stats_detail && !raw.data_stats_detail.error
        ? { ok: true, result: raw.data_stats_detail }
        : { ok: false, error: raw.data_stats_detail?.error ?? "not captured" },
      data_stats_by_concept: Object.fromEntries(
        Object.entries(raw.data_stats_by_concept).map(([id, result]) => [
          id,
          result && !result.error ? { ok: true, result } : { ok: false, error: result?.error ?? "failed" },
        ]),
      ),
      list_entities: Object.fromEntries(
        raw.list_entities_sections.map((section) => [
          section.entity_type,
          section.error ? { ok: false, error: section.error, section } : { ok: true, result: section },
        ]),
      ),
    },
    wrapper_calls: calls,
    wrapper_view: view,
    discrepancies: view.discrepancies,
  };
  return receipt;
}

async function main() {
  const snapshotPath = arg("snapshot");
  const fromPath = arg("from");

  if (fromPath) {
    const receipt = JSON.parse(fs.readFileSync(fromPath, "utf8"));
    console.log(
      JSON.stringify(
        {
          captured_at: receipt.captured_at,
          tool_names: receipt.tool_names,
          verified_concepts: receipt.wrapper_view?.concepts?.length,
          by_concept: receipt.wrapper_view?.coverage?.by_concept?.length,
          directory: (receipt.wrapper_view?.entity_directory ?? []).map((s) => ({
            entity_type: s.entity_type,
            rows_count: s.rows_count,
            total_count: s.total_count,
          })),
          discrepancies: (receipt.discrepancies ?? []).map((d) => d.id),
        },
        null,
        2,
      ),
    );
    return;
  }

  const url = String(process.env.MARKET_PUBLIC_MCP_URL || DEFAULT_MARKET_PUBLIC_URL).trim();
  const token = process.env.MARKET_PUBLIC_MCP_TOKEN?.trim() || localRegistryKey();
  if (!token) {
    console.error("missing token: set MARKET_PUBLIC_MCP_TOKEN or provide ~/.facet/credentials.json key");
    process.exit(2);
  }
  const client = createMarketPublicClient({ url, token, timeoutMs: 30_000 });
  const receipt = await captureDataCoverageReceipt({ client, endpoint: url });
  if (snapshotPath) {
    fs.mkdirSync(path.dirname(path.resolve(snapshotPath)), { recursive: true });
    fs.writeFileSync(snapshotPath, `${JSON.stringify(receipt, null, 2)}\n`);
  }
  console.log(
    JSON.stringify(
      {
        captured_at: receipt.captured_at,
        tool_names: receipt.tool_names,
        verified_concepts: receipt.wrapper_view?.concepts?.length,
        by_concept: receipt.wrapper_view?.coverage?.by_concept?.length,
        directory: (receipt.wrapper_view?.entity_directory ?? []).map((s) => ({
          entity_type: s.entity_type,
          rows_count: s.rows_count,
          total_count: s.total_count,
        })),
        discrepancies: (receipt.discrepancies ?? []).map((d) => d.id),
      },
      null,
      2,
    ),
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(`probe-market-data-coverage failed: ${err?.message || err}`);
    process.exit(1);
  });
}