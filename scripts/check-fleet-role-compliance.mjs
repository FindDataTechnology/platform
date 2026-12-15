#!/usr/bin/env node
// ── check-fleet-role-compliance: 舰队岗位合规审计（三要素 + cast 对拍 + ratchet）──
//
// WHY (2026-12-16, fleet-role-compliance-audit 1.2):
// 用户 goal「检查智能体岗位是否符合最新规范、确保每个岗位有独立的工具/记忆/人格」。
// 盘面：37 团队 / 91 成员 / 115 岗位，审计维度三条：
//   ① cast 一致：template.json（手写真源）与 manifest.json（派生件）逐字段相等；
//   ② 人格独立：每个 member 的 persona 非空且 ≥100 字符；
//   ③ 工具独立：fleet 有顶层 mcpServers，或成员 target 指向被引用的 roles pack（拆分合法）；
//   ④ 记忆声明：成员有 memory 段或 fleet 级 memory 段（字段值由 tide-role-memory-scope 定稿，
//      本闸只判「有声明」）。
// 三态退出：0=全绿或仅 baseline 内债；1=baseline 外违规（逐条点名）；2=判不出。
// ratchet：scripts/fleet-role-compliance-baseline.json（只减不增）。
//
// 用法: node scripts/check-fleet-role-compliance.mjs [--fleet-root <dir>] [--json]
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
const asJson = args.includes("--json");
const rootIdx = args.indexOf("--fleet-root");
const FLEET_ROOT = rootIdx >= 0 && args[rootIdx + 1]
  ? path.resolve(args[rootIdx + 1])
  : path.join(os.homedir(), "finddata", "fleet-packs");
const BASELINE = path.join(path.dirname(new URL(import.meta.url).pathname), "fleet-role-compliance-baseline.json");
const PERSONA_MIN = 100;

if (!existsSync(FLEET_ROOT)) {
  console.error(`check-fleet-role-compliance: fleet root missing: ${FLEET_ROOT} — cannot judge`);
  process.exit(2);
}

const fleets = [];
for (const area of readdirSync(FLEET_ROOT)) {
  const areaDir = path.join(FLEET_ROOT, area);
  let entries;
  try { entries = readdirSync(areaDir, { withFileTypes: true }); } catch { continue; }
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const dir = path.join(areaDir, e.name);
    if (existsSync(path.join(dir, "template.json"))) fleets.push({ rel: `${area}/${e.name}`, dir });
  }
}
if (!fleets.length) {
  console.error(`check-fleet-role-compliance: no template.json under ${FLEET_ROOT} — cannot judge`);
  process.exit(2);
}

function castCheck(rel) {
  try {
    execFileSync("python3", [path.join(FLEET_ROOT, "tooling", "cast_fleet_template.py"), rel, "--check"], {
      cwd: FLEET_ROOT, encoding: "utf8", timeout: 120_000, stdio: "pipe",
    });
    return { ok: true };
  } catch (err) {
    const out = `${err?.stdout ?? ""}${err?.stderr ?? ""}`.trim().split("\n").filter(Boolean).pop() ?? "cast check failed";
    return { ok: false, detail: out.slice(0, 140) };
  }
}

