#!/usr/bin/env node
// tide role — 与特定岗位对话（openspec: tide-skill-suite S1，card 1.1）
//
// 用户 2026-12-14：「现在没有一个机制能够直接和特定的岗位对话」——tide-ask 只能对
// 跑过的 taskId resume，没有「选一个岗位，开一个带该岗位 persona 的会话」的入口。
//
//   tide role list [--json]                    岗位表：角色 / harness+model / 工具面
//   tide role open <role> [--change <id>]      开带岗位 persona 的会话（facet chat
//        [--harness h] [--model m] [--pack dir] [--cwd dir] [--json] [--timeout ms]
//                                              --pack --agent）；--change 时把该
//                                              change 的 tasks.yaml 计划与台账 gate
//                                              状态注入开场 prompt，并写 role_sessions
//   tide role chat <role> "text"               续聊该岗位最近会话（facet chat --resume）
//        [--harness h] [--model m] [--cwd dir] [--json] [--timeout ms]
//
// 也可直接跑 `node scripts/tide-role.mjs list`（验证岗的 live 判据打的就是这条）。
//
// 会话落在 tide 台账同一个 db 的 `role_sessions` 表（role/change/sessionId/turns），
// 表由本模块自建：卡的白名单只有 scripts/*，不动 lib/wave-ledger.js 的 DDL。
//
// 负例口径（spec「未知岗位拒收」）：未知 role 退出非零并列出合法岗位集，绝不静默起
// 一个无 persona 的裸会话；岗位 pack 不在本机、facet 不可用都给可行动错误。
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isScriptEntry } from "./lib/entrypoint.mjs";
import Database from "better-sqlite3";
import { load as loadYaml } from "js-yaml";

import { loadHarnessConfig, resolveHarness, resolveHarnessModel } from "../facet/cli/harness-config.mjs";
import { PREF_ROLES, ROLE_PACK_REF, rolePreferenceFor } from "./lib/role-preference.mjs";
import { isPgBackend, pgSyncDb } from "../lib/tide-sync-db.js";

export { ROLE_PACK_REF };
import { facetChatArgs, flagValue, hasFlag } from "./tide.mjs";

const SELF_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(SELF_DIR, "..");

/**
 * role → pack agent id。与 tide-run-backlog 的 ROLE_AGENTS 同表；那边在模块层
 * 解析 argv，import 会执行它的顶层代码，所以这里不能 import——测试用 pack
 * manifest 对拍而不是靠记忆（两份表漂了会红）。
 */
export const ROLE_AGENT_IDS = Object.freeze({
  implementer: "tide-implementer",
  verifier: "tide-verifier",
  reviewer: "tide-reviewer",
  steward: "tide-steward",
  dispatcher: "tide-dispatch",
  proposer: "tide-proposer",
  planner: "tide-planner",
});

/** 六岗 pack 的本地检出落点：只作 `--pack` 显式覆盖时的缺省候选与诊断提示；
 * 默认来源是 facet 市场包 ROLE_PACK_REF（岗位能力属 facet，tide 只是调用方）。 */
export function defaultRolePackDir() {
  return path.resolve(SELF_DIR, "..", "..", "fleet-packs", "tide", "tide-coding-roles");
}

/** `--pack` 值是否本机路径：路径要过 existsSync 闸，市场包 id 交给 facet 解析。 */
export function isLocalPackRef(ref) {
  const s = String(ref ?? "");
  return path.isAbsolute(s) || s.startsWith("./") || s.startsWith("../") || s.includes(path.sep);
}

const isFlag = (a) => String(a ?? "").startsWith("--");

/** 合法岗位集（报错时点名用）。 */
export const ROLE_NAMES = Object.freeze([...PREF_ROLES]);

/** 规范化 + 校验 role；未知返回 {ok:false, legal}——调用方据此报错，不猜。 */
export function resolveRoleTarget(role) {
  const key = String(role ?? "").trim();
  const normalized = ROLE_AGENT_IDS[key] ? key : null;
  if (!normalized) {
    return {
      ok: false,
      code: "unknown_role",
      legal: ROLE_NAMES,
      message: `未知岗位「${role ?? ""}」——合法岗位：${ROLE_NAMES.join(" | ")}`,
    };
  }
  return { ok: true, role: normalized, agentId: ROLE_AGENT_IDS[normalized] };
}

