// ── facet work: selected MCP capabilities → real ACP `mcpServers` rows ──────
//
// A card's capability-set/1 snapshot can select MCP capabilities
// (`pack:<pack>:mcp.<ref>`). Before this module, the focused capability prompt
// only listed them as a checklist ("if the session lacks the tool, don't fake
// it") and `openWorkHarnessSession` never passed `mcpServers` to
// `openAcpSession`, so a selected MCP capability was never actually connected.
//
// Resolution is deliberately local and truthful (no URL guessing, no network):
//   1. pack manifest MCP entry `resolvedEndpoint` (when the operator enriched it);
//   2. operator MCP config (`MCP_CONFIG_PATH` or `<cwd>/mcp.json`) entry:
//      `{url, headers?}` (HTTP) or `{command (absolute), args?, env?}` (stdio);
//   3. local market catalog snapshot (`FACET_MCP_CATALOG_FILE`,
//      `<cwd>/market-catalog.json`, or the repo's tracked `market-catalog.json`)
//      `configTemplate.url` — its `Authorization: Bearer <your_token>`
//      placeholder is replaced with the stored `wgk-` key (never copied raw).
// Anything without a usable endpoint is reported in `skipped` with a reason and
// never reaches the wire. Transport mapping (http for claude/acp/codex, stdio
// bridge for doubao) is the shared pure `mcpRowsForHarness` — one mapping table
// with `facet chat`.
//
// Secrets (the stored key, Authorization header values) are never returned in
// the plan summary / evidence; only `keyUsed` and endpoint `source` are.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mcpRowsForHarness } from "./acp-mcp-rows.mjs";
import { probeMcpBridge } from "./mcp-bridge-probe.mjs";
import { resolvePlatformObligations } from "./platform-connections.mjs";
import { stdioBaseEnv } from "./stdio-mcp-env.mjs";

export const CAPABILITY_MCP_PLAN_SCHEMA = "capability-mcp-plan/1";

