// ── Wave ledger (潮汐·tide 波次台账) ─────────────────────────────────────
//
// 存储在 fleet SQLite 库（fleets.db）中，表：
//   wave_ledger: 波次主记录
//   wave_clusters: 分簇记录
//   wave_claims: 领取记录（簇锁）
//   wave_escalations: 升级记录
//
// 字段：
//   wave_ledger: wave_id, started_at, capacity, wip_limit, status, escalation_config, closed_at, created_at, updated_at
//   wave_clusters: id, wave_id, cluster_id, change_ids, target_repo, shared_files, width, status, created_at
//   wave_claims: id, wave_id, cluster_id, agent, role, branch, started_at, status, released_at
//   wave_escalations: id, wave_id, cluster_id, change_id, category, severity, payload, on_escalation, status, created_at, resolved_at, resolution
//
// 类别五类（可配置）：spec-ambiguity / cluster-conflict / approach-fork / acceptance-fail / ci-red
// onEscalation 三档（每波次配置，默认 record-and-continue）：
//   "block-until-human"  — 停下等人裁决
//   "record-and-continue" — 记录后继续（默认）
//   "silent"             — 静默记录，不阻塞、不通知

import Database from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";
import { storeDir } from "../paths.js";

const ESCALATION_CATEGORIES = Object.freeze([
  "spec-ambiguity",
  "cluster-conflict",
  "approach-fork",
  "acceptance-fail",
  "ci-red",
]);

const ON_ESCALATION_MODES = Object.freeze([
  "block-until-human",
  "record-and-continue",
  "silent",
]);

export const DEFAULT_ON_ESCALATION = "record-and-continue";

// The wave ledger is a set of TABLES in the fleet SQLite file, so it must open
// the SAME file the caller's fleet database uses. Facet passes its own
// FACET_DATA_ROOT and never sets PLATFORM_DATA_DIR, so storeDir("data") there
// resolves to <cwd>/data — a file with no fleets table at all: every wave read
// silently came back "no wave". Hosts call configureWaveLedgerDb() with the
// file they actually opened; the storeDir default keeps platform unchanged.
let waveDbFile = null;

/** Point the wave ledger at a specific fleet db file (host boot-time wiring). */
export function configureWaveLedgerDb(file) {
  waveDbFile = file ? path.resolve(file) : null;
}

/** 获取波次数据库连接（复用 fleet db 路径） */
function getWaveDb() {
  // Live env read, not paths.js's import-time snapshot: the host may set
  // PLATFORM_DATA_DIR after an early static import already cached an empty
  // value (that caching is exactly why the stale storeDir default existed).
  if (!waveDbFile && !process.env.PLATFORM_DATA_DIR) {
    throw new Error(
      "wave ledger used before configureWaveLedgerDb; host must call it at boot"
    );
  }
  const dbPath = waveDbFile ?? path.join(storeDir("data"), "fleets.db");
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  initWaveTables(db);
  return db;
}