/** pack manifest 的 agents（读不到 = null，调用方如实说「pack 不可读」）。 */
export function readPackAgents(packDir) {
  try {
    const doc = JSON.parse(readFileSync(path.join(packDir, "manifest.json"), "utf8"));
    return Array.isArray(doc?.agents) ? doc.agents : null;
  } catch {
    return null;
  }
}

const toolsOf = (agent) => {
  const mcp = agent?.resources?.mcpTools;
  if (!mcp || typeof mcp !== "object") return [];
  return Object.entries(mcp).flatMap(([server, names]) => (Array.isArray(names) ? names.map((n) => `${server}:${n}`) : []));
};

/**
 * 岗位表（list 的唯一渲染源）。config = harness.json 全文（读 rolePrefs）；
 * packAgents = pack manifest 的 agents（null = pack 不在本机）。
 */
export function roleTableRows({ config = null, packAgents = null } = {}) {
  const byId = new Map((packAgents ?? []).map((a) => [a?.id, a]));
  return ROLE_NAMES.map((role) => {
    const pref = rolePreferenceFor({ role, config });
    const agentId = ROLE_AGENT_IDS[role];
    const agent = byId.get(agentId) ?? null;
    return {
      role,
      agent: agentId,
      name: agent?.name ?? null,
      harness: pref.harness,
      model: pref.model,
      via: pref.via,
      inPack: packAgents ? Boolean(agent) : null,
      tools: agent ? toolsOf(agent) : [],
    };
  });
}

/**
 * 一次 role 回合的落点决策（纯）：role 合法性 → 岗位 pack → harness/model。
 * harness 层次与 dispatch 同序：显式 --harness > rolePrefs > pack/agent/默认；
 * model 只在「它属于最终 harness」时才跟随岗位偏好（12-13：fable 发给 doubao
 * 一秒钟死）。
 */
export function resolveRoleLaunch({
  role,
  config = null,
  packDir = defaultRolePackDir(),
  explicitHarness = null,
  explicitModel = null,
  packAgents = null,
} = {}) {
  const target = resolveRoleTarget(role);
  if (!target.ok) return target;
  const pref = rolePreferenceFor({ role: target.role, config });
  const resolved = resolveHarness({ packId: packDir, agentId: target.agentId, explicit: explicitHarness ?? pref.harness, config });
  const harness = resolved.name;
  const model =
    explicitModel ??
    (pref.model && harness === pref.harness ? pref.model : null) ??
    resolveHarnessModel({ name: harness, config }).model ??
    null;
  const inPack = packAgents ? packAgents.some((a) => a?.id === target.agentId) : null;
  if (inPack === false) {
    return {
      ok: false,
      code: "agent_not_in_pack",
      legal: ROLE_NAMES,
      message: `岗位 pack（${packDir}）里没有 agent「${target.agentId}」——该岗尚未铸进包；用 --pack 指定包含它的包目录`,
    };
  }
  return { ok: true, role: target.role, agentId: target.agentId, packRef: packDir, harness, model, harnessOrigin: resolved.origin };
}

/** tasks.yaml 计划的一段摘要（每卡一行），给开场 prompt。 */
export function tasksPlanSummary(doc) {
  const tasks = Array.isArray(doc?.tasks) ? doc.tasks : [];
  if (!tasks.length) return "（无 tasks 数组 / 空计划）";
  return tasks
    .map((t) => {
      const needs = Array.isArray(t?.needs) && t.needs.length ? ` needs=${t.needs.join(",")}` : "";
      const acceptance = Array.isArray(t?.acceptance) ? t.acceptance.map((a) => a?.id ?? "?").join(",") : "";
      return `- ${t?.id ?? "?"} ${t?.kind ?? "implement"} ${t?.role ?? "-"}${needs}${acceptance ? ` 验收=${acceptance}` : ""}`;
    })
    .join("\n");
}

