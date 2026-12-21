// lib/commitment-chain-store.js —— tide-commitment-chain-gate：承诺链落盘形态与硬闸入口
//
// 落盘形态（tide-commitment-chain-gate 冻结）：
//   openspec/changes/<change-id>/commitment.json   —— 一份 `tide-commitment/v0` 文档；
//   change 归档时随目录移动到 openspec/changes/archive/YYYY-MM-DD-<change-id>/。
// change 目录是事实来源：`change.id` 与 `change.specs` 可省略，读取时由目录补全
// （specs/<capability>/ → spec:<capability>）；已写明的值不被覆盖。
//
// 硬闸是 opt-in：change 目录里没有 commitment.json = 未声明 v0 链，存量 change 的
// admit 判据原样保留（loadCommitmentGate 返回 null）。声明了则 fail-closed：
// 读不出、解析失败、lint 非 ok 一律 ok:false。
//
// 本模块只读（existsSync / readdirSync / readFileSync）；不写台账、不改文件。
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { resolveOpenspecRoots } from "../scripts/tide-reconcile.mjs";
import { lintChain } from "./commitment-chain.js";

export const COMMITMENT_FILENAME = "commitment.json";
/** `mergeGateFor` 的 missing[] 里点名缺链的段名（也是 admit 人读行的缺失项）。 */
export const COMMITMENT_GATE_MISSING = "commitment-chain";

/**
 * 在 openspec 根里找某 change 的 commitment.json：先 active，再 archive（`*-<id>`）。
 * 找不到返回 null。
 */
export function findCommitmentFile(changeId, { roots = null, localRepoRoot = null } = {}) {
  if (typeof changeId !== "string" || changeId.trim() === "") return null;
  const r = roots ?? resolveOpenspecRoots({ localRepoRoot });
  for (const dir of Array.isArray(r?.active) ? r.active : []) {
    const p = path.join(dir, changeId, COMMITMENT_FILENAME);
    if (existsSync(p)) return p;
  }
  for (const dir of Array.isArray(r?.archive) ? r.archive : []) {
    let names = [];
    try {
      names = readdirSync(dir);
    } catch {
      continue;
    }
    const hit = names.find((n) => n === changeId || n.endsWith(`-${changeId}`));
    if (!hit) continue;
    const p = path.join(dir, hit, COMMITMENT_FILENAME);
    if (existsSync(p)) return p;
  }
  return null;
}

/** 目录补全：change.id / change.specs 缺省时由 change 目录给出（不覆盖已写明值）。 */
export function withChangeDefaults(doc, changeId, changeDir) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return doc;
  const cur = doc.change && typeof doc.change === "object" ? doc.change : {};
  const next = { ...cur };
  if (typeof next.id !== "string" || next.id.trim() === "") next.id = `change:${changeId}`;
  if (!Array.isArray(next.specs) || next.specs.length === 0) {
    let caps = [];
    try {
      caps = readdirSync(path.join(changeDir, "specs"), { withFileTypes: true })
        .filter((e) => e?.isDirectory?.())
        .map((e) => e.name)
        .sort();
    } catch {
      /* 没有 specs/ 目录 → 让 lintChain 判 A1 */
    }
    if (caps.length > 0) next.specs = caps.map((c) => `spec:${c}`);
  }
  return { ...doc, change: next };
}

/** 读并补全一份 commitment.json。读/解析失败会抛出（CLI 转 exit 2，硬闸转 ok:false）。 */
export function readCommitmentChain(file, changeId) {
  const raw = readFileSync(file, "utf8");
  let doc = JSON.parse(raw);
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) {
    throw new Error("链文档必须是 JSON 对象");
  }
  doc = withChangeDefaults(doc, changeId, path.dirname(file));
  return doc;
}

/**
 * 硬闸入口（`tide admit` / `tide-inspect` 用；结果原样交给 `mergeGateFor({commitment})`）。
 *   - 没声明 commitment.json → null（未声明 = 存量判据不变）；
 *   - 声明了 → { declared: true, file, ok, missing, violations, error? }。
 * 任何读/解析失败都 fail-closed 成 ok:false（error 说明原因）。
 */
export function loadCommitmentGate(changeId, opts = {}) {
  let file = null;
  try {
    file = findCommitmentFile(changeId, opts);
  } catch {
    /* 根扫描失败不是「声明了链」的证据：不因此拦下存量 change */
    return null;
  }
  if (!file) return null;
  try {
    const doc = readCommitmentChain(file, changeId);
    const lint = lintChain(doc);
    return { declared: true, file, ...lint };
  } catch (err) {
    return {
      declared: true,
      file,
      ok: false,
      missing: [],
      violations: [],
      error: String(err?.message ?? err),
    };
  }
}