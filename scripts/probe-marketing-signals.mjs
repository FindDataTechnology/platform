#!/usr/bin/env node
// Probe the read-only marketing-signals MCP face for the
// `us-mkt-egress-failure-visible` story and (optionally) save a dated receipt.
//
// Usage:
//   node scripts/probe-marketing-signals.mjs [--sources a,b] [--limit 10] [--snapshot <payload.json>]
//   node scripts/probe-marketing-signals.mjs --from <payload.json>
//   node scripts/probe-marketing-signals.mjs --no-credentials --expect-failure --snapshot <payload.json>
//
// Token resolution (never printed): MARKETING_SIGNALS_MCP_TOKEN, then the
// local CLI registry key in ~/.facet/credentials.json (`key`). Endpoint:
// MARKETING_SIGNALS_MCP_URL or the gateway's marketing-signals route.
// `--no-credentials` sends the request without an Authorization header (to
// capture the credentials-missing failure path); `--expect-failure` exits 0
// only when the probe produced an explicit failed payload.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_MARKETING_SIGNALS_URL,
  createMarketingSignalsClient,
  queryMarketingSignals,
  renderMarketingSignalsText,
} from "../lib/marketing-signals.js";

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

function summarize(payload, endpoint) {
  return {
    schema: payload.schema,
    endpoint: endpoint ?? null,
    status: payload.status,
    ok: payload.ok,
    query_succeeded: payload.query_succeeded,
    available: payload.available,
    captured_at: payload.captured_at,
    failed_hop: payload.failed_hop,
    failure: payload.failure,
    retry: payload.retry,
    count: payload.count,
    signal_sources: [...new Set((payload.signals ?? []).map((s) => s?.source).filter(Boolean))],
    source_failures: payload.source_failures,
    leads: (payload.leads ?? []).length,
    leads_complete: payload.leads_complete,
  };
}

async function main() {
  const fromPath = arg("from");
  const snapshotPath = arg("snapshot");
  const noCredentials = process.argv.includes("--no-credentials");
  const expectFailure = process.argv.includes("--expect-failure");
  if (fromPath) {
    const payload = JSON.parse(fs.readFileSync(fromPath, "utf8"));
    console.log(JSON.stringify({ ...summarize(payload), answer: payload.answer ?? renderMarketingSignalsText(payload) }, null, 2));
    return;
  }
  const url = String(process.env.MARKETING_SIGNALS_MCP_URL || DEFAULT_MARKETING_SIGNALS_URL).trim();
  const token = noCredentials ? null : process.env.MARKETING_SIGNALS_MCP_TOKEN?.trim() || localRegistryKey();
  if (!noCredentials && !token) {
    console.error("missing token: set MARKETING_SIGNALS_MCP_TOKEN or provide ~/.facet/credentials.json key (or pass --no-credentials to capture the failure path)");
    process.exit(2);
  }
  const timeoutMs = Number(arg("timeout-ms")) || 45_000;
  const sourcesArg = arg("sources");
  const limitArg = arg("limit");
  const query = {
    ...(sourcesArg ? { sources: sourcesArg } : {}),
    ...(limitArg ? { limit_per_source: limitArg } : {}),
  };
  const client = createMarketingSignalsClient({ url, token, timeoutMs });
  const payload = await queryMarketingSignals({ client, query, timeoutMs, retryAfterSec: 30 });
  if (snapshotPath) {
    fs.mkdirSync(path.dirname(path.resolve(snapshotPath)), { recursive: true });
    fs.writeFileSync(snapshotPath, `${JSON.stringify(payload, null, 2)}\n`);
  }
  console.log(JSON.stringify({ ...summarize(payload, url), answer: payload.answer }, null, 2));
  const failed = payload.status === "failed";
  if (expectFailure ? !failed : failed) process.exit(1);
}

main().catch((err) => {
  console.error(`probe-marketing-signals failed: ${err?.message || err}`);
  process.exit(1);
});