/** 台账行（task_ledger）→ gate 摘要，每卡一行。读不到行就如实说「未派发」。 */
export function changeGateSummary(rows = []) {
  if (!Array.isArray(rows) || rows.length === 0) return "（台账无该 change 的任务行——尚未派发）";
  return rows
    .map((r) => {
      let gate = r?.gate;
      if (typeof gate === "string") {
        try { gate = JSON.parse(gate); } catch { gate = null; }
      }
      return `- ${r?.task_id ?? "?"} ${r?.kind ?? "?"} ${r?.status ?? "?"} gate=${gate?.verdict ?? "未判"}`;
    })
    .join("\n");
}

/** 开场 prompt：persona 由 facet 经 --pack/--agent 注入，这里负责岗位身份 + change 上下文。 */
// 证据链（CI 原始材料→受管映射→verify-evidence-bundle）落到会被这三个岗位
// 在 `tide role open` 对话里直接复述的硬约束；完整流程在岗位 pack 的
// `tide-ci-evidence-mapping` 技能与 docs/verify-evidence-bundle.md。
const ROLE_EVIDENCE_DUTY = Object.freeze({
  verifier: "CI 只产原始材料：先 tide-import-raw-evidence 导入 raw，再用 tide-map-evidence --init-map 在 openspec/changes/<change>/notes/verify-evidence-map.json 建受管映射；人工确认语义/evidenceMode/客户可见性并把 DRAFT（verdict=blocked）改成 pass，--check 后映射成 verify-evidence-bundle；不伪造 ciRunId，不把 mock/mixed 标成 real，不手改已落盘的 verify-evidence/ 快照。",
  reviewer: "审 CI 证据时只读核对 notes/verify-evidence-map.json 与 notes/verify-evidence/*（bundle/import-receipt/mapping-spec/mapping-resolution）：DRAFT 或 verdict=blocked、映射无效、缺解析/导入快照、provenance 对不上、客户视图超出证据（mock 冒充真实）都必须判 BLOCK 并点名文件。",
  steward: "合并前确认 change 的受管映射与 verify-evidence/ 来源快照完整且未被手改，gate 的 verify-evidence-bundle 为 pass；缺失/草稿/映射无效是 BLOCKED(no-admit)，不在合并回合手改快照或绕过 gate。",
});

export function buildRolePrompt({ role, agentId, changeId = null, planText = null, gateText = null, message = null } = {}) {
  const lines = [
    `你现在是潮汐开发舰队的 ${role} 岗（pack agent: ${agentId}）。这是一次岗位对话，不是派发回合：先读懂上下文，再回答。`,
  ];
  if (ROLE_EVIDENCE_DUTY[role]) lines.push("", `# 证据链职责`, ROLE_EVIDENCE_DUTY[role]);
  if (changeId) {
    lines.push("", `# change 上下文：${changeId}`, "## 计划（tasks.yaml / tasks.md）", planText || "（缺失）", "## gate 状态（台账）", gateText || "（未判）");
    lines.push("", "# 开场要求", "用一两句话复述：①你的岗位职责与硬约束；②该 change 的计划要点与 gate 现状。然后等我提问。");
  } else {
    lines.push("", "# 开场要求", "用一两句话复述你的岗位职责与硬约束，然后等我提问。");
  }
  if (message) lines.push("", "# 我的问题", String(message));
  return lines.join("\n");
}

// ── role_sessions（tide db 里的会话台账）────────────────────────────────────
// 表由本模块自建，db 用 tide 的那个文件，看板随后可读。

export const ROLE_SESSIONS_DDL = `CREATE TABLE IF NOT EXISTS role_sessions (
  session_id TEXT PRIMARY KEY,
  role TEXT NOT NULL,
  change_id TEXT,
  pack TEXT,
  harness TEXT,
  model TEXT,
  cwd TEXT,
  turns INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
)`;

export function ensureRoleSessions(db) {
  db.exec(ROLE_SESSIONS_DDL);
  return db;
}

