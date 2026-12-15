#!/usr/bin/env node
// probe-memory-knowledge-admin — 永忆/知库管理面三态探针（memory-knowledge-admin-surface 1.3）
//
// rc: 0 = 三面全通 / 1 = 有面断（点名） / 2 = 判不出（前置缺失，不记绿）
//
// 三面：
//   1. 永忆服务面：本地 /healthz 200 + /portal 200 + /feeds 可达（401/200 都算通，5xx/连接拒绝算断）
//   2. 知库 feeds 面：fd-knowledge 源码里存在 POST /api/knowledge/feeds 路由（静态断言，
//      不依赖服务在跑——知库没有常驻本地进程）
//   3. 岗位 scope 数据：fleet-packs/tide/tide-coding-roles/memory-scopes.json 结构完整
//      （七岗位键、project 前缀 d/tide-coding-roles/、knowledgePaths 是数组）
//
// 用法：node scripts/probe-memory-knowledge-admin.mjs [--json]
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";

const ROOT = path.resolve(new URL("..", import.meta.url).pathname);
const MEMORY = process.env.FD_MEMORY_BASE || "http://127.0.0.1:49375";
// scope 数据：仓内 fleet-packs/ 优先（repo 自带拷贝），再退兄弟仓。
const SCOPES_CANDIDATES = [
  path.join(ROOT, "fleet-packs/tide/tide-coding-roles/memory-scopes.json"),
  path.resolve(process.env.FLEET_PACKS_ROOT || path.join(ROOT, "..", "fleet-packs"), "tide/tide-coding-roles/memory-scopes.json"),
];
const SCOPES = SCOPES_CANDIDATES.find((p) => existsSync(p)) ?? SCOPES_CANDIDATES[0];
const KNOWLEDGE_HTTP = path.resolve(ROOT, "..", "fd-knowledge", "src", "http", "index.js");

const asJson = process.argv.includes("--json");
const broken = [];
const unknown = [];

async function head(url, timeoutMs = 5000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctl.signal, redirect: "manual" });
    return { ok: res.status < 500, status: res.status };
  } catch (e) {
    return { ok: false, status: 0, error: e?.name === "AbortError" ? "timeout" : String(e?.cause?.code ?? e?.message ?? e) };
  } finally { clearTimeout(t); }
}

// 面 1：永忆
for (const [label, url] of [["healthz", `${MEMORY}/healthz`], ["portal", `${MEMORY}/portal`], ["feeds", `${MEMORY}/feeds`]]) {
  const r = await head(url);
  if (!r.ok) broken.push(`永忆/${label}: ${url} → ${r.status || r.error}`);
}
// 面 2：知库 feeds 路由（静态）
if (!existsSync(KNOWLEDGE_HTTP)) {
  unknown.push(`知库源码不在：${KNOWLEDGE_HTTP}（fd-knowledge 未克隆到同级目录）`);
} else {
  const src = readFileSync(KNOWLEDGE_HTTP, "utf8");
  if (!src.includes('"/api/knowledge/feeds"')) broken.push("知库/feeds: src/http/index.js 里找不到 POST /api/knowledge/feeds 路由");
}
// 面 3：岗位 scope 数据
const ROLES = ["tide-dispatch", "tide-proposer", "tide-implementer", "tide-reviewer", "tide-verifier", "tide-steward", "tide-operator"];
if (!existsSync(SCOPES)) {
  broken.push(`scope 数据缺：${SCOPES}`);
} else {
  try {
    const d = JSON.parse(readFileSync(SCOPES, "utf8"));
    const roles = d?.roles ?? {};
    for (const r of ROLES) {
      const v = roles[r];
      if (!v) { broken.push(`scope 缺岗位：${r}`); continue; }
      if (!String(v.project ?? "").startsWith("d/tide-coding-roles/")) broken.push(`scope ${r}.project 前缀不对：${v.project}`);
      if (!Array.isArray(v.knowledgePaths)) broken.push(`scope ${r}.knowledgePaths 不是数组`);
    }
  } catch (e) { broken.push(`scope 数据解析失败：${e.message}`); }
}

const rc = broken.length ? 1 : unknown.length ? 2 : 0;
if (asJson) {
  console.log(JSON.stringify({ rc, broken, unknown, faces: { memory: MEMORY, knowledge: KNOWLEDGE_HTTP, scopes: SCOPES } }, null, 2));
} else {
  console.log(`memory-knowledge-admin probe: memory=${MEMORY} knowledge=${KNOWLEDGE_HTTP} scopes=${SCOPES}`);
  for (const b of broken) console.log(`  ✗ ${b}`);
  for (const u of unknown) console.log(`  ? ${u}`);
  console.log(rc === 0 ? "✓ 三面全通" : rc === 1 ? "✗ 有面断（见上）" : "? 判不出（见上）");
}
process.exit(rc);
