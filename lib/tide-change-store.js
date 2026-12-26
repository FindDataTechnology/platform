// lib/tide-change-store.js — tide-change-db-first 1.1
//
// PG `changes` 表：change 状态的单一真源（I4）。
//   changes(change_id, phase, blueprint_id, intent, acceptance, files_union,
//           created_at, updated_at, landed_sha)
// 状态机（主线）：draft → planned → executing → verifying → landing → landed → archived
// 旁路：cancelled（仅活跃态可进入）。rework/退回：verifying|landing → executing。
//
// 列语义（1.2 渲染器直接消费这些行，不再回头读文件）：
//   blueprint_id  proposal frontmatter `stories[0]`（故事 id；无则 null）
//   intent        proposal.md 全文（含 frontmatter）——渲染 proposal.md 的等价源
//   acceptance    JSONB { scenarios: acceptance.yaml 的 scenarios[], tasks: tasks.yaml 归一化任务[] }
//   files_union   JSONB：所有 tasks[].files 并集（排序去重）
//
// 回填：从 openspec/changes/* 与 openspec/changes/archive/* 幂等 upsert；第二次跑结果逐字段一致。
// 已推进的 phase / landed_sha 不被回填回退（双写过渡期 PG 为准）。

import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";

export const CHANGE_PHASES = Object.freeze([
  "draft",
  "planned",
  "executing",
  "verifying",
  "landing",
  "landed",
  "archived",
]);
export const CHANGE_CANCELLED_PHASE = "cancelled";
export const ALL_CHANGE_PHASES = Object.freeze([...CHANGE_PHASES, CHANGE_CANCELLED_PHASE]);

export const CHANGE_PHASE_TRANSITIONS = Object.freeze({
  draft: Object.freeze(["planned", "cancelled"]),
  planned: Object.freeze(["executing", "cancelled"]),
  executing: Object.freeze(["verifying", "cancelled"]),
  // review/verify 失败 → 回 executing（rework 卡）
  verifying: Object.freeze(["landing", "executing", "cancelled"]),
  // 合并预览红 → 退回 executing
  landing: Object.freeze(["landed", "executing", "cancelled"]),
  landed: Object.freeze(["archived"]),
  archived: Object.freeze([]),
  cancelled: Object.freeze([]),
});

export class ChangeStoreError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = "ChangeStoreError";
    this.code = code;
  }
}

export function isChangePhase(phase) {
  return ALL_CHANGE_PHASES.includes(phase);
}

// ── 1.3：PG changes 行是调度候选的派生源 ─────────────────────────────────────
// 候选 = phase 非 archived 且非 cancelled（终态）的行；不再靠 readdir
// openspec/changes 目录判定「change 是否存在」。draft 行不是可派发候选
// （尚未物化 tasks），由候选过滤排除。
export const TERMINAL_CHANGE_PHASES = Object.freeze(["archived", CHANGE_CANCELLED_PHASE]);
export const CANDIDATE_CHANGE_PHASES = Object.freeze(
  CHANGE_PHASES.filter((p) => !TERMINAL_CHANGE_PHASES.includes(p)),
);

export function isTerminalChangePhase(phase) {
  return TERMINAL_CHANGE_PHASES.includes(phase);
}

export function isCandidateChangePhase(phase) {
  return CANDIDATE_CHANGE_PHASES.includes(phase);
}

/** 纯函数：从 changes 行里选出候选 change id（排序去重）。 */
export function candidateChangeIdsFromRows(rows = []) {
  const ids = new Set();
  for (const row of Array.isArray(rows) ? rows : []) {
    const id = row?.change_id ?? row?.changeId;
    if (!id) continue;
    if (!isCandidateChangePhase(row.phase)) continue;
    ids.add(String(id));
  }
  return [...ids].sort();
}

/** changes 行声明的任务清单（留给调度器从 PG 行直接算卡面 / planGaps）。 */
export function rowDeclaredTasks(row) {
  const tasks = row?.acceptance?.tasks;
  return Array.isArray(tasks) ? tasks : [];
}

