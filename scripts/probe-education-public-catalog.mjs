#!/usr/bin/env node
// 只读公开面探针：按 MCP streamable-http 协议匿名调用
// https://qicai.finddatatech.cloud/api/mcp（Caddy 改写 /public/mcp），
// 记录 initialize / tools/list / 3 只读工具（edu_overview / edu_search / edu_item_detail）
// 与首页的实际响应，产出带时间的原始回执 JSON（不落任何凭据与完整会话 id）。
//
// 用法：node scripts/probe-education-public-catalog.mjs [--out <path>]
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";

const ENDPOINT = "https://qicai.finddatatech.cloud/api/mcp";
const HOME = "https://qicai.finddatatech.cloud/";
const outIdx = process.argv.indexOf("--out");
const outPath = outIdx >= 0 ? process.argv[outIdx + 1] : null;

const sha256 = (s) => createHash("sha256").update(String(s)).digest("hex");
const nowIso = () => new Date(Date.now() + 8 * 3600 * 1000).toISOString().replace("Z", "+08:00");

async function postJson(method, params, sid, id) {
  const body = JSON.stringify({ jsonrpc: "2.0", id, method, params: params ?? {} });
  const headers = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
  };
  if (sid) headers["mcp-session-id"] = sid;
  const t0 = performance.now();
  const res = await fetch(ENDPOINT, { method: "POST", headers, body, signal: AbortSignal.timeout(40_000) });
  const text = await res.text();
  const ms = Math.round(performance.now() - t0);
  const h = {};
  for (const k of ["content-type", "mcp-session-id", "via", "cache-control", "access-control-allow-origin", "access-control-expose-headers"]) {
    const v = res.headers.get(k);
    if (v !== null) h[k] = v;
  }
  return { status: res.status, ms, headers: h, text };
}

function parseSse(text) {
  const out = [];
  for (const line of text.split("\n")) {
    if (line.startsWith("data:")) out.push(JSON.parse(line.slice(5).trim()));
  }
  if (out.length === 0 && text.trim()) out.push(JSON.parse(text));
  return out;
}

function toolEnvelope(msg) {
  const r = msg?.result ?? {};
  const txt = r.content?.[0]?.text ?? "";
  let parsed = null;
  try { parsed = JSON.parse(txt); } catch { /* keep raw */ }
  return {
    isError: r.isError === true,
    status: parsed?.status ?? null,
    envelope: parsed,
    structuredContent: r.structuredContent ?? null,
  };
}

const result = {
  schema: "education-public-catalog-probe/v1",
  captured_at: nowIso(),
  endpoint: ENDPOINT,
  homepage_url: HOME,
  accept_header: "application/json, text/event-stream",
};

// ── 1. initialize（匿名，Accept 同带 json + sse） ──
const init = await postJson("initialize", {
  protocolVersion: "2025-03-26",
  capabilities: {},
  clientInfo: { name: "pkt012-public-catalog-probe", version: "1" },
}, null, 1);
if (init.status !== 200) throw new Error(`initialize status=${init.status}: ${init.text.slice(0, 300)}`);
const sid = init.headers["mcp-session-id"];
if (!sid) throw new Error("initialize 响应缺 Mcp-Session-Id");
const initMsg = parseSse(init.text)[0];
result.initialize = {
  http_status: init.status,
  elapsed_ms: init.ms,
  headers: {
    "content-type": init.headers["content-type"],
    "mcp-session-id-present": true,
    "mcp-session-id-len": sid.length,
    "mcp-session-id-hex": /^[0-9a-f]+$/i.test(sid),
    "mcp-session-id-sha256": sha256(sid),
    via: init.headers.via ?? null,
    "cache-control": init.headers["cache-control"] ?? null,
  },
  response: initMsg?.result ?? null,
};

const note = await postJson("notifications/initialized", undefined, sid, undefined);
result.notifications_initialized = { http_status: note.status };