/** 初始化波次表 */
function initWaveTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS wave_ledger (
    wave_id TEXT PRIMARY KEY,
    started_at INTEGER NOT NULL,
    capacity INTEGER NOT NULL,
    wip_limit INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'open',
    escalation_config TEXT NOT NULL DEFAULT '{}',
    closed_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`);

  // fleet_id 列对老库幂等补齐（bind-wave-ledger-to-fleet）。存量无归属波次
  // 读得到但不会出现在任何舰队看板——归属缺失不该让波次静默串台。
  const cols = db.prepare(`PRAGMA table_info(wave_ledger)`).all();
  if (!cols.some((c) => c.name === "fleet_id")) {
    db.exec(`ALTER TABLE wave_ledger ADD COLUMN fleet_id TEXT`);
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wave_ledger_fleet ON wave_ledger(fleet_id)`);

  db.exec(`CREATE TABLE IF NOT EXISTS wave_clusters (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wave_id TEXT NOT NULL,
    cluster_id TEXT NOT NULL,
    change_ids TEXT NOT NULL DEFAULT '[]',
    target_repo TEXT,
    shared_files TEXT NOT NULL DEFAULT '[]',
    width INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'ready',
    created_at INTEGER NOT NULL,
    FOREIGN KEY (wave_id) REFERENCES wave_ledger(wave_id) ON DELETE CASCADE
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wave_clusters_wave ON wave_clusters(wave_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wave_clusters_cluster ON wave_clusters(cluster_id)`);

  db.exec(`CREATE TABLE IF NOT EXISTS wave_claims (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wave_id TEXT NOT NULL,
    cluster_id TEXT NOT NULL,
    agent TEXT NOT NULL,
    role TEXT NOT NULL,
    branch TEXT,
    started_at INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',
    released_at INTEGER,
    FOREIGN KEY (wave_id) REFERENCES wave_ledger(wave_id) ON DELETE CASCADE
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wave_claims_wave ON wave_claims(wave_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wave_claims_cluster ON wave_claims(cluster_id)`);

  db.exec(`CREATE TABLE IF NOT EXISTS wave_escalations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wave_id TEXT NOT NULL,
    cluster_id TEXT,
    change_id TEXT,
    category TEXT NOT NULL,
    severity TEXT NOT NULL DEFAULT 'high',
    payload TEXT NOT NULL,
    on_escalation TEXT NOT NULL DEFAULT 'record-and-continue',
    status TEXT NOT NULL DEFAULT 'open',
    created_at INTEGER NOT NULL,
    resolved_at INTEGER,
    resolution TEXT,
    FOREIGN KEY (wave_id) REFERENCES wave_ledger(wave_id) ON DELETE CASCADE
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wave_escalations_wave ON wave_escalations(wave_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wave_escalations_cluster ON wave_escalations(cluster_id)`);

  // 审核留痕（agent-fleet-workbench-dashboard 1.1）：审核岗每次表态都必须落库，
  // 只在回合正文里写等于没表态——「打回了几轮、为什么」是下一轮实施的输入，
  // 也是人复盘质量的素材，丢了就再也拿不回来。
  db.exec(`CREATE TABLE IF NOT EXISTS wave_reviews (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wave_id TEXT NOT NULL,
    cluster_id TEXT,
    change_id TEXT NOT NULL,
    reviewer TEXT NOT NULL,
    verdict TEXT NOT NULL,
    reasons TEXT NOT NULL DEFAULT '[]',
    round INTEGER NOT NULL,
    at INTEGER NOT NULL,
    FOREIGN KEY (wave_id) REFERENCES wave_ledger(wave_id) ON DELETE CASCADE
  )`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wave_reviews_wave ON wave_reviews(wave_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_wave_reviews_change ON wave_reviews(change_id)`);
}

function nowMs() { return Date.now(); }
function nowIso() { return new Date().toISOString(); }
function db() { return getWaveDb(); }

/** 生成下一个波次 ID：wave-YYYY-MM-DD-NN */
export function nextWaveId(existingWaves = []) {
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, "-");
  const prefix = `wave-${today}-`;
  let maxN = 0;
  for (const w of existingWaves) {
    if (w.startsWith(prefix)) {
      const n = parseInt(w.slice(prefix.length), 10);
      if (Number.isFinite(n)) maxN = Math.max(maxN, n);
    }
  }
  return `${prefix}${(maxN + 1).toString().padStart(2, "0")}`;
}

/** 读取波次主记录 */
export function getWaveLedger(waveId) {
  const row = db().prepare("SELECT * FROM wave_ledger WHERE wave_id = ?").get(waveId);
  if (!row) return null;
  return {
    waveId: row.wave_id,
    startedAt: new Date(row.started_at).toISOString(),
    capacity: row.capacity,
    wipLimit: row.wip_limit,
    status: row.status,
    escalationConfig: JSON.parse(row.escalation_config || "{}"),
    closedAt: row.closed_at ? new Date(row.closed_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
    fleetId: row.fleet_id ?? null,
  };
}

/** 写入/更新波次主记录 */
function upsertWaveLedgerRow(waveId, data) {
  const now = nowMs();
  const row = db().prepare("SELECT 1 FROM wave_ledger WHERE wave_id = ?").get(waveId);
  if (row) {
    db().prepare(`
      UPDATE wave_ledger SET
        capacity = ?, wip_limit = ?, status = ?,
        escalation_config = ?, closed_at = ?, updated_at = ?, fleet_id = ?
      WHERE wave_id = ?
    `).run(
      data.capacity, data.wipLimit, data.status,
      JSON.stringify(data.escalationConfig || {}),
      data.closedAt ? new Date(data.closedAt).getTime() : null,
      now, data.fleetId ?? null, waveId
    );
  } else {
    db().prepare(`
      INSERT INTO wave_ledger (wave_id, started_at, capacity, wip_limit, status, escalation_config, closed_at, created_at, updated_at, fleet_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      waveId,
      data.startedAt ? new Date(data.startedAt).getTime() : nowMs(),
      data.capacity,
      data.wipLimit,
      data.status,
      JSON.stringify(data.escalationConfig || {}),
      data.closedAt ? new Date(data.closedAt).getTime() : null,
      now,
      now,
      data.fleetId ?? null
    );
  }
}