/**
 * 1.3：从一条 PG changes 行直接构造任务计划对象（与 tasks.yaml 解析后的
 * `{ changeId, tasks, reviewVerify }` 同形）。旧文件缺失时调度器不再依赖
 * 「先渲染落盘」才能看见计划：PG 行本身就是计划源。
 */
export function planFromChangeRow(row, { changeId = null } = {}) {
  if (!row || typeof row !== "object") return null;
  const id = String(changeId ?? row.change_id ?? row.changeId ?? "").trim();
  if (!id) return null;
  const acc = row.acceptance && typeof row.acceptance === "object" && !Array.isArray(row.acceptance)
    ? row.acceptance
    : {};
  const rawTasks = Array.isArray(acc.tasks) ? acc.tasks : [];
  const tasks = rawTasks
    .filter((t) => t && typeof t === "object" && t.id != null && String(t.id).trim())
    .map((t) => ({
      ...t,
      id: String(t.id).trim(),
      change: t.change != null && String(t.change).trim() ? String(t.change).trim() : id,
      files: Array.isArray(t.files) ? t.files.map(String) : [],
      needs: Array.isArray(t.needs) ? t.needs.map(String) : [],
      acceptance: Array.isArray(t.acceptance)
        ? t.acceptance.map((a) => (a && typeof a === "object"
          ? { ...a, ...(a.command != null && a.target == null ? { target: a.command } : {}) }
          : a))
        : [],
    }));
  if (tasks.length === 0) return null;
  const meta = acc.meta && typeof acc.meta === "object" && !Array.isArray(acc.meta) ? acc.meta : {};
  return {
    changeId: id,
    tasks,
    reviewVerify: meta.review_verify === "combined" ? "combined" : null,
    meta,
    source: "pg",
  };
}

export function canTransitionPhase(from, to) {
  if (!isChangePhase(from) || !isChangePhase(to)) return false;
  return (CHANGE_PHASE_TRANSITIONS[from] ?? []).includes(to);
}

export function assertPhaseTransition(from, to) {
  if (!canTransitionPhase(from, to)) {
    const allowed = (CHANGE_PHASE_TRANSITIONS[from] ?? []).join("|") || "无";
    throw new ChangeStoreError(
      "change_phase_transition_invalid",
      `非法 phase 迁移：${from} → ${to}（允许：${allowed}）`,
    );
  }
  return true;
}

// 与 scripts/tide-pg-migrate.sql 的 changes 段逐字一致（测试断言不漂移）。
export const CHANGES_TABLE_DDL = `CREATE TABLE IF NOT EXISTS changes (
    change_id       VARCHAR(128) PRIMARY KEY,
    phase           VARCHAR(32) NOT NULL DEFAULT 'draft'
                    CHECK (phase IN ('draft', 'planned', 'executing', 'verifying', 'landing', 'landed', 'archived', 'cancelled')),
    blueprint_id    VARCHAR(128),
    intent          TEXT NOT NULL DEFAULT '',
    acceptance      JSONB NOT NULL DEFAULT '[]',
    files_union     JSONB NOT NULL DEFAULT '[]',
    created_at      BIGINT NOT NULL,
    updated_at      BIGINT NOT NULL,
    landed_sha      VARCHAR(64),
    disposition     VARCHAR(32)
                    CHECK (disposition IS NULL OR disposition IN ('keep', 'quarantine', 'superseded', 'cancelled')),
    disposition_reason TEXT,
    superseded_by   VARCHAR(128),
    target_story_hash VARCHAR(64),
    disposition_at  BIGINT
)`;
export const CHANGES_INDEX_DDL = `CREATE INDEX IF NOT EXISTS idx_changes_phase ON changes(phase)`;

// ── 文件解析（纯函数，便于单测） ─────────────────────────────────────────────

