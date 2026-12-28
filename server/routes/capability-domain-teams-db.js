// Capability-domain team persistence (yizuo-cluster · us-yzc-compose-team +
// us-yzc-iterate-without-rebuild).
//
// 存储口径与 clusters-db / blueprints-db 一致：PG-first（clusters schema，
// 基线表由 scripts/platform-pg-migrate.sql 幂等建好），node --test 夹具模式
// 可注入临时 sqlite 文件（真实落盘，测试里跨重开验证持久化）。
// 表里存成员绑定（members JSON，含成员级 dutySince）与值守态（status / duty JSON）。
// 编排变更记录存 capability_domain_team_changes（每次增删成员/换域追加一条不可变
// 记录，带操作者 operator、理由 reason、时间与 before/after，seq 按团队递增）。

import Database from "better-sqlite3";
import path from "node:path";
import fs from "node:fs";
import { storeDir } from "../../paths.js";
import { openPlatformStore } from "../../lib/platform-store.js";
import { sqliteTestMode } from "../../lib/platform-pg-url.js";
import { CAPABILITY_DOMAIN_TEAM_SCHEMA } from "../../lib/capability-domain-team.js";

function deserialize(row) {
  if (!row) return null;
  return {
    schema: CAPABILITY_DOMAIN_TEAM_SCHEMA,
    id: row.id,
    name: row.name,
    status: row.status || "stopped",
    duty: row.duty ? JSON.parse(row.duty) : null,
    members: JSON.parse(row.members || "[]"),
    ownerEmail: row.owner_email ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function deserializeChange(row) {
  if (!row) return null;
  return {
    id: row.id,
    teamId: row.team_id,
    seq: Number(row.seq),
    action: row.action,
    operator: row.operator,
    reason: row.reason,
    memberId: row.member_id ?? null,
    role: row.role ?? null,
    domain: row.domain ?? null,
    at: row.at,
    before: row.before_json ? JSON.parse(row.before_json) : null,
    after: row.after_json ? JSON.parse(row.after_json) : null,
  };
}

export function createCapabilityDomainTeamDatabase({ file, allowSqliteFile = false } = {}) {
  const dbPath = file || path.join(storeDir("data"), "capability-domain-teams.db");
  // 显式 file 只作为测试夹具（或显式 allowSqliteFile 的离线迁移源）。
  const testFixture = Boolean(file) && (
    allowSqliteFile
    || (sqliteTestMode(process.env) && String(process.env.PLATFORM_ALLOW_PG_IN_TESTS ?? "") !== "1")
  );
  if (file && !testFixture) {
    throw new Error("explicit SQLite file is only allowed as a test fixture (NODE_TEST_CONTEXT / PLATFORM_ALLOW_SQLITE_TESTS=1) or with allowSqliteFile: true");
  }
  if (file && testFixture) {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }
  const store = testFixture
    ? { db: new Database(dbPath), backend: "sqlite" }
    : openPlatformStore({ kind: "clusters", sqlitePath: dbPath });
  const db = store.db;

  if (store.backend === "sqlite") {
    db.pragma("journal_mode = WAL");
    db.exec(`CREATE TABLE IF NOT EXISTS capability_domain_teams (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      members TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'stopped',
      duty TEXT,
      owner_email TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`);
    db.exec(
      `CREATE INDEX IF NOT EXISTS idx_capability_domain_teams_owner ON capability_domain_teams(owner_email, created_at DESC)`,
    );
    db.exec(`CREATE TABLE IF NOT EXISTS capability_domain_team_changes (
      id TEXT PRIMARY KEY,
      team_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      action TEXT NOT NULL,
      operator TEXT NOT NULL,
      reason TEXT NOT NULL,
      member_id TEXT,
      role TEXT,
      domain TEXT,
      at TEXT NOT NULL,
      before_json TEXT,
      after_json TEXT
    )`);
    db.exec(
      `CREATE UNIQUE INDEX IF NOT EXISTS ux_capability_domain_team_changes_team_seq ON capability_domain_team_changes(team_id, seq)`,
    );
  }
  // PG：clusters.capability_domain_teams 与 clusters.capability_domain_team_changes
  // 由 platform-pg-migrate.sql / platform-store 的 cell schema 对账幂等建好。

  return {
    backend: store.backend,

    create(team, { ownerEmail = null } = {}) {
      const createdAt = team.createdAt || new Date().toISOString();
      const updatedAt = team.updatedAt || createdAt;
      const owner = ownerEmail ?? team.ownerEmail ?? null;
      db.prepare(
        `INSERT INTO capability_domain_teams (id, name, members, status, duty, owner_email, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        team.id,
        team.name,
        JSON.stringify(team.members ?? []),
        team.status || "stopped",
        team.duty ? JSON.stringify(team.duty) : null,
        owner,
        createdAt,
        updatedAt,
      );
      return { ...team, createdAt, updatedAt, ownerEmail: owner };
    },

    get(id) {
      const row = db.prepare(`SELECT * FROM capability_domain_teams WHERE id = ?`).get(id);
      return deserialize(row);
    },

    listByOwner(email) {
      return db
        .prepare(`SELECT * FROM capability_domain_teams WHERE owner_email = ? ORDER BY created_at DESC, id DESC`)
        .all(email)
        .map(deserialize);
    },

    update(team) {
      const updatedAt = team.updatedAt || new Date().toISOString();
      db.prepare(
        `UPDATE capability_domain_teams
            SET name = ?, members = ?, status = ?, duty = ?, updated_at = ?
          WHERE id = ?`,
      ).run(
        team.name,
        JSON.stringify(team.members ?? []),
        team.status || "stopped",
        team.duty ? JSON.stringify(team.duty) : null,
        updatedAt,
        team.id,
      );
      return this.get(team.id);
    },

    /** 追加一条编排变更记录（seq 在团队内从 1 递增），返回落盘后的完整记录。 */
    appendChange(record) {
      const teamId = record?.teamId ?? record?.team_id ?? null;
      if (!teamId) throw new Error("change record requires teamId");
      const maxRow = db
        .prepare(`SELECT COALESCE(MAX(seq), 0) AS max_seq FROM capability_domain_team_changes WHERE team_id = ?`)
        .get(teamId);
      const seq = Number(maxRow?.max_seq ?? 0) + 1;
      const id = record.id || `cdc_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
      const at = record.at || new Date().toISOString();
      db.prepare(
        `INSERT INTO capability_domain_team_changes
          (id, team_id, seq, action, operator, reason, member_id, role, domain, at, before_json, after_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        teamId,
        seq,
        record.action,
        record.operator,
        record.reason,
        record.memberId ?? null,
        record.role ?? null,
        record.domain ?? null,
        at,
        record.before ? JSON.stringify(record.before) : null,
        record.after ? JSON.stringify(record.after) : null,
      );
      return deserializeChange(
        db.prepare(`SELECT * FROM capability_domain_team_changes WHERE id = ?`).get(id),
      );
    },

    /** 按 seq 升序列出某团队的全部编排变更记录。 */
    listChanges(teamId) {
      return db
        .prepare(`SELECT * FROM capability_domain_team_changes WHERE team_id = ? ORDER BY seq ASC`)
        .all(teamId)
        .map(deserializeChange);
    },

    close() {
      db.close();
    },
  };
}

let teamDb = null;

export function getCapabilityDomainTeamDatabase() {
  if (!teamDb) teamDb = createCapabilityDomainTeamDatabase({});
  return teamDb;
}

export function setCapabilityDomainTeamDatabase(db) {
  teamDb = db;
}