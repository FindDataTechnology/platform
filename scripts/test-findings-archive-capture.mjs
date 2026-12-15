// findings 采集闭环判据（add-findings-capture-loop 1.2）。
// 归档前从真实 sqlite 台账采集 block 判词 / 失败 gate 检查 / 升级事件，
// 经 findings-loop 纯函数分级后写一条 drive.improvement_findings wave 事件；
// 覆盖负向对照（pass 不写）、幂等（重复采集不写第二条）、畸形 JSON 只告警跳过、
// report-only 只打印不写，以及采集抛错不阻断归档（真入口 + 假 npx/git 夹具）。
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  collectChangeFindings,
  hasCaptureForChange,
  captureFindingsBeforeArchive,
} from "./tide-archive-sweep.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const SWEEP = path.join(HERE, "tide-archive-sweep.mjs");

const hasSqlite3 = spawnSync("sqlite3", ["-version"], { encoding: "utf8" }).status === 0;
const SQLITE_SKIP = hasSqlite3 ? false : "sqlite3 CLI unavailable — archive-sweep queries sqlite directly";

const DDL = `
CREATE TABLE task_ledger (task_id TEXT PRIMARY KEY, change_id TEXT);
CREATE TABLE wave_reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  change_id TEXT NOT NULL,
  verdict TEXT NOT NULL,
  reasons TEXT NOT NULL DEFAULT '[]',
  at INTEGER NOT NULL
);
CREATE TABLE task_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  at INTEGER NOT NULL
);
CREATE TABLE wave_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  wave_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  at INTEGER NOT NULL
);
`;

const lit = (value) => `'${String(value ?? "").replace(/'/g, "''")}'`;
const jlit = (value) => lit(JSON.stringify(value));

function runSql(dbPath, statement) {
  return execFileSync("sqlite3", ["-cmd", ".timeout 5000", dbPath, statement], {
    encoding: "utf8",
    maxBuffer: 16 << 20,
  }).trim();
}

function makeSql(dbPath) {
  return (q) => {
    const out = runSql(dbPath, q);
    return out ? out.split("\n") : [];
  };
}