/** 列出波次；fleetId 给定时只看该舰队（无归属波次不出现在任何舰队看板） */
export function listWaves({ fleetId = null } = {}) {
  // No try/catch here on purpose: a ledger that cannot open is NOT "no waves".
  // Swallowing the error made an unconfigured host look like an empty board —
  // exactly the failure getWaveDb()'s fail-fast exists to surface. Callers that
  // legitimately render before configuration use buildWaveBlock's own catch.
  const rows = fleetId
    ? db().prepare("SELECT wave_id FROM wave_ledger WHERE fleet_id = ? ORDER BY created_at DESC").all(fleetId)
    : db().prepare("SELECT wave_id FROM wave_ledger ORDER BY created_at DESC").all();
  return rows.map(r => r.wave_id);
}

/** 创建新波次（自动生成 ID 或指定）；fleetId 归属该舰队，同舰队同时只允许一支 open 波次 */
export function createWave({ capacity = 3, wipMultiplier = 2, customId = null, fleetId = null } = {}) {
  if (fleetId) {
    const open = listWaves({ fleetId }).filter((wid) => {
      const l = getWaveLedger(wid);
      return l && l.status === "open";
    });
    if (open.length) {
      throw new Error(
        `Fleet ${fleetId} already has an open wave ${open[0]}; close it before opening another`,
      );
    }
  }
  const existing = listWaves();
  const waveId = customId ?? nextWaveId(existing);
  const now = nowIso();
  const ledger = {
    waveId,
    startedAt: now,
    capacity,
    wipLimit: capacity * wipMultiplier,
    clusters: [],
    claims: [],
    escalations: [],
    status: "open",
    fleetId,
    escalationConfig: ESCALATION_CATEGORIES.reduce((acc, cat) => {
      acc[cat] = "record-and-continue";
      return acc;
    }, {}),
  };
  upsertWaveLedgerRow(waveId, ledger);
  return getWaveLedger(waveId);
}

/** 配置本波次的升级处置（覆盖默认）；非法处置模式点名拒绝 */
export function setWaveEscalationConfig(waveId, config) {
  const ledger = getWaveLedger(waveId);
  if (!ledger) throw new Error(`Wave ${waveId} not found`);
  for (const [cat, mode] of Object.entries(config)) {
    if (!ON_ESCALATION_MODES.includes(mode)) {
      throw new Error(`Invalid onEscalation mode: ${mode} (for category ${cat})`);
    }
    if (!ESCALATION_CATEGORIES.includes(cat)) {
      throw new Error(`Invalid escalation category: ${cat}`);
    }
  }
  ledger.escalationConfig = { ...ledger.escalationConfig, ...config };
  upsertWaveLedgerRow(waveId, ledger);
  return ledger.escalationConfig;
}