function parseYamlSafe(text) {
  if (text == null) return null;
  try {
    return yaml.load(String(text));
  } catch {
    return null;
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function mtimeMs(file) {
  try {
    return Math.round(fs.statSync(file).mtimeMs);
  } catch {
    return null;
  }
}

export function parseProposalText(text) {
  const raw = String(text ?? "");
  let body = raw;
  let data = {};
  const fmMatch = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (fmMatch) {
    body = raw.slice(fmMatch[0].length);
    const parsed = parseYamlSafe(fmMatch[1]);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) data = parsed;
  }
  let stories = [];
  if (Array.isArray(data.stories)) stories = data.stories.map((s) => String(s).trim()).filter(Boolean);
  else if (typeof data.stories === "string" && data.stories.trim()) stories = [data.stories.trim()];
  if (stories.length === 0) {
    const sec = body.match(/^##\s+Stories\s*$/m);
    if (sec) {
      const rest = body.slice(sec.index + sec[0].length);
      const endIdx = rest.search(/^##\s+/m);
      const block = endIdx === -1 ? rest : rest.slice(0, endIdx);
      for (const m of block.matchAll(/^\s*[-*]\s+([A-Za-z0-9._-]+)\s*$/gm)) stories.push(m[1]);
    }
  }
  const titleMatch = body.match(/^#\s+(.+?)\s*$/m);
  return {
    blueprintId: stories[0] ?? null,
    stories,
    lane: typeof data.lane === "string" ? data.lane : null,
    flowTemplate: typeof data.flow_template === "string" && data.flow_template.trim() ? data.flow_template.trim() : null,
    title: titleMatch ? titleMatch[1].trim() : null,
    body,
  };
}

const KNOWN_ACCEPTANCE_ITEM_KEYS = new Set(["id", "kind", "command", "note", "cls"]);
const KNOWN_TASK_KEYS = new Set(["id", "kind", "role", "change", "harness", "needs", "files", "acceptance"]);
const KNOWN_SCENARIO_KEYS = new Set(["story", "scenario", "kind", "command", "expect"]);

function extrasOf(obj, known) {
  const out = {};
  if (!obj || typeof obj !== "object") return out;
  for (const [k, v] of Object.entries(obj)) {
    if (known.has(k) || v === undefined) continue;
    out[k] = v;
  }
  return out;
}

export function parseTasksYamlText(text, { changeId = null } = {}) {
  const doc = parseYamlSafe(text);
  const list = Array.isArray(doc?.tasks) ? doc.tasks : [];
  const tasks = [];
  for (const t of list) {
    if (!t || typeof t !== "object") continue;
    if (t.id == null) continue;
    const id = String(t.id);
    if (!id) continue;
    const files = Array.isArray(t.files) ? t.files.map(String) : [];
    const acceptance = Array.isArray(t.acceptance)
      ? t.acceptance.map((a) => ({
          id: a?.id != null ? String(a.id) : null,
          kind: a?.kind != null ? String(a.kind) : null,
          command: a?.command != null ? String(a.command) : null,
          note: a?.note != null ? String(a.note) : null,
          cls: a?.cls != null ? String(a.cls) : null,
          ...extrasOf(a, KNOWN_ACCEPTANCE_ITEM_KEYS),
        }))
      : [];
    tasks.push({
      id,
      kind: t.kind != null ? String(t.kind) : null,
      role: t.role != null ? String(t.role) : null,
      change: t.change != null ? String(t.change) : changeId,
      harness: t.harness != null ? String(t.harness) : null,
      needs: Array.isArray(t.needs) ? t.needs.map(String) : [],
      files,
      acceptance,
      // 1.2 渲染器：任务级其余字段（cls / priority / needed_by_note …）原样保留，
      // 否则行 → tasks.yaml 的往返会丢字段（行渲染出的计划与原文不等价）。
      ...extrasOf(t, KNOWN_TASK_KEYS),
    });
  }
  return tasks;
}

/** tasks.yaml 顶层除 tasks 之外的字段（review_verify / version / change …）。 */
export function parseTasksYamlMeta(text) {
  const doc = parseYamlSafe(text);
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return {};
  const meta = {};
  for (const [k, v] of Object.entries(doc)) {
    if (k === "tasks" || v === undefined) continue;
    meta[k] = v;
  }
  return meta;
}

export function parseAcceptanceYamlText(text) {
  if (text == null) return [];
  const doc = parseYamlSafe(text);
  const list = Array.isArray(doc) ? doc : Array.isArray(doc?.scenarios) ? doc.scenarios : [];
  return list
    .filter((s) => s && typeof s === "object")
    .map((s) => ({
      story: s.story != null ? String(s.story) : null,
      scenario: s.scenario != null ? String(s.scenario) : null,
      kind: s.kind != null ? String(s.kind) : null,
      command: s.command != null ? String(s.command) : null,
      expect: s.expect != null ? String(s.expect) : null,
      ...extrasOf(s, KNOWN_SCENARIO_KEYS),
    }));
}

/**
 * 把单个 change 目录解析成 changes 行（纯读盘，不写库）。
 * 活跃 change：有 tasks.yaml/tasks.md → planned，只有 proposal → draft。
 * 归档 change：phase=archived，change_id 去掉归档目录的日期前缀。
 */
export function changeRowFromDir(changeId, dir, { archived = false, now = () => Date.now() } = {}) {
  const absDir = path.resolve(dir);
  const file = (name) => path.join(absDir, name);
  const proposalFile = file("proposal.md");
  const tasksYamlFile = file("tasks.yaml");
  const tasksMdFile = file("tasks.md");
  const acceptanceFile = file("acceptance.yaml");
  const openspecFile = file(".openspec.yaml");

  const proposalText = readText(proposalFile) ?? "";
  const tasksYamlText = readText(tasksYamlFile);
  const tasksMdText = readText(tasksMdFile);
  const acceptanceText = readText(acceptanceFile);
  const openspecText = readText(openspecFile) ?? "";

  const proposal = parseProposalText(proposalText);
  const tasks = tasksYamlText != null ? parseTasksYamlText(tasksYamlText, { changeId }) : [];
  const scenarios = parseAcceptanceYamlText(acceptanceText);
  const tasksMeta = tasksYamlText != null ? parseTasksYamlMeta(tasksYamlText) : {};
  const meta = { ...tasksMeta };
  if (!meta.flow_template && proposal.flowTemplate) meta.flow_template = proposal.flowTemplate;

  const filesSet = new Set();
  for (const t of tasks) for (const f of t.files) if (f) filesSet.add(String(f));
  const filesUnion = [...filesSet].sort();

  let phase;
  if (archived) {
    phase = "archived";
  } else {
    const metaPhase = openspecText.match(/^phase:\s*([a-z_]+)\s*$/m);
    if (metaPhase && isChangePhase(metaPhase[1])) phase = metaPhase[1];
    else if (tasksYamlText != null || tasksMdText != null) phase = "planned";
    else phase = "draft";
  }

  const metaCreated = openspecText.match(/^created:\s*(\d{4}-\d{2}-\d{2})\s*$/m);
  const dirDate = path.basename(absDir).match(/^(\d{4}-\d{2}-\d{2})-/);
  const createdDate = metaCreated?.[1] ?? dirDate?.[1] ?? null;
  const mtimes = [proposalFile, tasksYamlFile, tasksMdFile, acceptanceFile, openspecFile]
    .map(mtimeMs)
    .filter((n) => typeof n === "number" && Number.isFinite(n));
  const dirMtime = mtimeMs(absDir);
  if (dirMtime != null) mtimes.push(dirMtime);
  const fallbackNow = Math.round(now());
  const parsedCreated = createdDate ? Date.parse(`${createdDate}T00:00:00.000Z`) : Number.NaN;
  const createdAt = Number.isFinite(parsedCreated)
    ? parsedCreated
    : mtimes.length
      ? Math.min(...mtimes)
      : fallbackNow;
  const updatedAt = mtimes.length ? Math.max(...mtimes) : createdAt;

  return {
    change_id: String(changeId),
    phase,
    blueprint_id: proposal.blueprintId,
    intent: proposalText,
    acceptance: { scenarios, tasks, ...(Object.keys(meta).length ? { meta } : {}) },
    files_union: filesUnion,
    created_at: createdAt,
    updated_at: updatedAt,
    landed_sha: null,
  };
}

/**
 * 清点 openspec/changes/*（活跃）与 openspec/changes/archive/*（归档）。
 * 只有 notes/ 等残留、无 proposal/tasks/acceptance 的目录不算 change；
 * 同名时活跃目录优先（归档里的旧副本不覆盖活 change）。
 */
export function scanChangeDirs(root = ".") {
  const repoRoot = path.resolve(root);
  const base = path.join(repoRoot, "openspec", "changes");
  const isDir = (p) => {
    try {
      return fs.statSync(p).isDirectory();
    } catch {
      return false;
    }
  };
  const hasMarkers = (dir) =>
    ["proposal.md", "tasks.yaml", "tasks.md", "acceptance.yaml"].some((name) =>
      fs.existsSync(path.join(dir, name)),
    );

  const found = [];
  let entries = [];
  try {
    entries = fs.readdirSync(base, { withFileTypes: true });
  } catch {
    entries = [];
  }
  const activeIds = new Set();
  for (const entry of [...entries].sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory() || entry.name === "archive") continue;
    const dir = path.join(base, entry.name);
    if (!hasMarkers(dir)) continue;
    activeIds.add(entry.name);
    found.push({ changeId: entry.name, dir, archived: false });
  }

  const archiveBase = path.join(base, "archive");
  let archivedEntries = [];
  try {
    archivedEntries = fs.readdirSync(archiveBase, { withFileTypes: true });
  } catch {
    archivedEntries = [];
  }
  for (const entry of [...archivedEntries].sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const dir = path.join(archiveBase, entry.name);
    if (!isDir(dir) || !hasMarkers(dir)) continue;
    const changeId = entry.name.replace(/^\d{4}-\d{2}-\d{2}-/, "");
    if (!changeId || activeIds.has(changeId)) continue;
    found.push({ changeId, dir, archived: true });
  }
  return found.sort((a, b) => a.changeId.localeCompare(b.changeId));
}

export function collectChangeRowsFromDisk(root = ".", { now = () => Date.now() } = {}) {
  return scanChangeDirs(root).map(({ changeId, dir, archived }) =>
    changeRowFromDir(changeId, dir, { archived, now }),
  );
}

// ── 存取层（db = { query(sql, params) → { rows } } 或 query 函数；缺省走 tide ledger 的 PG） ──

let _pgPool = null;
let _pgPoolUrl = null;
async function defaultPgQuery(sql, params) {
  // 默认连接必须与 wave-ledger / tide-sync-db 同一口径：tide-pg-url.js 的
  // pgUrl()（TIDE_PG_*/PG_*/*_DATABASE_URL）。lib/tide-pg.js 是 fd_open_data 的
  // 老池（localhost:30432），不是 tide 台账库（2026-12-24 实测会 ECONNREFUSED）。
  const { pgUrl } = await import("./tide-pg-url.js");
  const url = pgUrl();
  if (!url) throw new ChangeStoreError("change_store_no_pg", "未配置 Tide PG（TIDE_PG_* / PG_*）；changes 表需要台账 PG");
  if (!_pgPool || _pgPoolUrl !== url) {
    const { default: pg } = await import("pg");
    const configuredConnectTimeout = Number(process.env.FACET_NARRATIVE_CONNECT_TIMEOUT_MS ?? process.env.TIDE_PG_CONNECT_TIMEOUT_MS);
    const connectionTimeoutMillis = Number.isFinite(configuredConnectTimeout) && configuredConnectTimeout >= 1000
      ? Math.trunc(configuredConnectTimeout)
      : 15_000;
    _pgPool = new pg.Pool({
      connectionString: url,
      max: 4,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis,
      keepAlive: true,
    });
    _pgPoolUrl = url;
  }
  return _pgPool.query(sql, params);
}

function resolveDb(db) {
  if (typeof db === "function") return db;
  if (db && typeof db.query === "function") return (sql, params) => db.query(sql, params);
  return (sql, params) => defaultPgQuery(sql, params);
}

async function runQuery(db, sql, params = []) {
  const res = await resolveDb(db)(sql, params);
  if (Array.isArray(res)) return res;
  return res?.rows ?? [];
}

function toJsonParam(value, fallback) {
  if (value == null) return JSON.stringify(fallback);
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

function decodeJsonField(value, fallback) {
  if (value == null) return fallback;
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return fallback;
    }
  }
  return value;
}

export function decodeChangeRow(row) {
  if (!row) return null;
  return {
    change_id: row.change_id,
    phase: row.phase,
    blueprint_id: row.blueprint_id ?? null,
    intent: row.intent ?? "",
    acceptance: decodeJsonField(row.acceptance, { scenarios: [], tasks: [] }),
    files_union: decodeJsonField(row.files_union, []),
    created_at: Number(row.created_at),
    updated_at: Number(row.updated_at),
    landed_sha: row.landed_sha ?? null,
    disposition: row.disposition ?? null,
    disposition_reason: row.disposition_reason ?? null,
    superseded_by: row.superseded_by ?? null,
    target_story_hash: row.target_story_hash ?? null,
    disposition_at: row.disposition_at != null ? Number(row.disposition_at) : null,
  };
}

export async function ensureChangesTable({ db } = {}) {
  await runQuery(db, CHANGES_TABLE_DDL, []);
  await runQuery(db, CHANGES_INDEX_DDL, []);
}

export async function upsertChangeRow(row, { db } = {}) {
  const changeId = String(row?.change_id ?? row?.changeId ?? "").trim();
  if (!changeId) throw new ChangeStoreError("change_id_required", "upsertChangeRow 需要非空 change_id");
  const phase = row?.phase ?? "draft";
  if (!isChangePhase(phase)) throw new ChangeStoreError("change_phase_unknown", `未知 phase: ${phase}`);
  const sql = `INSERT INTO changes
  (change_id, phase, blueprint_id, intent, acceptance, files_union, created_at, updated_at, landed_sha)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
ON CONFLICT (change_id) DO UPDATE SET
  phase = CASE
    WHEN excluded.phase = 'archived' THEN 'archived'
    WHEN changes.phase = 'draft' AND excluded.phase = 'planned' THEN 'planned'
    ELSE changes.phase
  END,
  blueprint_id = COALESCE(excluded.blueprint_id, changes.blueprint_id),
  intent = CASE WHEN excluded.intent <> '' THEN excluded.intent ELSE changes.intent END,
  acceptance = excluded.acceptance,
  files_union = excluded.files_union,
  updated_at = CASE WHEN excluded.updated_at > changes.updated_at THEN excluded.updated_at ELSE changes.updated_at END,
  landed_sha = COALESCE(changes.landed_sha, excluded.landed_sha)
RETURNING *`;
  const params = [
    changeId,
    phase,
    row?.blueprint_id ?? null,
    String(row?.intent ?? ""),
    toJsonParam(row?.acceptance, { scenarios: [], tasks: [] }),
    toJsonParam(row?.files_union, []),
    Number(row?.created_at ?? 0),
    Number(row?.updated_at ?? 0),
    row?.landed_sha ?? null,
  ];
  const rows = await runQuery(db, sql, params);
  return decodeChangeRow(rows[0] ?? null);
}

export async function getChange(changeId, { db } = {}) {
  const rows = await runQuery(db, "SELECT * FROM changes WHERE change_id = $1", [String(changeId)]);
  return decodeChangeRow(rows[0] ?? null);
}

export async function listChanges({ phase, phases, db } = {}) {
  const rows = await runQuery(db, "SELECT * FROM changes ORDER BY change_id", []);
  let out = rows.map(decodeChangeRow);
  const want = phases ?? (phase ? [phase] : null);
  if (want) {
    const set = new Set(want);
    out = out.filter((r) => set.has(r.phase));
  }
  return out;
}

/** 1.3 调度读面：PG changes 行里的候选 change（phase 非 archived/cancelled）。 */
export async function listCandidateChanges({ db } = {}) {
  const rows = await listChanges({ db });
  return rows.filter((r) => isCandidateChangePhase(r.phase));
}

export async function createChange(input = {}, { db, now = () => Date.now() } = {}) {
  const changeId = String(input.changeId ?? input.change_id ?? "").trim();
  if (!changeId) throw new ChangeStoreError("change_id_required", "createChange 需要非空 changeId");
  const phase = input.phase ?? "draft";
  if (!isChangePhase(phase)) throw new ChangeStoreError("change_phase_unknown", `未知 phase: ${phase}`);
  const ts = Number(now());
  const filesUnionRaw = input.filesUnion ?? input.files_union;
  const filesUnion = Array.isArray(filesUnionRaw) ? [...new Set(filesUnionRaw.map(String))].sort() : [];
  const sql = `INSERT INTO changes
  (change_id, phase, blueprint_id, intent, acceptance, files_union, created_at, updated_at, landed_sha)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
ON CONFLICT (change_id) DO NOTHING
RETURNING *`;
  const params = [
    changeId,
    phase,
    input.blueprintId ?? input.blueprint_id ?? null,
    String(input.intent ?? ""),
    toJsonParam(input.acceptance, { scenarios: [], tasks: [] }),
    toJsonParam(filesUnion, []),
    ts,
    ts,
    input.landedSha ?? input.landed_sha ?? null,
  ];
  const rows = await runQuery(db, sql, params);
  if (rows.length === 0) throw new ChangeStoreError("change_already_exists", `change 已存在: ${changeId}`);
  return decodeChangeRow(rows[0]);
}

export async function setChangePhase(
  changeId,
  nextPhase,
  { db, landedSha, now = () => Date.now() } = {},
) {
  if (!isChangePhase(nextPhase)) {
    throw new ChangeStoreError("change_phase_unknown", `未知 phase: ${nextPhase}`);
  }
  const current = await getChange(changeId, { db });
  if (!current) throw new ChangeStoreError("change_not_found", `change 不存在: ${changeId}`);
  assertPhaseTransition(current.phase, nextPhase);
  const landed = landedSha != null ? String(landedSha) : current.landed_sha;
  const rows = await runQuery(
    db,
    "UPDATE changes SET phase = $1, updated_at = $2, landed_sha = $3 WHERE change_id = $4 RETURNING *",
    [nextPhase, Number(now()), landed, String(changeId)],
  );
  return decodeChangeRow(rows[0] ?? null);
}

/**
 * 1.3 状态推进回写：landed / archived 等证据成立时把 phase（与 landed_sha）
 * 写回 changes 行。幂等；行不存在时按该 phase 建行（仅 PG 立案的 change 在
 * 落地/归档推进时也有一条真源行）。archived 是终态：后到的 landed 回写不会
 * 把行退回 landed（landed_sha 仍会保底写入）。
 */
export async function writebackChangePhase(
  changeId,
  nextPhase,
  { db, landedSha = null, now = () => Date.now() } = {},
) {
  const id = String(changeId ?? "").trim();
  if (!id) throw new ChangeStoreError("change_id_required", "writebackChangePhase 需要非空 change_id");
  if (!isChangePhase(nextPhase)) throw new ChangeStoreError("change_phase_unknown", `未知 phase: ${nextPhase}`);
  const ts = Math.round(Number(now()));
  const sha = landedSha != null && String(landedSha).trim() ? String(landedSha).trim() : null;
  const current = await getChange(id, { db });
  if (!current) {
    const rows = await runQuery(
      db,
      `INSERT INTO changes
  (change_id, phase, blueprint_id, intent, acceptance, files_union, created_at, updated_at, landed_sha)
VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
ON CONFLICT (change_id) DO UPDATE SET
  phase = CASE WHEN changes.phase = 'archived' THEN 'archived' ELSE excluded.phase END,
  landed_sha = COALESCE(excluded.landed_sha, changes.landed_sha),
  updated_at = excluded.updated_at
RETURNING *`,
      [id, nextPhase, null, "", toJsonParam({ scenarios: [], tasks: [] }), toJsonParam([]), ts, ts, sha],
    );
    return decodeChangeRow(rows[0] ?? null);
  }
  const effectivePhase = current.phase === "archived" && nextPhase !== "archived" ? "archived" : nextPhase;
  const effectiveSha = sha ?? current.landed_sha ?? null;
  if (current.phase === effectivePhase && (current.landed_sha ?? null) === effectiveSha) return current;
  const rows = await runQuery(
    db,
    "UPDATE changes SET phase = $1, landed_sha = $2, updated_at = $3 WHERE change_id = $4 RETURNING *",
    [effectivePhase, effectiveSha, Math.max(ts, Number(current.updated_at) || 0), id],
  );
  return decodeChangeRow(rows[0] ?? null);
}

/** 落地推进：phase=landed + landed_sha 回写。 */
export async function writebackLandedChange(changeId, { db, landedSha = null, now } = {}) {
  return writebackChangePhase(changeId, "landed", { db, landedSha, now });
}

/** 归档推进：phase=archived 回写。 */
export async function writebackArchivedChange(changeId, { db, now } = {}) {
  return writebackChangePhase(changeId, "archived", { db, now });
}

export const CHANGE_DISPOSITIONS = Object.freeze(["keep", "quarantine", "superseded", "cancelled"]);

/**
 * 方向演进落库（tide-direction-evolution）：给一条 change 写处置 +（可选）pin 契约 hash。
 *   keep        → disposition=keep，pin target_story_hash，phase 不变
 *   quarantine  → disposition=quarantine，phase 不变（只从派发面隔离）
 *   superseded  → 必须给 supersededBy；phase 非 archived/landed 时转 cancelled
 *   cancelled   → phase 非 archived/landed 时转 cancelled
 * 已归档行只读；已 landed 行不允许被取消（走正常 closeout）。
 */
export async function setChangeDirection(
  changeId,
  patch = {},
  { db, now = () => Date.now() } = {},
) {
  const id = String(changeId ?? "").trim();
  if (!id) throw new ChangeStoreError("change_id_required", "setChangeDirection 需要非空 changeId");
  const disposition = patch.disposition == null ? null : String(patch.disposition).trim();
  if (!CHANGE_DISPOSITIONS.includes(disposition)) {
    throw new ChangeStoreError("change_disposition_unknown", `未知 disposition: ${patch.disposition}（允许 ${CHANGE_DISPOSITIONS.join("|")}）`);
  }
  const supersededBy = patch.supersededBy == null && patch.superseded_by == null
    ? null
    : String(patch.supersededBy ?? patch.superseded_by).trim() || null;
  if (disposition === "superseded" && !supersededBy) {
    throw new ChangeStoreError("change_superseded_by_required", "disposition=superseded 需要 supersededBy（后继 change id）");
  }
  const current = await getChange(id, { db });
  if (!current) throw new ChangeStoreError("change_not_found", `change 不存在: ${id}`);
  const terminal = disposition === "cancelled" || disposition === "superseded";
  const reason = patch.reason == null && patch.disposition_reason == null
    ? null
    : String(patch.reason ?? patch.disposition_reason).trim() || null;
  const targetHashRaw = patch.targetStoryHash ?? patch.target_story_hash;
  const targetHash = targetHashRaw == null ? null : String(targetHashRaw).trim() || null;
  if (current.phase === "archived") {
    throw new ChangeStoreError("change_archived_readonly", `change 已归档，不可再改方向处置: ${id}`);
  }
  if (current.phase === "cancelled") {
    const same = (current.disposition ?? null) === disposition
      && (current.superseded_by ?? null) === (supersededBy ?? null)
      && (current.disposition_reason ?? null) === reason
      && (targetHash == null || targetHash === (current.target_story_hash ?? null));
    if (same) return current;
    throw new ChangeStoreError("change_terminal_readonly", `change 已 cancelled（终态），不可再改方向处置: ${id}`);
  }
  if (terminal && current.phase === "landed") {
    throw new ChangeStoreError("change_landed_direction_locked", `change 已 landed，不允许方向取消/取代（走 closeout 归档）: ${id}`);
  }
  const phase = terminal ? "cancelled" : current.phase;
  const ts = Math.round(Number(now()));
  const rows = await runQuery(
    db,
    `UPDATE changes
        SET disposition = $1,
            disposition_reason = $2,
            superseded_by = $3,
            target_story_hash = CASE WHEN CAST($4 AS TEXT) IS NULL THEN target_story_hash ELSE CAST($4 AS TEXT) END,
            disposition_at = $5,
            phase = $6,
            updated_at = $7
      WHERE change_id = $8
      RETURNING *`,
    [disposition, reason, supersededBy, targetHash, ts, phase, Math.max(ts, Number(current.updated_at) || 0), id],
  );
  return decodeChangeRow(rows[0] ?? null);
}

export async function backfillChangesFromDisk({ root = ".", db, now = () => Date.now() } = {}) {
  await ensureChangesTable({ db });
  const scanned = collectChangeRowsFromDisk(root, { now });
  for (const row of scanned) await upsertChangeRow(row, { db });
  const rows = await listChanges({ db });
  return { scanned: scanned.length, total: rows.length, rows };
}