// ── 2. tools/list ──
const tl = await postJson("tools/list", {}, sid, 2);
const tlMsg = parseSse(tl.text)[0];
const tools = (tlMsg?.result?.tools ?? []).map((t) => ({
  name: t.name,
  description: (t.description ?? "").slice(0, 120),
}));
result.tools_list = { http_status: tl.status, elapsed_ms: tl.ms, isError: tlMsg?.result?.isError === true, tools };

// ── 3. 三只读工具匿名真调（同一会话） ──
const ov = await postJson("tools/call", { name: "edu_overview", arguments: {} }, sid, 3);
const ovEnv = toolEnvelope(parseSse(ov.text)[0]);
result.edu_overview = { http_status: ov.status, elapsed_ms: ov.ms, ...ovEnv };

const search = await postJson("tools/call", { name: "edu_search", arguments: { query: "calculus", limit: 2 } }, sid, 4);
const searchEnv = toolEnvelope(parseSse(search.text)[0]);
result.edu_search = { http_status: search.status, elapsed_ms: search.ms, arguments: { query: "calculus", limit: 2 }, ...searchEnv };

const firstId = searchEnv.envelope?.items?.[0]?.resource_id;
if (!firstId) throw new Error(`edu_search 未返回条目：${search.text.slice(0, 300)}`);
const detail = await postJson("tools/call", { name: "edu_item_detail", arguments: { resource_id: firstId } }, sid, 5);
const detailEnv = toolEnvelope(parseSse(detail.text)[0]);
result.edu_item_detail = { http_status: detail.status, elapsed_ms: detail.ms, arguments: { resource_id: firstId }, ...detailEnv };

// ── 4. 初始化稳定性（多次匿名 POST initialize） ──
const stability = [];
for (let i = 0; i < 4; i++) {
  const r = await postJson("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "pkt012-public-catalog-probe", version: "1" },
  }, null, 100 + i);
  stability.push({
    http_status: r.status,
    elapsed_ms: r.ms,
    session_id_present: Boolean(r.headers["mcp-session-id"]),
  });
}
result.initialize_stability = stability;

// ── 5. 首页（公开静态页 + Astro 打包的 hoisted 脚本） ──
const homeT0 = performance.now();
const homeRes = await fetch(HOME, { signal: AbortSignal.timeout(30_000) });
const homeHtml = await homeRes.text();
const scriptSrc = (homeHtml.match(/src="(\/_astro\/[^"]+\.js)"/) ?? [])[1] ?? null;
let bundle = "";
let bundleStatus = null;
let bundleBytes = 0;
if (scriptSrc) {
  const bRes = await fetch(new URL(scriptSrc, HOME), { signal: AbortSignal.timeout(30_000) });
  bundleStatus = bRes.status;
  bundle = await bRes.text();
  bundleBytes = Buffer.byteLength(bundle, "utf8");
}
const combined = `${homeHtml}\n${bundle}`;
result.homepage = {
  http_status: homeRes.status,
  elapsed_ms: Math.round(performance.now() - homeT0),
  bytes: Buffer.byteLength(homeHtml, "utf8"),
  script_src: scriptSrc,
  script_http_status: bundleStatus,
  script_bytes: bundleBytes,
  has_mcp_endpoint: combined.includes("https://qicai.finddatatech.cloud/api/mcp"),
  has_edu_search_call: bundle.includes('callTool("edu_search"'),
  has_edu_overview_call: bundle.includes('callTool("edu_overview"'),
  mentions_edu_item_detail: combined.includes("edu_item_detail"),
  mentions_license_layer: combined.includes("license_layer"),
};

const sample = await postJson("tools/call", { name: "edu_search", arguments: { query: "Democracy and Education", limit: 1 } }, sid, 6);
const sampleEnv = toolEnvelope(parseSse(sample.text)[0]);
result.homepage_sample_query = {
  query: "Democracy and Education",
  http_status: sample.status,
  elapsed_ms: sample.ms,
  status: sampleEnv.status,
  item_count: Array.isArray(sampleEnv.envelope?.items) ? sampleEnv.envelope.items.length : 0,
};

if (outPath) writeFileSync(outPath, JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result, null, 2));