function makeDb() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tide-findings-capture-"));
  const dbPath = path.join(dir, "tide.db");
  runSql(dbPath, DDL);
  return { dir, dbPath, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function waveEventRows(sql, kind = "drive.improvement_findings") {
  const rows = sql(`SELECT hex(detail) FROM wave_events WHERE kind=${lit(kind)} ORDER BY id ASC`);
  return rows.map((hex) => JSON.parse(Buffer.from(hex, "hex").toString("utf8")));
}

function seedReview(sql, changeId, verdict, reasons, at) {
  sql(
    `INSERT INTO wave_reviews (change_id, verdict, reasons, at) VALUES (${lit(changeId)}, ${lit(verdict)}, ${lit(JSON.stringify(reasons))}, ${Number(at)})`,
  );
}

function seedTaskEvent(sql, taskId, kind, detail, at) {
  const detailText = typeof detail === "string" ? detail : JSON.stringify(detail);
  sql(
    `INSERT INTO task_events (task_id, kind, detail, at) VALUES (${lit(taskId)}, ${lit(kind)}, ${lit(detailText)}, ${Number(at)})`,
  );
}

function seedTask(sql, taskId, changeId) {
  sql(`INSERT INTO task_ledger (task_id, change_id) VALUES (${lit(taskId)}, ${lit(changeId)})`);
}

test("block 判词 + 失败 gate 检查 + 升级事件被分级写入一条 drive.improvement_findings", { skip: SQLITE_SKIP }, () => {
  const { dbPath, cleanup } = makeDb();
  try {
    const sql = makeSql(dbPath);
    const cid = "c-capture";
    seedTask(sql, "c-capture--1", cid);
    seedReview(sql, cid, "block", ["BLOCK1 无CI: git ls-remote 空", "NIT 文案"], 1000);
    seedReview(sql, cid, "pass", ["looks good"], 1100);
    seedTaskEvent(
      sql,
      "c-capture--1",
      "task.gate",
      {
        verdict: "fail",
        checks: [
          { id: "acceptance", status: "fail", reason: "node --test exit code 1" },
          { id: "ci", status: "pass", reason: null },
        ],
      },
      2000,
    );
    seedTaskEvent(sql, "c-capture--1", "task.escalated", { reason: "verdict-idempotent", verdict: "block", streak: 3 }, 3000);

    const findings = collectChangeFindings({ sql, changeId: cid, now: 9000 });
    const sources = new Set(findings.map((f) => f.source));
    assert.ok(sources.has("review"), "含 review 来源");
    assert.ok(sources.has("gate"), "含 gate 来源");
    assert.ok(sources.has("escalation"), "含 escalation 来源");
    assert.ok(!findings.some((f) => f.text.includes("looks good")), "pass 判词不产 finding");
    assert.ok(!findings.some((f) => f.text.startsWith("ci:")), "status=pass 的检查不产 finding");
    for (const f of findings) {
      assert.ok(["blocker", "should-fix", "nit"].includes(f.severity), `severity 合法: ${f.severity}`);
      assert.equal(f.changeId, cid);
    }
    assert.equal(findings.find((f) => f.source === "review" && f.text.startsWith("BLOCK1")).severity, "blocker");
    assert.equal(findings.find((f) => f.source === "review" && f.text.startsWith("NIT")).severity, "nit");
    assert.equal(findings.find((f) => f.source === "gate").severity, "blocker", "无前缀 gate 默认 blocker");

    const result = captureFindingsBeforeArchive({ sql, changeId: cid, now: 9000 });
    assert.equal(result.written, true);
    assert.equal(result.count, findings.length);

    const rows = waveEventRows(sql);
    assert.equal(rows.length, 1, "每 change 至多一条事件");
    assert.equal(rows[0].changeId, cid);
    assert.equal(rows[0].findings.length, findings.length);
    for (const f of rows[0].findings) {
      assert.ok(["blocker", "should-fix", "nit"].includes(f.severity));
    }
    assert.equal(typeof rows[0].capturedAt, "string");
    assert.match(rows[0].capturedAt, /^\d{4}-\d{2}-\d{2}T/);
    const raw = sql("SELECT wave_id FROM wave_events WHERE kind='drive.improvement_findings'")[0];
    assert.equal(raw, "drive");
  } finally {
    cleanup();
  }
});

test("只有 pass 判词/全 pass gate 的 change 不写事件（负向对照）", { skip: SQLITE_SKIP }, () => {
  const { dbPath, cleanup } = makeDb();
  try {
    const sql = makeSql(dbPath);
    const cid = "c-pass-only";
    seedTask(sql, "c-pass-only--1", cid);
    seedReview(sql, cid, "pass", ["all good"], 1000);
    seedTaskEvent(
      sql,
      "c-pass-only--1",
      "task.gate",
      { verdict: "pass", checks: [{ id: "acceptance", status: "pass" }, { id: "ci", status: "pass" }] },
      2000,
    );

    const result = captureFindingsBeforeArchive({ sql, changeId: cid, now: 9000 });
    assert.deepEqual(result, { written: false, count: 0 });
    assert.equal(sql("SELECT COUNT(*) FROM wave_events").length, 1);
    assert.equal(sql("SELECT COUNT(*) FROM wave_events")[0], "0", "不得写任何 wave_events 行");
  } finally {
    cleanup();
  }
});

test("同一 change 重复采集幂等：不写第二条，另一 change 不受影响", { skip: SQLITE_SKIP }, () => {
  const { dbPath, cleanup } = makeDb();
  try {
    const sql = makeSql(dbPath);
    const cid = "c-idem";
    seedReview(sql, cid, "block", ["MUST1 验证链未到真判定环"], 1000);

    const first = captureFindingsBeforeArchive({ sql, changeId: cid, now: 9000 });
    assert.equal(first.written, true);
    assert.equal(hasCaptureForChange({ sql, changeId: cid }), true);
    assert.equal(hasCaptureForChange({ sql, changeId: "other-change" }), false);

    const second = captureFindingsBeforeArchive({ sql, changeId: cid, now: 9100 });
    assert.equal(second.written, false);
    assert.equal(second.skipped, true);
    assert.equal(waveEventRows(sql).length, 1, "重复采集后仍只有一条事件");
  } finally {
    cleanup();
  }
});

test("畸形 JSON 行只告警跳过，不中断其余有效 findings 的采集", { skip: SQLITE_SKIP }, () => {
  const { dbPath, cleanup } = makeDb();
  try {
    const sql = makeSql(dbPath);
    const cid = "c-malformed";
    seedTask(sql, "c-malformed--1", cid);
    // 畸形 reasons JSON + 一条有效 block 判词
    seedReview(sql, cid, "block", ["SHOULD FIX 补负例"], 1000);
    sql(
      `INSERT INTO wave_reviews (change_id, verdict, reasons, at) VALUES (${lit(cid)}, 'block', 'not-json', 1100)`,
    );
    // 畸形 gate detail + 一条有效失败检查
    seedTaskEvent(sql, "c-malformed--1", "task.gate", "{broken", 1200);
    seedTaskEvent(
      sql,
      "c-malformed--1",
      "task.gate",
      { verdict: "block", checks: [{ id: "openspec", status: "fail", reason: "strict red" }] },
      1300,
    );

    const warns = [];
    const findings = collectChangeFindings({ sql, changeId: cid, now: 9000, warn: (m) => warns.push(m) });
    assert.ok(warns.length >= 2, `应告警畸形行，实际: ${JSON.stringify(warns)}`);
    assert.equal(findings.length, 2, "两条有效证据各产一条 finding");
    assert.ok(findings.some((f) => f.source === "review"));
    assert.ok(findings.some((f) => f.source === "gate"));
  } finally {
    cleanup();
  }
});

test("hasCaptureForChange 忽略畸形历史事件行，不抛错", { skip: SQLITE_SKIP }, () => {
  const { dbPath, cleanup } = makeDb();
  try {
    const sql = makeSql(dbPath);
    sql(`INSERT INTO wave_events (wave_id, kind, detail, at) VALUES ('drive', 'drive.improvement_findings', 'not-json', 1)`);
    sql(
      `INSERT INTO wave_events (wave_id, kind, detail, at) VALUES ('drive', 'drive.improvement_findings', ${lit(
        JSON.stringify({ changeId: "c-real", findings: [] }),
      )}, 2)`,
    );
    assert.equal(hasCaptureForChange({ sql, changeId: "c-real" }), true);
    assert.equal(hasCaptureForChange({ sql, changeId: "c-absent" }), false);
  } finally {
    cleanup();
  }
});

// ── CLI 夹具（真入口：spawn node scripts/tide-archive-sweep.mjs）──────────────
function makeCliFixture({ changeId, dbSetup, breakReviews = false }) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tide-archive-sweep-cli-"));
  const repo = path.join(dir, "repo");
  const binDir = path.join(dir, "bin");
  const dbPath = path.join(dir, "tide.db");
  mkdirSync(path.join(repo, "openspec", "changes", changeId), { recursive: true });
  mkdirSync(path.join(repo, "openspec", "changes", "archive"), { recursive: true });
  mkdirSync(path.join(repo, "openspec", "specs"), { recursive: true });
  mkdirSync(binDir, { recursive: true });

  const npx = `#!/bin/sh
if [ "$2" = "archive" ] && [ -n "$3" ]; then
  mkdir -p "$TIDE_ARCHIVE_REPO/openspec/changes/archive"
  mv "$TIDE_ARCHIVE_REPO/openspec/changes/$3" "$TIDE_ARCHIVE_REPO/openspec/changes/archive/2026-01-01-$3"
fi
exit 0
`;
  const git = "#!/bin/sh\nexit 0\n";
  writeFileSync(path.join(binDir, "npx"), npx);
  writeFileSync(path.join(binDir, "git"), git);
  chmodSync(path.join(binDir, "npx"), 0o755);
  chmodSync(path.join(binDir, "git"), 0o755);

  runSql(dbPath, DDL);
  const sql = makeSql(dbPath);
  if (breakReviews) {
    // 让 wave_reviews 查询在运行期抛错（no such table），而其余前置查询正常。
    sql("DROP TABLE wave_reviews");
    sql("CREATE VIEW wave_reviews AS SELECT id, change_id, verdict, reasons, at FROM missing_table_for_failure");
  }
  dbSetup(sql);

  const env = {
    ...process.env,
    TIDE_ARCHIVE_REPO: repo,
    TIDE_DB: dbPath,
    PATH: `${binDir}:${process.env.PATH || ""}:/usr/bin:/bin:/usr/sbin:/sbin`,
  };
  const run = (args) => spawnSync(process.execPath, [SWEEP, ...args], { cwd: repo, env, encoding: "utf8" });

  const cleanup = () => {
    rmSync(dir, { recursive: true, force: true });
    try {
      for (const name of readdirSync("/tmp")) {
        if (name.startsWith("openspec-backup-") && name.endsWith(`-${changeId}`)) {
          rmSync(path.join("/tmp", name), { recursive: true, force: true });
        }
      }
    } catch {
      // /tmp cleanup is best-effort
    }
  };
  return { repo, dbPath, sql, run, cleanup };
}