/** 新会话落一行（同 session 再写 = turns+1，幂等 upsert）。 */
export function recordRoleSession(db, { sessionId, role, changeId = null, pack = null, harness = null, model = null, cwd = null, now = Date.now() }) {
  if (!sessionId) throw new Error("recordRoleSession: sessionId is required");
  ensureRoleSessions(db);
  db.prepare(
    `INSERT INTO role_sessions (session_id, role, change_id, pack, harness, model, cwd, turns, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
     ON CONFLICT(session_id) DO UPDATE SET turns = role_sessions.turns + 1, updated_at = excluded.updated_at,
       change_id = COALESCE(excluded.change_id, role_sessions.change_id)`,
  ).run(sessionId, role, changeId, pack, harness, model, cwd, now, now);
  return db.prepare("SELECT * FROM role_sessions WHERE session_id = ?").get(sessionId);
}

/** 该岗位最近一次会话（chat 的 resume 目标）。 */
export function latestRoleSession(db, role) {
  ensureRoleSessions(db);
  return db.prepare("SELECT * FROM role_sessions WHERE role = ? ORDER BY updated_at DESC, session_id DESC LIMIT 1").get(role) ?? null;
}

export function bumpRoleTurns(db, sessionId, now = Date.now()) {
  ensureRoleSessions(db);
  db.prepare("UPDATE role_sessions SET turns = turns + 1, updated_at = ? WHERE session_id = ?").run(now, sessionId);
}

// ── IO 层 ──────────────────────────────────────────────────────────────────

function roleDbPath(argv, env) {
  const p = flagValue(argv, "db", env.TIDE_DB || path.join(homedir(), ".facet", "tide.db"));
  return path.resolve(p);
}

/** 打开台账；读面用 fileMustExist，写面才建文件与目录。打不开返回 null，由调用方如实说。 */
function openRoleDb(dbPath, { create = false } = {}) {
  // PG 优先（2026-12-19 直连面迁移）：PG 是台账后端时 role_sessions 也走 PG
  // （PgSyncDatabase 与 better-sqlite3 同接口，prepare().get/all/run 不变）。
  if (isPgBackend()) {
    try { return ensureRoleSessions(pgSyncDb()); } catch { return null; }
  }
  try {
    if (!create && !existsSync(dbPath)) return null;
    if (create) mkdirSync(path.dirname(dbPath), { recursive: true });
    const db = create ? new Database(dbPath) : new Database(dbPath, { fileMustExist: true });
    return ensureRoleSessions(db);
  } catch {
    return null;
  }
}

/** 读该 change 在台账里的卡（gate 摘要用）。db 不可读 → null（不是「全 pass」）。 */
function readChangeRows(dbPath, changeId) {
  const db = openRoleDb(dbPath);
  if (!db) return null;
  try {
    return db.prepare("SELECT task_id, kind, status, gate FROM task_ledger WHERE change_id = ? ORDER BY task_id").all(changeId);
  } catch {
    return null;
  } finally {
    try { db.close(); } catch { /* already closed */ }
  }
}

/** 解析最后一个 JSON 行（facet chat --json 把结果打成一行 JSON）。 */
export function lastJsonObject(stdout) {
  const lines = String(stdout ?? "").split("\n").filter((l) => l.trim());
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const v = JSON.parse(lines[i]);
      if (v && typeof v === "object") return v;
    } catch { /* not json */ }
  }
  return null;
}

function readChangeContext(root, changeId) {
  const dir = path.join(root, "openspec", "changes", changeId);
  if (!existsSync(dir)) {
    return { ok: false, message: `change「${changeId}」不存在：${dir}——先 openspec new change 或去掉 --change` };
  }
  let planText = null;
  const yamlFile = path.join(dir, "tasks.yaml");
  const mdFile = path.join(dir, "tasks.md");
  if (existsSync(yamlFile)) {
    try {
      planText = tasksPlanSummary(loadYaml(readFileSync(yamlFile, "utf8")));
    } catch (err) {
      planText = `（tasks.yaml 解析失败：${err?.message ?? err}）`;
    }
  } else if (existsSync(mdFile)) {
    planText = readFileSync(mdFile, "utf8").split("\n").slice(0, 40).join("\n");
  } else {
    planText = "（该 change 无 tasks.yaml / tasks.md——legacy 单卡形态）";
  }
  return { ok: true, dir, planText };
}