const findings = [];
for (const { rel, dir } of fleets) {
  const hasManifest = existsSync(path.join(dir, "manifest.json"));
  if (!hasManifest) {
    findings.push({ fleet: rel, code: "NO_MANIFEST", detail: "template 存在但无 manifest（从不派生 = 无法上架）" });
    continue;
  }
  const cast = castCheck(rel);
  if (!cast.ok) findings.push({ fleet: rel, code: "CAST_DRIFT", detail: cast.detail });

  let tpl;
  try { tpl = JSON.parse(readFileSync(path.join(dir, "template.json"), "utf8")); }
  catch { findings.push({ fleet: rel, code: "TEMPLATE_UNREADABLE", detail: "template.json 解析失败" }); continue; }

  let man = {};
  try { man = JSON.parse(readFileSync(path.join(dir, "manifest.json"), "utf8")); } catch { /* handled above */ }
  const members = (tpl.fleet?.members ?? []);
  const agentById = new Map((tpl.agents ?? []).map((a) => [a.id, a]));
  const fleetHasMcp = (tpl.mcpServers ?? []).length > 0 || (man.mcpServers ?? []).length > 0;
  const fleetHasMemory = Boolean(tpl.memory) || Boolean(man.memory);
  // Resolve {{PACK_ID:slug}} to the sibling roles pack's template (persona lives there).
  const rolePacks = new Map();
  for (const area of readdirSync(FLEET_ROOT)) {
    const slugDir = path.join(FLEET_ROOT, area);
    let subs;
    try { subs = readdirSync(slugDir, { withFileTypes: true }); } catch { continue; }
    for (const sub of subs) {
      if (!sub.isDirectory()) continue;
      const tp = path.join(slugDir, sub.name, "template.json");
      if (!existsSync(tp)) continue;
      try { rolePacks.set(`${area}/${sub.name}`, JSON.parse(readFileSync(tp, "utf8"))); } catch { /* skip */ }
    }
  }
  const agentInRolePack = (packIdRaw, preset) => {
    const m = /\{\{PACK_ID:([^}]+)\}\}/.exec(String(packIdRaw ?? ""));
    const slug = m ? m[1].trim() : null;
    if (!slug) return null;
    for (const [key, t] of rolePacks) {
      if (key.endsWith(`/${slug}`)) {
        return (t.agents ?? []).find((a) => a.id === preset) ?? null;
      }
    }
    return null;
  };
  for (const m of members) {
    const preset = m.target?.presetId;
    const agent = agentById.get(preset) ?? agentInRolePack(m.target?.packId, preset);
    const persona = agent?.persona ?? m.persona ?? "";
    if (persona.length < PERSONA_MIN) {
      findings.push({ fleet: rel, member: m.ref, code: "PERSONA_SHORT", detail: `persona ${persona.length}c < ${PERSONA_MIN}` });
    }
    const crossPack = Boolean(agentInRolePack(m.target?.packId, preset));
    if (!fleetHasMcp && !crossPack) {
      findings.push({ fleet: rel, member: m.ref, code: "TOOLS_UNRESOLVED", detail: "fleet 无 mcpServers 且成员非跨包 preset" });
    }
    const memberMemory = m.memory;
    if (!fleetHasMemory && memberMemory === undefined) {
      findings.push({ fleet: rel, member: m.ref, code: "MEMORY_UNDECLARED", detail: "无 memory 段也无显式 memory:null" });
    }
  }
}

const isDefaultRoot = FLEET_ROOT === path.join(os.homedir(), "finddata", "fleet-packs");
let baseline = { entries: {} };
if (isDefaultRoot) {
  try { baseline = JSON.parse(readFileSync(BASELINE, "utf8")); } catch { /* absent = empty baseline */ }
}
const baselineKeys = new Set(Object.keys(baseline.entries ?? {}));
const keyOf = (f) => `${f.fleet}::${f.member ?? "-"}::${f.code}`;
const unlisted = findings.filter((f) => !baselineKeys.has(keyOf(f)));
const stale = [...baselineKeys].filter((k) => !findings.some((f) => keyOf(f) === k));

const report = {
  schema: "fleet-role-compliance/v1",
  at: new Date().toISOString(),
  fleetRoot: FLEET_ROOT,
  fleets: fleets.length,
  findings,
  summary: { total: findings.length, unlisted: unlisted.length, stale: stale.length },
};

if (asJson) console.log(JSON.stringify(report, null, 2));
else {
  console.log(`fleet-role-compliance: ${fleets.length} fleets, ${findings.length} finding(s) (unlisted ${unlisted.length}, stale ${stale.length})`);
  for (const f of unlisted) console.error(`  ✗ ${f.fleet}${f.member ? `/${f.member}` : ""} [${f.code}] ${f.detail}`);
  for (const s of stale) console.error(`  ⚠ baseline 陈旧（已无此红，删条目）: ${s}`);
}
process.exit(unlisted.length || stale.length ? 1 : 0);