/** 记录分簇结果 */
export function setWaveClusters(waveId, clusters) {
  const ledger = getWaveLedger(waveId);
  if (!ledger) throw new Error(`Wave ${waveId} not found`);

  const now = nowMs();
  // 删除旧簇
  db().prepare("DELETE FROM wave_clusters WHERE wave_id = ?").run(waveId);

  const stmt = db().prepare(`
    INSERT INTO wave_clusters (wave_id, cluster_id, change_ids, target_repo, shared_files, width, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const inserted = clusters.map((c, i) => {
    const clusterId = c.clusterId ?? `C${i + 1}`;
    stmt.run(waveId, clusterId, JSON.stringify(c.changeIds ?? []), c.targetRepo ?? null,
      JSON.stringify(c.sharedFiles ?? []), c.width ?? c.changeIds?.length ?? 1, "ready", now);
    return {
      clusterId,
      changeIds: c.changeIds ?? [],
      targetRepo: c.targetRepo,
      sharedFiles: c.sharedFiles ?? [],
      width: c.width ?? c.changeIds?.length ?? 1,
      status: "ready",
      createdAt: nowIso(),
    };
  });
  return inserted;
}

/** 领取分簇（簇锁：同簇同一时刻仅允许一名 active 实施岗） */
export function claimCluster(waveId, clusterId, agent, role, branch) {
  const ledger = getWaveLedger(waveId);
  if (!ledger) throw new Error(`Wave ${waveId} not found`);
  if (role !== "implementer") {
    throw new Error(`claimCluster only locks implementer posts (got role="${role}")`);
  }

  const cluster = db().prepare("SELECT * FROM wave_clusters WHERE wave_id = ? AND cluster_id = ?").get(waveId, clusterId);
  if (!cluster) throw new Error(`Cluster ${clusterId} not found in wave ${waveId}`);

  // 检查簇锁：同簇只允许一个 active claim（无论 role），第二个领取者必须被拒
  const existingClaim = db().prepare(`
    SELECT * FROM wave_claims
    WHERE wave_id = ? AND cluster_id = ? AND status = 'active'
  `).get(waveId, clusterId);
  if (existingClaim) {
    throw new Error(
      `Cluster ${clusterId} already locked by ${existingClaim.agent} (${existingClaim.role}) since ${new Date(existingClaim.started_at).toISOString()}`
    );
  }

  const now = nowMs();
  db().prepare(`
    INSERT INTO wave_claims (wave_id, cluster_id, agent, role, branch, started_at, status)
    VALUES (?, ?, ?, ?, ?, ?, 'active')
  `).run(waveId, clusterId, agent, role, branch ?? null, now);

  db().prepare("UPDATE wave_clusters SET status = 'claimed' WHERE wave_id = ? AND cluster_id = ?").run(waveId, clusterId);

  return {
    clusterId, agent, role, branch,
    startedAt: nowIso(),
    status: "active",
  };
}

/** 释放分簇（实施完成/阻塞/合并后） */
export function releaseCluster(waveId, clusterId, agent, status = "released") {
  const ledger = getWaveLedger(waveId);
  if (!ledger) throw new Error(`Wave ${waveId} not found`);

  const claim = db().prepare(`
    SELECT * FROM wave_claims
    WHERE wave_id = ? AND cluster_id = ? AND agent = ? AND status = 'active'
  `).get(waveId, clusterId, agent);
  if (!claim) throw new Error(`No active claim for ${agent} on cluster ${clusterId}`);

  const now = nowMs();
  db().prepare(`
    UPDATE wave_claims SET status = ?, released_at = ? WHERE id = ?
  `).run(status, now, claim.id);

  const cluster = db().prepare("SELECT * FROM wave_clusters WHERE wave_id = ? AND cluster_id = ?").get(waveId, clusterId);
  if (cluster) {
    db().prepare("UPDATE wave_clusters SET status = ? WHERE wave_id = ? AND cluster_id = ?")
      .run(status === "merged" ? "merged" : "ready", waveId, clusterId);
  }
  return { ...claim, status, releasedAt: nowIso() };
}

/** 记录升级 */
export function recordEscalation(waveId, esc) {
  const ledger = getWaveLedger(waveId);
  if (!ledger) throw new Error(`Wave ${waveId} not found`);

  const onEscalation = esc.onEscalation ?? ledger.escalationConfig?.[esc.category] ?? "record-and-continue";

  // 检查 category 合法性
  if (!ESCALATION_CATEGORIES.includes(esc.category)) {
    throw new Error(`Invalid escalation category: ${esc.category}`);
  }
  // 检查 onEscalation 合法性
  if (!ON_ESCALATION_MODES.includes(onEscalation)) {
    throw new Error(`Invalid onEscalation mode: ${onEscalation}`);
  }

  db().prepare(`
    INSERT INTO wave_escalations (wave_id, cluster_id, change_id, category, severity, payload, on_escalation, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?)
  `).run(waveId, esc.clusterId ?? null, esc.changeId ?? null, esc.category, esc.severity ?? "high", esc.payload, onEscalation, nowMs());

  const row = db().prepare(
    "SELECT * FROM wave_escalations WHERE wave_id = ? ORDER BY id DESC LIMIT 1"
  ).get(waveId);

  return {
    id: row.id,
    waveId,
    clusterId: esc.clusterId ?? null,
    changeId: esc.changeId ?? null,
    category: esc.category,
    severity: esc.severity ?? "high",
    payload: esc.payload,
    onEscalation,
    status: "open",
    createdAt: nowIso(),
  };
}

/** 解决升级 */
export function resolveEscalation(waveId, escId, resolution) {
  const esc = db().prepare("SELECT * FROM wave_escalations WHERE wave_id = ? AND id = ?").get(waveId, escId);
  if (!esc) throw new Error(`Escalation ${escId} not found`);

  const now = nowMs();
  db().prepare(`
    UPDATE wave_escalations SET status = 'resolved', resolved_at = ?, resolution = ? WHERE id = ?
  `).run(now, resolution, escId);

  return { ...esc, status: "resolved", resolvedAt: nowIso(), resolution };
}

/** 关闭波次 */
export function closeWave(waveId) {
  const ledger = getWaveLedger(waveId);
  if (!ledger) throw new Error(`Wave ${waveId} not found`);
  const now = nowMs();
  db().prepare(`
    UPDATE wave_ledger SET status = 'closed', closed_at = ?, updated_at = ? WHERE wave_id = ?
  `).run(now, now, waveId);
  return getWaveLedger(waveId);
}

/** 查询：某 change 是否已在某波次被领取 */
export function findChangeClaim(waveId, changeId) {
  const ledger = getWaveLedger(waveId);
  if (!ledger) return null;
  const cluster = db().prepare(`
    SELECT * FROM wave_clusters WHERE wave_id = ? AND json_extract(change_ids, '$') LIKE ?
  `).get(waveId, `%${changeId}%`); // 简化匹配，实际用 json_each
  if (!cluster) return null;
  const claim = db().prepare(`
    SELECT * FROM wave_claims WHERE wave_id = ? AND cluster_id = ? AND status = 'active'
  `).get(waveId, cluster.cluster_id);
  return claim ? { clusterId: cluster.cluster_id, ...claim } : null;
}

/** 查询：某 change 是否在两个不同簇被 claim（冲突） */
export function findChangeDualClaim(waveId, changeId) {
  const ledger = getWaveLedger(waveId);
  if (!ledger) return null;
  const clusters = db().prepare(`
    SELECT * FROM wave_clusters WHERE wave_id = ? AND change_ids LIKE ?
  `).all(waveId, `%${changeId}%`);
  if (clusters.length <= 1) return null;
  const claims = clusters.map(c =>
    db().prepare("SELECT * FROM wave_claims WHERE wave_id = ? AND cluster_id = ? AND status = 'active'").get(waveId, c.cluster_id)
  ).filter(Boolean);
  return {
    changeId,
    clusters: clusters.map(c => c.cluster_id),
    claims,
  };
}

/** 查询：本波次所有 open escalations */
export function listOpenEscalations(waveId) {
  const ledger = getWaveLedger(waveId);
  if (!ledger) return [];
  return db().prepare("SELECT * FROM wave_escalations WHERE wave_id = ? AND status = 'open'").all(waveId)
    .map(e => ({ ...e, createdAt: new Date(e.created_at).toISOString() }));
}

/** 查询：需人工裁决的升级 */
export function listBlockingEscalations(waveId) {
  const open = listOpenEscalations(waveId);
  return open.filter(e => e.on_escalation === "block-until-human");
}

// ── 审核留痕（workbench 1.2 / 1.3） ─────────────────────────────────────────
export const REVIEW_VERDICTS = Object.freeze(["pass", "block"]);

/** 记一次审核表态。round 按 (wave, change) 自增；block 必须带至少一条理由。 */
export function recordReview(waveId, { clusterId = null, changeId, reviewer, verdict, reasons = [] } = {}) {
  const ledger = getWaveLedger(waveId);
  if (!ledger) throw new Error(`Wave ${waveId} not found`);
  if (!changeId || typeof changeId !== "string") throw new Error("recordReview requires changeId");
  if (!REVIEW_VERDICTS.includes(verdict)) throw new Error(`Invalid verdict: ${verdict} (want ${REVIEW_VERDICTS.join("|")})`);
  if (!Array.isArray(reasons)) throw new Error("reasons must be an array of strings");
  if (verdict === "block" && reasons.length === 0) {
    throw new Error("block verdict requires at least one reason — 打回必须说清为什么，否则下一轮无从下手");
  }

  const prev = db().prepare(
    "SELECT MAX(round) AS r FROM wave_reviews WHERE wave_id = ? AND change_id = ?"
  ).get(waveId, changeId);
  const round = (prev?.r ?? 0) + 1;

  const now = nowMs();
  db().prepare(`
    INSERT INTO wave_reviews (wave_id, cluster_id, change_id, reviewer, verdict, reasons, round, at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(waveId, clusterId, changeId, reviewer ?? "reviewer", verdict, JSON.stringify(reasons), round, now);

  return { waveId, clusterId, changeId, reviewer, verdict, reasons, round, at: now };
}

/** 只读投影：某波次（或某 change）的全部审核记录，按 round 升序。 */
export function listReviews(waveId, { changeId = null } = {}) {
  const sql = changeId
    ? "SELECT * FROM wave_reviews WHERE wave_id = ? AND change_id = ? ORDER BY round"
    : "SELECT * FROM wave_reviews WHERE wave_id = ? ORDER BY change_id, round";
  const rows = db().prepare(sql).all(...(changeId ? [waveId, changeId] : [waveId]));
  return rows.map((r) => ({
    id: r.id,
    waveId: r.wave_id,
    clusterId: r.cluster_id,
    changeId: r.change_id,
    reviewer: r.reviewer,
    verdict: r.verdict,
    reasons: safeParseArr(r.reasons),
    round: r.round,
    at: r.at,
  }));
}

function safeParseArr(raw) {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

// ── 只读投影（console wave 泳道用） ─────────────────────────────────────────
export function listWaveClusters(waveId) {
  return db().prepare("SELECT * FROM wave_clusters WHERE wave_id = ? ORDER BY id").all(waveId);
}

export function listWaveClaims(waveId) {
  return db().prepare("SELECT * FROM wave_claims WHERE wave_id = ? ORDER BY id").all(waveId);
}

export { ESCALATION_CATEGORIES, ON_ESCALATION_MODES };