function printRoleTable(rows, out) {
  const head = ["岗位", "agent", "harness/model", "工具面"];
  const table = rows.map((r) => [
    r.role,
    r.agent + (r.inPack === false ? "（pack 无此 agent）" : ""),
    `${r.harness ?? "（默认）"}${r.model ? ` / ${r.model}` : ""}`,
    r.tools.length ? r.tools.slice(0, 4).join(",") + (r.tools.length > 4 ? ",…" : "") : "—",
  ]);
  const widths = head.map((h, i) => Math.max(h.length, ...table.map((row) => row[i].length)));
  const line = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join("  ").trimEnd();
  out(line(head));
  for (const row of table) out(line(row));
}

/** 跑一个 facet 回合；返回 {ok, text, sessionId, error}。 */
function runTurn({ launch, work, timeoutMs, env }) {
  try {
    const stdout = execFileSync(launch.command, launch.args, { cwd: work, encoding: "utf8", timeout: timeoutMs, env });
    const j = lastJsonObject(stdout);
    return { ok: true, text: j?.text ?? String(stdout ?? "").trim(), sessionId: j?.sessionId ?? j?.facetSessionId ?? null };
  } catch (err) {
    if (err?.code === "ENOENT") {
      return { ok: false, error: `facet 不可用（FACET_BIN=${env?.FACET_BIN ?? "facet"}）——装 facet，或用 FACET_BIN 指向可执行入口` };
    }
    if (err?.code === "ETIMEDOUT" || /timed out/i.test(String(err?.message ?? ""))) {
      return { ok: false, error: `回合超过 ${Math.round(timeoutMs / 1000)}s 未返回（worker 可能正忙/会话失效）——稍后重试或加 --timeout <ms>` };
    }
    return { ok: false, error: `回合失败：${err?.message ?? err}` };
  }
}

/**
 * `tide role …` 的入口。依赖可注入（config / out / err / now），测试不碰真 facet
 * 也不碰真 ~/.facet。
 */
