// ── 岗位记忆与知识读取范围（openspec: tide-role-memory-scope 1.1）─────────────
//
// 一张数据表 + 一个纯解析函数：
//   · 表在 fleet-packs/tide/tide-coding-roles/memory-scopes.json（role → project /
//     sharedGrants / knowledgePaths），本模块不复制第二份词表；
//   · scopeForRole(role) 把「--role 短词」或「pack agent id」解析成该岗位的
//     {project, sharedGrants, knowledgePaths}；未知 role 回落全库（known:false，
//     knowledgePaths 空 = 不过滤，不是「不给资料」）；
//   · TIDE_MEMORY_SCOPE=0 → null，调用侧字节等价走现役行为（回滚开关）。
//
// 只读本地 JSON；scopeForRole 本身零 I/O（纯函数，node --test 红绿对照）。
// Run: node --test lib/memory-scope.test.mjs

import { readFileSync } from "node:fs";
import path from "node:path";

/** 数据表相对仓根的路径（runner 与测试用同一份）。 */
export const SCOPE_MAP_PATH = "fleet-packs/tide/tide-coding-roles/memory-scopes.json";

/** 回滚开关的环境变量名：置 "0" = 全部回落现役行为。 */
export const MEMORY_SCOPE_ENV_FLAG = "TIDE_MEMORY_SCOPE";

const REPO_ROOT = path.resolve(import.meta.dirname, "..");

/**
 * 读数据表。文件缺位返回 null（调用侧按「未声明作用域」处理，不炸），
 * 解析失败直接抛——一份坏 JSON 不该被静默当成「全库」。
 *
 * @param {{root?: string}} [opts]
 * @returns {null | {pack?: string, roles: Record<string, {short?: string, project: string, sharedGrants?: object[], knowledgePaths?: string[]}>}}
 */
export function loadScopeMap({ root = REPO_ROOT } = {}) {
  let raw;
  try {
    raw = readFileSync(path.join(root, SCOPE_MAP_PATH), "utf8");
  } catch {
    return null;
  }
  const doc = JSON.parse(raw);
  if (!doc || typeof doc !== "object" || !doc.roles || typeof doc.roles !== "object") {
    throw new Error(`${SCOPE_MAP_PATH}: missing "roles" object`);
  }
  return doc;
}

function normalizeRole(role) {
  const value = String(role ?? "").trim().toLowerCase();
  if (!value) return null;
  return value.startsWith("tide-") ? value : `tide-${value}`;
}

/**
 * 岗位 → 读取范围。
 *
 * @param {string} role  `--role` 短词（implementer）或 pack agent id（tide-implementer）
 * @param {{map?: object|null, env?: Record<string, string|undefined>}} [opts]
 *   map 缺省时读数据表（该次调用有 I/O）；传 map 则纯。
 * @returns {null | {
 *   role: string, known: boolean, project: string|null,
 *   sharedGrants: object[], knowledgePaths: string[],
 * }}
 *   null = TIDE_MEMORY_SCOPE=0（调用侧走现役行为）；
 *   known:false = 数据表里没有这个岗位 → 全库检索、不写共享区、无独立 project。
 */
export function scopeForRole(role, { map, env = process.env } = {}) {
  if (env?.[MEMORY_SCOPE_ENV_FLAG] === "0") return null;
  const key = normalizeRole(role);
  const doc = map === undefined ? loadScopeMap() : map;
  const entry = key ? doc?.roles?.[key] : null;
  if (!entry) {
    // Unknown role: same defaults a declared-but-minimal entry would get, so
    // the env injection is uniform and matches pre-change dispatch behavior.
    return {
      role: key, known: false, project: null, sharedGrants: [], knowledgePaths: [],
      memoryMode: "agent-work", notificationProfile: "standard", knowledgeProfile: "standard", monitoringEnabled: true,
    };
  }
  return {
    role: key,
    known: true,
    project: typeof entry.project === "string" ? entry.project : null,
    sharedGrants: Array.isArray(entry.sharedGrants) ? entry.sharedGrants : [],
    knowledgePaths: Array.isArray(entry.knowledgePaths) ? entry.knowledgePaths : [],
    // memory-plugin-system: the preset / profile selection axes. Defaults match
    // the pre-change behavior (agent-work/standard/standard/true), so a scope
    // map without them keeps dispatch byte-identical.
    memoryMode: typeof entry.memoryMode === "string" && entry.memoryMode ? entry.memoryMode : "agent-work",
    notificationProfile: typeof entry.notificationProfile === "string" && entry.notificationProfile ? entry.notificationProfile : "standard",
    knowledgeProfile: typeof entry.knowledgeProfile === "string" && entry.knowledgeProfile ? entry.knowledgeProfile : "standard",
    monitoringEnabled: entry.monitoringEnabled !== false,
  };
}

/**
 * The env a worker turn must carry so its memory stack, knowledge gate and
 * notification routing follow the role's declared preset (memory-plugin-system
 * 4.x). Pure; unknown role / TIDE_MEMORY_SCOPE=0 → {} (no injection, the
 * child's own defaults apply — byte-identical to the pre-change dispatch).
 *
 * @param {string} role
 * @param {{map?: object|null, env?: Record<string,string|undefined>}} [opts]
 * @returns {Record<string,string>}
 */
export function memoryModeEnvForRole(role, opts) {
  const scope = scopeForRole(role, opts);
  if (!scope) return {};
  return {
    FD_MEMORY_MODE: scope.memoryMode,
    FD_NOTIFICATION_PROFILE: scope.notificationProfile,
    FD_KNOWLEDGE_PROFILE: scope.knowledgeProfile,
    FD_MONITORING_ENABLED: scope.monitoringEnabled ? "1" : "0",
  };
}
