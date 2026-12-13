// ── Team steward: local market reader (optimize-steward-default-agent P1) ────
//
// Axis-2 needs "what market products exist". Until the unified facet
// supply-catalog has an agent-facing read, the steward reads the local curated
// MCP catalogues (market-starters.json + market-catalog.json) and excludes
// anything already installed (mcp.json). This is a COARSE source — entries may
// lack structured capability tags — and the steward states that honestly.
//
// Degrade open: any missing/broken file yields [] — the market axis simply has
// nothing to propose that week; nothing else changes.

import fs from "node:fs";
import path from "node:path";
import { repoRoot } from "../paths.js";

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function normalizeServer(s, origin) {
  const ann = s.annotation?.human?.zh ?? s.annotation?.human?.en ?? null;
  return {
    id: s.name,
    name: s.displayName ?? s.name,
    summary: ann?.summary ?? s.description ?? null,
    whenToUse: ann?.whenToUse ?? null,
    category: s.category ?? null,
    provenance: s.annotation?.provenance ?? { source: origin, updatedAt: null },
  };
}

// Installed MCP server names from mcp.json (gitignored; absent = none installed).
function installedServerNames(root = repoRoot()) {
  const mcp = readJson(path.join(root, "mcp.json"));
  const servers = mcp?.mcpServers ?? {};
  return new Set(Object.keys(servers));
}

export function loadLocalMarketItems({ root = repoRoot() } = {}) {
  const installed = installedServerNames(root);
  const out = [];
  for (const [file, origin] of [
    ["market-starters.json", "market-starters"],
    ["market-catalog.json", "market-catalog"],
  ]) {
    const doc = readJson(path.join(root, file));
    for (const s of doc?.mcpServers ?? []) {
      if (!s?.name || installed.has(s.name)) continue;
      out.push(normalizeServer(s, origin));
    }
  }
  return out;
}
