// ── Ability parity (parity/1) ───────────────────────────────────────────────
//
// 「客户感知不到差异」不是承诺，是一道闸门：同一个 ability/1 挂到不同宿主
// （客户本地 cell / 万星云端会话面）之后，五项语义必须逐字节等价：
//   digest · contract · toolSurface · promptSegment · scenarioStructure
// 传输（本机 stdio MCP / 远端 HTTP MCP）与资源（谁跑在哪）允许不同，但必须在
// 宿主的 `transport` / `enhancement[]` 里显式声明；声明缺失或声明了并未发生的
// 差异，都算漂移。
//
// 判定是阻断式的：内核版本不锁步 → blocked，不做「降级为警告」。

import { canonicalJson } from "./ability.js";

export const PARITY_SCHEMA = "parity/1";

/** 必须等价（不可协商）的五项语义。 */
export const PARITY_SEMANTIC_FIELDS = Object.freeze([
  "digest",
  "contract",
  "toolSurface",
  "promptSegment",
  "scenarioStructure",
]);

/** 允许不同的两项：传输方式、资源位置/画像。 */
export const PARITY_VARIANT_FIELDS = Object.freeze(["transport", "enhancement"]);

export const PARITY_TRANSPORTS = Object.freeze(["stdio", "http", "http-stream", "in-process"]);

function isObj(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function normScalar(v) {
  return typeof v === "string" ? v.trim().replace(/\r\n/g, "\n") : v;
}

/** 工具面规范化：按 server 名排序、工具名排序，便于逐项比对与定位差异。 */
export function normalizeToolSurface(surface) {
  const servers = Array.isArray(surface) ? surface : [];
  return servers
    .filter(isObj)
    .map((s) => ({ name: String(s.name ?? ""), tools: [...new Set((Array.isArray(s.tools) ? s.tools : []).map(String))].sort() }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** 工具面差异，逐（server, tool）定位——不做整体字符串比较。 */
export function diffToolSurfaces(a, b) {
  const sa = normalizeToolSurface(a);
  const sb = normalizeToolSurface(b);
  const mapA = new Map(sa.map((s) => [s.name, new Set(s.tools)]));
  const mapB = new Map(sb.map((s) => [s.name, new Set(s.tools)]));
  const diffs = [];
  for (const name of new Set([...mapA.keys(), ...mapB.keys()])) {
    const ta = mapA.get(name);
    const tb = mapB.get(name);
    if (!ta || !tb) {
      diffs.push({ server: name, tool: null, reason: ta ? "server-missing-in-right" : "server-missing-in-left" });
      continue;
    }
    for (const tool of ta) if (!tb.has(tool)) diffs.push({ server: name, tool, reason: "tool-missing-in-right" });
    for (const tool of tb) if (!ta.has(tool)) diffs.push({ server: name, tool, reason: "tool-missing-in-left" });
  }
  return diffs;
}

/**
 * 两项语义比较。`field` 命中 PARITY_SEMANTIC_FIELDS；toolSurface 特化到逐工具。
 */
export function compareAbilityMounts(left, right) {
  const a = isObj(left) ? left : {};
  const b = isObj(right) ? right : {};
  const diffs = [];
  for (const field of PARITY_SEMANTIC_FIELDS) {
    if (field === "toolSurface") {
      const toolDiffs = diffToolSurfaces(a.toolSurface, b.toolSurface);
      for (const d of toolDiffs) diffs.push({ field, ...d });
      continue;
    }
    const va = normScalar(a[field]);
    const vb = normScalar(b[field]);
    if (canonicalJson(va ?? null) !== canonicalJson(vb ?? null)) diffs.push({ field, reason: "value-mismatch" });
  }
  return { same: diffs.length === 0, diffs };
}

/**
 * 校验变体声明：transport 必须在枚举内；enhancement 只允许声明质量差异
 * （延迟/吞吐/并发/可用性），不允许用来声明语义差异。
 */
export function validateParityVariance(observation) {
  const errors = [];
  if (!isObj(observation)) return { ok: false, errors: [{ error: "observation must be an object", code: "PARITY_OBSERVATION_INVALID" }] };
  if (observation.transport !== undefined && !PARITY_TRANSPORTS.includes(observation.transport)) {
    errors.push({ error: `unknown transport "${observation.transport}"`, code: "PARITY_TRANSPORT_UNKNOWN" });
  }
  if (observation.enhancement !== undefined) {
    if (!Array.isArray(observation.enhancement)) {
      errors.push({ error: "enhancement must be an array", code: "PARITY_ENHANCEMENT_INVALID" });
    } else {
      for (const item of observation.enhancement) {
        if (!isObj(item) || !item.field) {
          errors.push({ error: "enhancement entry needs a field", code: "PARITY_ENHANCEMENT_INVALID" });
          continue;
        }
        if (PARITY_SEMANTIC_FIELDS.includes(item.field)) {
          errors.push({
            error: `enhancement must not claim semantic field "${item.field}"`,
            code: "PARITY_ENHANCEMENT_SEMANTIC",
            field: item.field,
          });
        }
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

/**
 * 生成 parity 报告。基线是 bundle 自带的 mount（本地已验证的那一份），逐个宿主
 * 比对；内核版本不锁步直接 blocked。
 *
 * 输入：
 *   { baseline: { kernelVersion, mount }, hosts: [{ id, kernelVersion, mount, transport, enhancement }] }
 * 输出：
 *   { schema, verdict: "parity" | "blocked", hosts: [{ id, status, diffs, transport, enhancement }], errors }
 */
export function buildParityReport({ baseline, hosts } = {}) {
  const errors = [];
  const base = isObj(baseline) ? baseline : {};
  const list = Array.isArray(hosts) ? hosts : [];
  if (!isObj(base.mount)) {
    return { schema: PARITY_SCHEMA, verdict: "blocked", hosts: [], errors: [{ error: "baseline mount missing", code: "PARITY_BASELINE_MISSING" }] };
  }

  const results = [];
  for (const host of list) {
    const h = isObj(host) ? host : {};
    const id = String(h.id ?? "unknown");
    const variance = validateParityVariance(h);
    if (!variance.ok) {
      errors.push(...variance.errors.map((e) => ({ ...e, host: id })));
      results.push({ id, status: "blocked", diffs: [], reason: "variance-declaration-invalid" });
      continue;
    }
    if (String(h.kernelVersion ?? "") !== String(base.kernelVersion ?? "")) {
      results.push({
        id,
        status: "blocked",
        diffs: [],
        reason: "kernel-version-mismatch",
        kernelVersion: { baseline: base.kernelVersion ?? null, host: h.kernelVersion ?? null },
      });
      continue;
    }
    const cmp = compareAbilityMounts(base.mount, h.mount);
    results.push({
      id,
      status: cmp.same ? "parity" : "blocked",
      diffs: cmp.diffs,
      transport: h.transport ?? null,
      enhancement: Array.isArray(h.enhancement) ? h.enhancement : [],
    });
  }

  const verdict = errors.length === 0 && results.every((r) => r.status === "parity") ? "parity" : "blocked";
  return { schema: PARITY_SCHEMA, verdict, hosts: results, errors };
}