export async function roleMain(argv, { root = DEFAULT_ROOT, env = process.env, dbPath = null, config = null, out = console.log, err = console.error, now = Date.now } = {}) {
  const verb = argv[0] ?? null;
  const cfg = config ?? loadHarnessConfig();
  const dbFile = dbPath ? path.resolve(dbPath) : roleDbPath(argv, env);
  const timeoutMs = Math.max(30_000, Number(flagValue(argv, "timeout", "")) || 180_000);

  if (verb === "list") {
    // 默认来源是市场包（能力归 facet）。市场包的 authors 目录不在本机——
    // 本机同时有检出时用它渲染工具面（诊断价值），否则如实 inPack=null。
    const packRef = flagValue(argv, "pack", ROLE_PACK_REF);
    const localDir = isLocalPackRef(packRef) ? packRef : defaultRolePackDir();
    const rows = roleTableRows({ config: cfg, packAgents: existsSync(localDir) ? readPackAgents(localDir) : null });
    if (hasFlag(argv, "json")) {
      out(JSON.stringify({ pack: packRef, roles: rows }, null, 2));
      return 0;
    }
    printRoleTable(rows, out);
    return 0;
  }

  if (verb === "open") {
    const roleArg = argv[1] && !isFlag(argv[1]) ? argv[1] : null;
    if (!roleArg) {
      err(`tide role open <role> [--change <id>]——合法岗位：${ROLE_NAMES.join(" | ")}`);
      return 2;
    }
    // Role validity comes BEFORE any environment probe: an unknown role must
    // list the legal set on every machine, not "pack missing" on this one.
    const target = resolveRoleTarget(roleArg);
    if (!target.ok) {
      err(`tide role open: ${target.message}`);
      return 2;
    }
    const packRef = flagValue(argv, "pack", ROLE_PACK_REF);
    const local = isLocalPackRef(packRef);
    if (local && !existsSync(packRef)) {
      err(`tide role open: 岗位 pack 不在本机：${packRef}——给存在的 --pack <dir>，或不传 --pack 用市场包 ${ROLE_PACK_REF}（不会起无 persona 的裸会话）`);
      return 2;
    }
    // 市场包探活：facet 不可达且本机恰有检出 → 回退本地并大声告警（degraded）；
    // 无检出就保持市场引用，让回合在 facet 处显式失败——不静默换源。
    let effectivePackRef = packRef;
    let degraded = null;
    if (!local && (env?.TIDE_PACK_PROBE ?? "1") !== "0") {
      const { facetPackReachable, pickRolePackSource } = await import("./lib/role-pack-source.mjs");
      const reachable = await facetPackReachable(packRef);
      const picked = pickRolePackSource({ remoteRef: packRef, reachable, localDir: defaultRolePackDir() });
      effectivePackRef = picked.packRef;
      degraded = picked.reason;
      if (degraded) err(`tide role open: ⚠ ${degraded}`);
    }
    const packAgents = isLocalPackRef(effectivePackRef) ? readPackAgents(effectivePackRef) : null;
    const launchPlan = resolveRoleLaunch({
      role: roleArg,
      config: cfg,
      packDir: effectivePackRef,
      packAgents,
      explicitHarness: flagValue(argv, "harness"),
      explicitModel: flagValue(argv, "model"),
    });
    if (!launchPlan.ok) {
      err(`tide role open: ${launchPlan.message}`);
      return 2;
    }
    const changeId = flagValue(argv, "change");
    let planText = null;
    let gateText = null;
    if (changeId) {
      const ctx = readChangeContext(root, changeId);
      if (!ctx.ok) {
        err(`tide role open: ${ctx.message}`);
        return 1;
      }
      planText = ctx.planText;
      const rows = readChangeRows(dbFile, changeId);
      gateText = rows === null ? "（台账不可读——gate 状态未判）" : changeGateSummary(rows);
    }
    const work = path.resolve(flagValue(argv, "cwd", root));
    if (!existsSync(work)) {
      err(`tide role open: 会话目录不存在：${work}——用 --cwd 指定实际目录`);
      return 1;
    }
    const prompt = buildRolePrompt({ role: launchPlan.role, agentId: launchPlan.agentId, changeId, planText, gateText });
    const launch = facetChatArgs({
      prompt,
      work,
      harness: launchPlan.harness,
      model: launchPlan.model,
      json: true,
      packRef: launchPlan.packRef,
      agentId: launchPlan.agentId,
      bin: env.FACET_BIN ?? null,
    });
    if (!hasFlag(argv, "json")) {
      out(`tide role open: ${launchPlan.role} (${launchPlan.agentId})  harness=${launchPlan.harness}${launchPlan.model ? ` model=${launchPlan.model}` : ""}${changeId ? ` change=${changeId}` : ""}`);
      out(`  pack=${launchPlan.packRef}`);
      out(`  会话目录=${work}`);
    }
    const turn = runTurn({ launch, work, timeoutMs, env });
    if (!turn.ok) {
      err(`tide role open: ${turn.error}`);
      return 1;
    }
    let sessionRow = null;
    if (turn.sessionId) {
      const db = openRoleDb(dbFile, { create: true });
      if (db) {
        try {
          sessionRow = recordRoleSession(db, {
            sessionId: turn.sessionId,
            role: launchPlan.role,
            changeId,
            pack: launchPlan.packRef,
            harness: launchPlan.harness,
            model: launchPlan.model,
            cwd: work,
            now: now(),
          });
        } catch (e) {
          err(`tide role open: role_sessions 未记录（${e?.message ?? e}），回合已完成`);
        } finally {
          try { db.close(); } catch { /* already closed */ }
        }
      } else {
        err(`tide role open: 台账打不开（${dbFile}），role_sessions 未记录，回合已完成`);
      }
    } else {
      err("tide role open: facet 未返回 sessionId——未写 role_sessions（会话无法用 role chat 续聊）");
    }
    if (hasFlag(argv, "json")) {
      out(JSON.stringify({ ok: true, role: launchPlan.role, agent: launchPlan.agentId, changeId, harness: launchPlan.harness, model: launchPlan.model, sessionId: turn.sessionId, turns: sessionRow?.turns ?? null, cwd: work, text: turn.text }, null, 2));
      return 0;
    }
    out(turn.text);
    if (sessionRow) out(`\nrole_sessions: role=${sessionRow.role} change=${sessionRow.change_id ?? "-"} session=${sessionRow.session_id} turns=${sessionRow.turns}`);
    return 0;
  }

  if (verb === "chat") {
    const roleArg = argv[1] && !isFlag(argv[1]) ? argv[1] : null;
    const target = resolveRoleTarget(roleArg);
    if (!target.ok) {
      err(`tide role chat: ${target.message}`);
      return 2;
    }
    const message = argv.slice(2).filter((a, i, all) => !isFlag(a) && !isFlag(all[i - 1])).join(" ");
    if (!message) {
      err('tide role chat <role> "text"');
      return 2;
    }
    const db = openRoleDb(dbFile);
    const latest = db ? latestRoleSession(db, target.role) : null;
    if (!latest) {
      err(`tide role chat: ${target.role} 还没有会话——先 tide role open ${target.role}${latest === null && !existsSync(dbFile) ? `（台账 ${dbFile} 不存在）` : ""}`);
      return 1;
    }
    const work = path.resolve(flagValue(argv, "cwd", latest.cwd ?? root));
    if (!existsSync(work)) {
      err(`tide role chat: 会话目录不存在：${work}（worktree 可能已删）——用 --cwd 指定实际目录`);
      return 1;
    }
    const pref = rolePreferenceFor({ role: target.role, config: cfg });
    const harness = flagValue(argv, "harness", latest.harness ?? pref.harness ?? loadHarnessConfigDefault(cfg));
    const model = flagValue(argv, "model", latest.model ?? (pref.model && pref.harness === harness ? pref.model : null));
    const packDir = flagValue(argv, "pack", latest.pack ?? ROLE_PACK_REF);
    const launch = facetChatArgs({
      prompt: message,
      work,
      harness,
      model,
      json: true,
      packRef: packDir,
      agentId: target.agentId,
      resume: latest.session_id,
      bin: env.FACET_BIN ?? null,
    });
    if (!hasFlag(argv, "json")) {
      out(`tide role chat: ${target.role} ← session=${latest.session_id} (turns=${latest.turns}) harness=${harness}${model ? ` model=${model}` : ""}`);
    }
    const turn = runTurn({ launch, work, timeoutMs, env });
    if (!turn.ok) {
      err(`tide role chat: ${turn.error}`);
      return 1;
    }
    let turns = latest.turns;
    if (db) {
      try {
        bumpRoleTurns(db, latest.session_id, now());
        turns = db.prepare("SELECT turns FROM role_sessions WHERE session_id = ?").get(latest.session_id)?.turns ?? latest.turns + 1;
      } catch (e) {
        err(`tide role chat: role_sessions 未更新（${e?.message ?? e}），回合已完成`);
      } finally {
        try { db.close(); } catch { /* already closed */ }
      }
    }
    if (hasFlag(argv, "json")) {
      out(JSON.stringify({ ok: true, role: target.role, sessionId: latest.session_id, turns, harness, model, cwd: work, text: turn.text }, null, 2));
      return 0;
    }
    out(turn.text);
    out(`\nrole_sessions: session=${latest.session_id} turns=${turns}`);
    return 0;
  }

  if (verb === null || verb === "help" || verb === "--help" || verb === "-h") {
    out([
      "用法: tide role <list|open|chat> …",
      "  list [--json]                    岗位表：角色 / harness+model / 工具面",
      "  open <role> [--change <id>]      开带岗位 persona 的会话（facet chat --pack --agent）",
      "       [--harness h] [--model m] [--pack dir] [--cwd dir] [--json] [--timeout ms]",
      "  chat <role> \"text\"               续聊该岗位最近会话（facet chat --resume）",
    ].join("\n"));
    return 0;
  }
  err(`tide role: 未知子命令「${verb}」——list | open <role> | chat <role> "text"`);
  return 2;
}

const loadHarnessConfigDefault = (cfg) => resolveHarness({ config: cfg }).name;

const invokedDirectly = isScriptEntry("tide-role.mjs", import.meta.url);
if (invokedDirectly) {
  process.exitCode = await roleMain(process.argv.slice(2));
}
