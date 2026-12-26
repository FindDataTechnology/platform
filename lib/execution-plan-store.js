// ── AI 执行计划本地存储（JSON，与 goal-loop/attestation 同风格）────────────────
//
// 目录：FACET_EXECUTION_PLANS_DIR 或 ~/.facet/execution-plans
// 文件：<planId>.json，内容：
//   { schema: "execution-plan-record/1", plan, applied, createdAt, updatedAt }
// applied 是 Tide 物化结果（waveId/taskIds/mergeTaskId/repo/baseSha/branch）。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeExecutionPlan } from "./execution-plan.js";

export const EXECUTION_PLAN_RECORD_SCHEMA = "execution-plan-record/1";

export function executionPlanStoreDir(override = null) {
  return path.resolve(override || process.env.FACET_EXECUTION_PLANS_DIR || path.join(os.homedir(), ".facet", "execution-plans"));
}

export function executionPlanStorePath(planId, { dir = null } = {}) {
  const id = String(planId ?? "").trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) {
    throw Object.assign(new Error(`非法 planId：${planId}`), { code: "PLAN_ID_INVALID" });
  }
  return path.join(executionPlanStoreDir(dir), `${id}.json`);
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  fs.renameSync(tmp, file);
}

/**
 * Persist a validated execution plan. Existing applied state is preserved
 * unless `applied` is explicitly passed (null clears it).
 */
export function saveExecutionPlan(rawPlan, { dir = null, applied, now = Date.now() } = {}) {
  const plan = normalizeExecutionPlan(rawPlan, { now });
  const file = executionPlanStorePath(plan.planId, { dir });
  let existing = null;
  try {
    existing = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch { /* new */ }
  const record = {
    schema: EXECUTION_PLAN_RECORD_SCHEMA,
    plan,
    applied: applied !== undefined ? applied : (existing?.applied ?? null),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  writeJsonAtomic(file, record);
  return record;
}

export function readExecutionPlanRecord(planId, { dir = null } = {}) {
  const file = executionPlanStorePath(planId, { dir });
  let text;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e?.code === "ENOENT") return null;
    throw e;
  }
  let record;
  try {
    record = JSON.parse(text);
  } catch (e) {
    throw Object.assign(new Error(`执行计划记录损坏：${planId} (${e?.message || e})`), { code: "PLAN_RECORD_CORRUPT" });
  }
  if (!record || record.schema !== EXECUTION_PLAN_RECORD_SCHEMA || !record.plan) {
    throw Object.assign(new Error(`执行计划记录格式非法：${planId}`), { code: "PLAN_RECORD_CORRUPT" });
  }
  return record;
}

export function updateExecutionPlanApplied(planId, applied, { dir = null, now = Date.now() } = {}) {
  const record = readExecutionPlanRecord(planId, { dir });
  if (!record) throw Object.assign(new Error(`执行计划不存在：${planId}`), { code: "PLAN_NOT_FOUND" });
  const next = {
    ...record,
    plan: { ...record.plan, updatedAt: now },
    applied,
    updatedAt: now,
  };
  writeJsonAtomic(executionPlanStorePath(planId, { dir }), next);
  return next;
}

export function listExecutionPlanRecords({ dir = null } = {}) {
  const base = executionPlanStoreDir(dir);
  let entries;
  try {
    entries = fs.readdirSync(base, { withFileTypes: true });
  } catch (e) {
    if (e?.code === "ENOENT") return [];
    throw e;
  }
  const out = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const id = entry.name.slice(0, -5);
    try {
      const record = readExecutionPlanRecord(id, { dir: base });
      if (record) out.push(record);
    } catch { /* skip corrupt/foreign files in list; show reports them explicitly */ }
  }
  out.sort((a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0));
  return out;
}

export default {
  EXECUTION_PLAN_RECORD_SCHEMA,
  executionPlanStoreDir,
  executionPlanStorePath,
  saveExecutionPlan,
  readExecutionPlanRecord,
  updateExecutionPlanApplied,
  listExecutionPlanRecords,
};