test("report-only 只打印将采集的 change 与条数，不写 wave_events", { skip: SQLITE_SKIP }, () => {
  const changeId = `c-report-${process.pid}`;
  const fx = makeCliFixture({
    changeId,
    dbSetup(sql) {
      sql(`INSERT INTO task_ledger (task_id, change_id) VALUES (${lit(`${changeId}--1`)}, ${lit(changeId)})`);
      seedReview(sql, changeId, "block", ["BLOCK1 无CI"], 1000);
    },
  });
  try {
    // 卡片状态查询需要 status 列；DDL 里没有，用 ALTER 补齐（与真实 task_ledger 对齐）。
    fx.sql(`ALTER TABLE task_ledger ADD COLUMN status TEXT DEFAULT 'done'`);
    const r = fx.run([]);
    assert.equal(r.status, 1, "report-only 有 ready change 时 rc=1");
    assert.match(r.stdout, new RegExp(`findings ${changeId}: 1 将采集`));
    assert.match(r.stdout, /report-only/);
    assert.equal(fx.sql("SELECT COUNT(*) FROM wave_events")[0], "0", "report-only 不得写任何 wave_events 行");
  } finally {
    fx.cleanup();
  }
});

test("采集抛错只告警，归档继续（--apply 假 npx/git 夹具）", { skip: SQLITE_SKIP }, () => {
  const changeId = `c-fail-${process.pid}`;
  const fx = makeCliFixture({
    changeId,
    breakReviews: true,
    dbSetup(sql) {
      sql(`ALTER TABLE task_ledger ADD COLUMN status TEXT DEFAULT 'done'`);
      sql(`INSERT INTO task_ledger (task_id, change_id) VALUES (${lit(`${changeId}--1`)}, ${lit(changeId)})`);
    },
  });
  try {
    const r = fx.run(["--apply", "--json"]);
    assert.equal(r.status, 0, `归档流程不应被采集失败阻断: ${r.stderr}`);
    assert.match(r.stderr, /采集 findings 失败/);
    const out = JSON.parse(r.stdout);
    assert.equal(out.archived, 1);
    assert.equal(out.failures.length, 0);
    const archivedNames = readdirSync(path.join(fx.repo, "openspec", "changes", "archive"));
    assert.ok(archivedNames.includes(`2026-01-01-${changeId}`), "change 目录应已被归档");
    assert.equal(fx.sql("SELECT COUNT(*) FROM wave_events")[0], "0", "采集失败时不得写 event");
  } finally {
    fx.cleanup();
  }
});