function trimmed(value) {
  return typeof value === "string" ? value.trim() : "";
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeRef(raw) {
  let ref = trimmed(raw);
  if (ref.startsWith("mcp.")) ref = ref.slice(4);
  return ref;
}

function validHttpUrl(raw) {
  const value = trimmed(raw);
  if (!value) return false;
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function isPlaceholderValue(value) {
  const text = String(value ?? "");
  return /<\s*your[_-]?token\s*>/i.test(text) || /^Bearer\s+<[^>]+>$/i.test(text) || /^\$\{[^}]+\}$/.test(text);
}

function headerListFrom(headers) {
  const out = [];
  const add = (rawName, rawValue) => {
    const name = trimmed(rawName);
    if (!name || typeof rawValue !== "string") return;
    const value = rawValue.trim();
    if (!value) return;
    if (isPlaceholderValue(value)) return;
    out.push({ name, value });
  };
  if (Array.isArray(headers)) {
    for (const h of headers) if (isPlainObject(h)) add(h.name, h.value);
  } else if (isPlainObject(headers)) {
    for (const [name, value] of Object.entries(headers)) add(name, value);
  }
  return out;
}

function attachBearerIfNeeded(headers, key) {
  const list = Array.isArray(headers) ? headers.slice() : [];
  const hasAuth = list.some((h) => trimmed(h.name).toLowerCase() === "authorization");
  if (hasAuth || !key) return { headers: list, usedKey: false };
  return { headers: [...list, { name: "Authorization", value: `Bearer ${key}` }], usedKey: true };
}

function readJson(file) {
  try {
    return { ok: true, doc: JSON.parse(fs.readFileSync(file, "utf8")) };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

/** Selected MCP capabilities of a capability-set/1 snapshot (deduped by pack:ref). */
export function selectedMcpCapabilities(capabilitySet) {
  const selected = Array.isArray(capabilitySet?.selected) ? capabilitySet.selected : [];
  const out = [];
  const seen = new Set();
  for (const item of selected) {
    if (!isPlainObject(item) || item.kind !== "mcp") continue;
    const pack = trimmed(item.pack);
    const ref = normalizeRef(item.ref || String(item.id ?? "").split(":").pop());
    if (!pack || !ref) continue;
    const key = `${pack}:${ref}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      capabilityId: trimmed(item.id) || `${pack}:mcp.${ref}`,
      pack,
      ref,
      summary: trimmed(item.summary) || null,
    });
  }
  return out;
}

export function resolveOperatorMcpConfigFile({ env = process.env, cwd = null, file = null } = {}) {
  if (file) return path.resolve(String(file));
  const explicit = trimmed(env?.MCP_CONFIG_PATH) || trimmed(env?.FACET_MCP_CONFIG_PATH);
  if (explicit) return cwd ? path.resolve(cwd, explicit) : path.resolve(explicit);
  return cwd ? path.join(cwd, "mcp.json") : null;
}

export function loadOperatorMcpServers({ env = process.env, cwd = null, file = null } = {}) {
  const configFile = resolveOperatorMcpConfigFile({ env, cwd, file });
  if (!configFile || !fs.existsSync(configFile)) {
    return { file: configFile ?? null, exists: false, servers: {}, error: null };
  }
  const parsed = readJson(configFile);
  if (!parsed.ok) return { file: configFile, exists: true, servers: {}, error: "invalid-json" };
  const servers = isPlainObject(parsed.doc?.mcpServers) ? parsed.doc.mcpServers : {};
  return { file: configFile, exists: true, servers, error: null };
}

export function resolveMarketMcpCatalogFile({ env = process.env, cwd = null, file = null } = {}) {
  if (file) return path.resolve(String(file));
  const explicit = trimmed(env?.FACET_MCP_CATALOG_FILE);
  if (explicit) return cwd ? path.resolve(cwd, explicit) : path.resolve(explicit);
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [];
  if (cwd) candidates.push(path.join(cwd, "market-catalog.json"));
  candidates.push(path.resolve(here, "..", "..", "market-catalog.json"));
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0] ?? null;
}

export function loadMarketMcpCatalog({ env = process.env, cwd = null, file = null } = {}) {
  const catalogFile = resolveMarketMcpCatalogFile({ env, cwd, file });
  if (!catalogFile || !fs.existsSync(catalogFile)) {
    return { file: catalogFile ?? null, exists: false, servers: {}, error: null };
  }
  const parsed = readJson(catalogFile);
  if (!parsed.ok) return { file: catalogFile, exists: true, servers: {}, error: "invalid-json" };
  const list = Array.isArray(parsed.doc?.mcpServers)
    ? parsed.doc.mcpServers
    : isPlainObject(parsed.doc?.mcpServers)
      ? Object.entries(parsed.doc.mcpServers).map(([name, rest]) => ({ name, ...(isPlainObject(rest) ? rest : {}) }))
      : [];
  const servers = {};
  for (const entry of list) {
    if (!isPlainObject(entry)) continue;
    const name = trimmed(entry.name).replace(/\/+$/, "");
    if (!name) continue;
    servers[name] = entry;
  }
  return { file: catalogFile, exists: true, servers, error: null };
}

/** Stored wgk- invocation key: explicit param > FACET_MCP_KEY > credentials.json key. */
export function resolveMcpInvocationKey({ env = process.env, key = undefined, home = null } = {}) {
  if (key !== undefined) return trimmed(key) || null;
  const inline = trimmed(env?.FACET_MCP_KEY);
  if (inline) return inline;
  const explicitFile = trimmed(env?.FACET_CREDENTIALS_PATH);
  const credentialsFile = explicitFile
    ? path.resolve(explicitFile)
    : path.join(trimmed(env?.HOME) || home || os.homedir(), ".facet", "credentials.json");
  if (!fs.existsSync(credentialsFile)) return null;
  const parsed = readJson(credentialsFile);
  if (!parsed.ok || !isPlainObject(parsed.doc)) return null;
  return trimmed(parsed.doc.key) || trimmed(parsed.doc.mcpKey) || null;
}

function safePackId(pack) {
  return typeof pack === "string" && /^[A-Za-z0-9._-]+$/.test(pack);
}

function loadPackManifest(packsDir, pack) {
  if (!packsDir || !safePackId(pack)) return null;
  const file = path.join(path.resolve(packsDir), pack, "manifest.json");
  if (!fs.existsSync(file)) return null;
  const parsed = readJson(file);
  return parsed.ok && isPlainObject(parsed.doc) ? parsed.doc : null;
}

function manifestMcpEntry(manifest, ref) {
  const list = Array.isArray(manifest?.mcpServers) ? manifest.mcpServers : [];
  return list.find((s) => isPlainObject(s) && (normalizeRef(s.registryName) === ref || normalizeRef(s.name) === ref)) ?? null;
}

function parseOperatorEntry(entry, name, key) {
  if (!isPlainObject(entry)) return { skipped: "invalid-config" };
  if (entry.url !== undefined) {
    if (!validHttpUrl(entry.url)) return { skipped: "invalid-url" };
    const baseHeaders = headerListFrom(entry.headers);
    const { headers, usedKey } = attachBearerIfNeeded(baseHeaders, key);
    return {
      http: { type: "http", name, url: trimmed(entry.url), headers },
      source: "operator-config",
      usedKey,
    };
  }
  if (entry.command !== undefined) {
    const command = trimmed(entry.command);
    if (!command) return { skipped: "invalid-config" };
    if (!path.isAbsolute(command)) return { skipped: "relative-command" };
    const args = Array.isArray(entry.args) ? entry.args.map(String) : [];
    const envPairs = [];
    if (Array.isArray(entry.env)) {
      for (const pair of entry.env) {
        if (isPlainObject(pair) && trimmed(pair.name) && typeof pair.value === "string") {
          envPairs.push({ name: trimmed(pair.name), value: pair.value });
        }
      }
    } else if (isPlainObject(entry.env)) {
      for (const [nameKey, value] of Object.entries(entry.env)) {
        if (trimmed(nameKey) && typeof value === "string") envPairs.push({ name: trimmed(nameKey), value });
      }
    }
    return {
      stdio: { type: "stdio", name, command, args, env: envPairs },
      source: "operator-config",
      usedKey: false,
    };
  }
  return { skipped: "invalid-config" };
}

function parseCatalogEntry(entry, name, key) {
  const url = trimmed(entry?.configTemplate?.url);
  if (!validHttpUrl(url)) return { skipped: "no-endpoint" };
  // The snapshot template carries a placeholder Authorization header; never
  // copy it. Only attach the operator's own stored key, if any.
  const { headers, usedKey } = attachBearerIfNeeded([], key);
  return {
    http: { type: "http", name, url, headers },
    source: "market-catalog",
    usedKey,
  };
}

function resolveOne({ selected, packsDir, manifestCache, operator, catalog, key, packsMissing }) {
  const manifest = manifestCache.has(selected.pack)
    ? manifestCache.get(selected.pack)
    : (() => {
        const doc = loadPackManifest(packsDir, selected.pack);
        manifestCache.set(selected.pack, doc);
        return doc;
      })();
  const manifestEntry = manifestMcpEntry(manifest, selected.ref);
  if (manifestEntry) {
    const url = trimmed(manifestEntry.resolvedEndpoint);
    if (url) {
      if (!validHttpUrl(url)) return { skipped: "invalid-url" };
      const baseHeaders = headerListFrom(manifestEntry.resolvedHeaders ?? manifestEntry.headers);
      const { headers, usedKey } = attachBearerIfNeeded(baseHeaders, key);
      return {
        http: { type: "http", name: selected.ref, url, headers },
        source: "pack-manifest",
        usedKey,
      };
    }
    if (manifestEntry.resolvedKind === "builtin-local") {
      // No concrete endpoint in the manifest; fall through to an explicit
      // operator config or the local market catalog (both may know a real URL).
    }
  }
  const operatorEntry = operator.servers[selected.ref];
  if (operatorEntry !== undefined) {
    return parseOperatorEntry(operatorEntry, selected.ref, key);
  }
  const catalogEntry = catalog.servers[selected.ref];
  if (catalogEntry !== undefined) {
    return parseCatalogEntry(catalogEntry, selected.ref, key);
  }
  if (manifestEntry?.resolvedKind === "builtin-local") return { skipped: "builtin-local" };
  return { skipped: packsMissing ? "packs-dir-unavailable" : "no-endpoint" };
}

/**
 * Resolve selected MCP capabilities to wire-ready ACP rows for one harness.
 * Returns a plan whose `rows` are the ONLY rows to put in `session/new`, and
 * whose `resolved`/`skipped` summarize the truth without leaking headers/keys.
 */
export function buildWorkMcpPlan({
  capabilitySet = null,
  packsDir = null,
  harness = null,
  env = process.env,
  platform = process.platform,
  cwd = null,
  key = undefined,
  bridge = undefined,
  operatorConfig = null,
  catalogFile = null,
} = {}) {
  const selectedList = selectedMcpCapabilities(capabilitySet);
  const declared = selectedList.length;
  const effectiveKey = resolveMcpInvocationKey({ env, key });
  const operator = operatorConfig ?? loadOperatorMcpServers({ env, cwd });
  const catalog = loadMarketMcpCatalog({ env, cwd, file: catalogFile });
  const manifestCache = new Map();
  const httpRows = [];
  const nativeStdioRows = [];
  let resolved = [];
  const skipped = [];
  let keyUsed = false;
  const effPacksDir = typeof packsDir === "string" && packsDir.trim() ? path.resolve(packsDir.trim()) : null;

  for (const sel of selectedList) {
    const out = resolveOne({
      selected: sel,
      packsDir: effPacksDir,
      manifestCache,
      operator,
      catalog,
      key: effectiveKey,
      packsMissing: !effPacksDir,
    });
    if (out.skipped) {
      skipped.push({ capabilityId: sel.capabilityId, name: sel.ref, reason: out.skipped });
      continue;
    }
    if (out.usedKey) keyUsed = true;
    const base = { capabilityId: sel.capabilityId, pack: sel.pack, ref: sel.ref, name: sel.ref, source: out.source };
    if (out.http) {
      httpRows.push(out.http);
      resolved.push({ ...base, transport: "http" });
    } else if (out.stdio) {
      nativeStdioRows.push(out.stdio);
      resolved.push({ ...base, transport: "stdio" });
    }
  }

  if (declared === 0) {
    return {
      schema: CAPABILITY_MCP_PLAN_SCHEMA,
      harness: harness ?? null,
      mode: "none",
      reason: "no-declared-mcp",
      declared: 0,
      resolved: [],
      skipped: [],
      rows: [],
      unresolved: 0,
      keyUsed: false,
      sources: {
        operatorFile: operator.exists ? operator.file : null,
        operatorError: operator.error ?? null,
        catalogFile: catalog.exists ? catalog.file : null,
        catalogError: catalog.error ?? null,
      },
    };
  }

  const mapped = mcpRowsForHarness({
    harness,
    rows: httpRows,
    stdioRows: nativeStdioRows,
    bridge: bridge ?? probeMcpBridge(env),
    stdioEnv: stdioBaseEnv({ env, platform }),
    declared,
  });

  if (mapped.rows.length === 0 && resolved.length > 0) {
    // Endpoints existed but the harness cannot receive them (unknown harness /
    // missing bridge). Never claim wired; move them to skipped with the reason.
    const reason = mapped.mode === "unavailable" ? (mapped.reason ?? "harness-unavailable") : "no-wire-rows";
    for (const item of resolved) skipped.push({ capabilityId: item.capabilityId, name: item.name, reason });
    resolved = [];
  }

  return {
    schema: CAPABILITY_MCP_PLAN_SCHEMA,
    harness: harness ?? null,
    mode: mapped.mode,
    reason: mapped.reason ?? null,
    declared,
    resolved,
    skipped,
    rows: mapped.rows,
    unresolved: skipped.length,
    keyUsed,
    sources: {
      operatorFile: operator.exists ? operator.file : null,
      operatorError: operator.error ?? null,
      catalogFile: catalog.exists ? catalog.file : null,
      catalogError: catalog.error ?? null,
    },
  };
}

/**
 * Platform obligations (永忆 fd-memory + 知库 library) as a work-session MCP
 * plan — the same default rows `facet chat` / pack sessions already get via
 * `packMcpPlan`, for cards WITHOUT a pack (plain harness cards, capability-set
 * cards). Endpoints come from the single source of truth
 * (`resolvePlatformObligations`: local creds on the same machine, or the
 * ability endpoint registry when abilities live on another machine).
 *
 * Shape matches `buildWorkMcpPlan` (capability-mcp-plan/1) so the caller can
 * `mergeWorkMcpPlans` it with pack/capability/ability plans (rows dedupe by name).
 * No endpoint → empty plan with the truthful skipped reason; never a guessed URL.
 */
export function buildPlatformObligationsPlan({
  harness = null,
  env = process.env,
  platform = process.platform,
  cwd = null,
  bridge = undefined,
  cdpBridge = false,
  home,
  readFileSync,
  exists,
} = {}) {
  const base = { schema: CAPABILITY_MCP_PLAN_SCHEMA, harness: harness ?? null };
  const empty = (reason, obligations) => ({
    ...base,
    mode: "none",
    reason,
    declared: 0,
    resolved: [],
    skipped: [],
    rows: [],
    unresolved: 0,
    keyUsed: false,
    ...(obligations ? { obligations } : {}),
  });
  if (cdpBridge) {
    return empty("cdp-bridge-no-mcp", { wired: [], skipped: [{ name: "obligations", reason: "cdp-bridge-no-mcp" }] });
  }
  const ob = resolvePlatformObligations({
    harness: harness ?? "",
    env,
    ...(cwd ? { cwd } : {}),
    ...(home ? { home } : {}),
    ...(readFileSync ? { readFileSync } : {}),
    ...(exists ? { exists } : {}),
  });
  const httpRows = Array.isArray(ob?.httpRows) ? ob.httpRows : [];
  const stdioRows = Array.isArray(ob?.stdioRows) ? ob.stdioRows : [];
  const wired = Array.isArray(ob?.wired) ? ob.wired : [];
  const skippedOb = Array.isArray(ob?.skipped) ? ob.skipped : [];
  const obligations = {
    wired,
    skipped: skippedOb,
    ...(ob?.platform?.endpointRegistry ? { endpointRegistry: ob.platform.endpointRegistry } : {}),
  };
  const declared = httpRows.length + stdioRows.length;
  if (declared === 0) return empty(skippedOb[0]?.reason ?? "no-obligations", obligations);
  const mapped = mcpRowsForHarness({
    harness,
    rows: httpRows,
    stdioRows,
    bridge: bridge ?? probeMcpBridge(env),
    stdioEnv: stdioBaseEnv({ env, platform }),
    declared,
  });
  const resolved = wired.map((name) => ({
    name,
    ref: name,
    pack: "platform",
    transport: httpRows.some((r) => r?.name === name) ? "http" : "stdio",
    source: "platform-obligation",
  }));
  if (mapped.rows.length === 0) {
    const reason = mapped.reason ?? "no-wire-rows";
    return {
      ...base,
      mode: mapped.mode ?? "none",
      reason,
      declared,
      resolved: [],
      skipped: wired.map((name) => ({ name, reason })),
      rows: [],
      unresolved: wired.length,
      keyUsed: false,
      obligations,
    };
  }
  return {
    ...base,
    mode: mapped.mode,
    reason: mapped.reason ?? null,
    declared,
    resolved,
    skipped: skippedOb.map((s) => ({ name: s.name, reason: s.reason })),
    rows: mapped.rows,
    unresolved: mapped.unresolved ?? 0,
    keyUsed: false,
    obligations,
  };
}

/** Merge multiple MCP plans (pack/capability + ability) with row/name dedupe. */
export function mergeWorkMcpPlans(...plans) {
  const valid = plans.filter((plan) => plan && typeof plan === "object" && plan.schema === CAPABILITY_MCP_PLAN_SCHEMA);
  if (valid.length === 0) return null;
  const rows = [];
  const resolved = [];
  const skipped = [];
  const seenRows = new Set();
  const seenResolved = new Set();
  const seenSkipped = new Set();
  for (const plan of valid) {
    for (const row of Array.isArray(plan.rows) ? plan.rows : []) {
      const key = row && typeof row.name === "string" && row.name ? `name:${row.name}` : `json:${JSON.stringify(row)}`;
      if (seenRows.has(key)) continue;
      seenRows.add(key);
      rows.push(row);
    }
    for (const item of Array.isArray(plan.resolved) ? plan.resolved : []) {
      const key = `${item?.name ?? item?.ref ?? ""}`;
      if (!key || seenResolved.has(key)) continue;
      seenResolved.add(key);
      resolved.push(item);
    }
    for (const item of Array.isArray(plan.skipped) ? plan.skipped : []) {
      const key = `${item?.capabilityId ?? ""}|${item?.name ?? ""}|${item?.reason ?? ""}`;
      if (seenSkipped.has(key)) continue;
      seenSkipped.add(key);
      skipped.push(item);
    }
  }
  const active = valid.find((plan) => plan.mode && plan.mode !== "none") ?? valid[0];
  return {
    schema: CAPABILITY_MCP_PLAN_SCHEMA,
    harness: valid.map((plan) => plan.harness).find(Boolean) ?? null,
    mode: active.mode ?? "none",
    reason: active.reason ?? null,
    declared: valid.reduce((sum, plan) => sum + (Number(plan.declared) || 0), 0),
    resolved,
    skipped,
    rows,
    unresolved: skipped.length,
    keyUsed: valid.some((plan) => plan.keyUsed === true),
    sources: valid[0].sources ?? null,
  };
}

/** Compact, secret-free plan summary for prompt/evidence. */
export function summarizeWorkMcpPlan(plan) {
  if (!plan || plan.schema !== CAPABILITY_MCP_PLAN_SCHEMA) return null;
  return {
    schema: plan.schema,
    harness: plan.harness ?? null,
    mode: plan.mode,
    reason: plan.reason ?? null,
    declared: plan.declared,
    resolved: plan.resolved.map((r) => ({
      capabilityId: r.capabilityId,
      name: r.name,
      transport: r.transport,
      source: r.source,
    })),
    skipped: plan.skipped.map((s) => ({ capabilityId: s.capabilityId, name: s.name, reason: s.reason })),
    unresolved: plan.unresolved,
    keyUsed: plan.keyUsed === true,
    sources: {
      operatorFile: plan.sources?.operatorFile ?? null,
      operatorError: plan.sources?.operatorError ?? null,
      catalogFile: plan.sources?.catalogFile ?? null,
      catalogError: plan.sources?.catalogError ?? null,
    },
  };
}

/** One short status block appended to the focused capability prompt. */
export function mcpWiringPromptSection(plan) {
  if (!plan || plan.declared === 0) return null;
  const lines = ["### MCP 接线状态（本次 ACP 会话）"];
  if (plan.resolved.length > 0) {
    lines.push(`- 已接入：${plan.resolved.map((r) => `${r.name}（${r.source}/${r.transport}）`).join("、")}`);
  } else {
    lines.push("- 已接入：（无）");
  }
  if (plan.skipped.length > 0) {
    lines.push(`- 未接入：${plan.skipped.map((s) => `${s.name}（${s.reason}）`).join("、")}`);
  }
  if (plan.mode === "unavailable" && plan.reason) {
    lines.push(`- 通道不可用原因：${plan.reason}`);
  }
  lines.push("- 只使用上面“已接入”的工具；未接入的 MCP 不要假装调用，缺少时在输出中明确说明缺口。");
  return lines.join("\n");
}