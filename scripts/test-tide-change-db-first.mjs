// tide-change-db-first 1.1 判据（acceptance: changes-table-and-backfill）
//
// 覆盖 tasks.yaml 1.1 的验收：
//   * scripts/tide-pg-migrate.sql 定义 PG `changes` 表，9 列齐备且与
//     lib/tide-change-store.js 的 ensure DDL 逐字一致（真 SQLite 上建表核对列）；
//   * 状态机 draft→planned→executing→verifying→landing→landed→archived（旁路 cancelled）
//     主线合法、跳级/回退/终态迁移非法；setChangePhase 走真表拒绝非法迁移；
//   * 从 openspec/changes/* 与 archive 幂等回填：两次回填结果逐字段一致；
//     phase / blueprint_id / intent / acceptance / files_union / created_at/updated_at 完整；
//   * 回填不回退已推进的 phase / landed_sha，仅 PG 的行（无文件目录）保留不动。
//
// Run: node --test scripts/test-tide-change-db-first.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import yaml from "js-yaml";

import {
  ALL_CHANGE_PHASES,
  CHANGE_CANCELLED_PHASE,
  CHANGE_PHASES,
  CHANGES_INDEX_DDL,
  CHANGES_TABLE_DDL,
  ChangeStoreError,
  assertPhaseTransition,
  backfillChangesFromDisk,
  canTransitionPhase,
  changeRowFromDir,
  createChange,
  ensureChangesTable,
  getChange,
  isChangePhase,
  listChanges,
  setChangePhase,
} from "../lib/tide-change-store.js";
import {
  materializeChangeFromPgById,
  materializeMissingChangesFromPg,
  renderChangeFiles,
  renderChangeToDir,
} from "./tide-change-render.mjs";
import { planBuildableOf } from "./tide-drive.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// 真 SQLite 内存库 + PG `$n` 占位符适配器：store 的 SQL 在真库上执行（不是纯字符串断言）。
function makeSqliteDb() {
  const db = new Database(":memory:");
  return {
    db,
    async query(sql, params = []) {
      const ordered = [];
      const text = String(sql).replace(/\$(\d+)/g, (_m, n) => {
        ordered.push(params[Number(n) - 1]);
        return "?";
      });
      const stmt = db.prepare(text);
      if (stmt.reader) return { rows: stmt.all(...ordered) };
      stmt.run(...ordered);
      return { rows: [] };
    },
    close() {
      db.close();
    },
  };
}

function writeFiles(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const file = path.join(root, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
}

const PROPOSAL = `---
stories: [us-demo-story]
lane: deep
---

# Proposal: demo-change

## Stories

- us-demo-story

## Why

演示 change 的立案意图。
`;

const TASKS_YAML = `review_verify: combined
tasks:
  - id: "1.1"
    kind: implement
    role: tide-implementer
    change: demo-change
    harness: doubao
    files:
      - scripts/a.mjs
      - lib/b.js
    acceptance:
      - id: gate-a
        kind: command-succeeds
        command: node --test scripts/a.mjs
        note: |
          第一道验收。
        cls: codeable
  - id: "1.2"
    kind: implement
    role: tide-implementer
    change: demo-change
    needs: ["1.1"]
    harness: doubao
    files:
      - lib/b.js
      - scripts/test-a.mjs
    acceptance:
      - id: gate-b
        kind: command-succeeds
        command: node --test scripts/test-a.mjs
        cls: codeable
`;

const ACCEPTANCE_YAML = `# 两条验收场景
scenarios:
  - story: us-demo-story
    scenario: A1
    kind: command-succeeds
    command: node --test scripts/test-a.mjs
    expect: "pass"
  - story: us-demo-story
    scenario: A2
    kind: command-succeeds
    command: node --test scripts/test-a.mjs
    expect: "pass"
`;

// ── 1. 迁移 SQL / 表结构 ─────────────────────────────────────────────────────
test("tide-pg-migrate.sql：changes 表 9 列齐备，DDL 与 store ensure 一致，真 SQLite 可建表", () => {
  const sqlText = fs.readFileSync(path.join(REPO, "scripts", "tide-pg-migrate.sql"), "utf8");
  const tableMatch = sqlText.match(/CREATE TABLE IF NOT EXISTS changes \([\s\S]*?\n\);/);
  assert.ok(tableMatch, "scripts/tide-pg-migrate.sql 未定义 changes 表");
  const tableDdl = tableMatch[0].trim().replace(/;$/, "");
  assert.equal(
    tableDdl.trim(),
    CHANGES_TABLE_DDL.trim(),
    "migration 的 changes DDL 与 lib/tide-change-store.js 的 CHANGES_TABLE_DDL 漂移了",
  );
  assert.ok(sqlText.includes(`${CHANGES_INDEX_DDL};`), "migration 缺 idx_changes_phase 索引");

  const db = new Database(":memory:");
  db.exec(`${tableDdl}; ${CHANGES_INDEX_DDL};`);
  const cols = db.prepare("PRAGMA table_info(changes)").all().map((c) => c.name);
  assert.deepEqual(cols, [
    "change_id",
    "phase",
    "blueprint_id",
    "intent",
    "acceptance",
    "files_union",
    "created_at",
    "updated_at",
    "landed_sha",
  ]);
  const idx = db
    .prepare("PRAGMA index_list(changes)")
    .all()
    .map((r) => r.name);
  assert.ok(idx.includes("idx_changes_phase"), "changes 表缺 idx_changes_phase 索引");
  // CHECK 约束在真库上生效：非法 phase 插不进去
  assert.throws(() =>
    db
      .prepare(
        "INSERT INTO changes (change_id, phase, created_at, updated_at) VALUES ('bad', 'bogus', 1, 1)",
      )
      .run(),
  );
  db.close();
});

// ── 2. 状态机 ────────────────────────────────────────────────────────────────
test("状态机：主线 7 态顺序合法、cancelled 仅活跃态旁路、跳级/回退/终态非法", () => {
  assert.deepEqual([...CHANGE_PHASES], [
    "draft",
    "planned",
    "executing",
    "verifying",
    "landing",
    "landed",
    "archived",
  ]);
  assert.equal(CHANGE_CANCELLED_PHASE, "cancelled");

  for (let i = 0; i < CHANGE_PHASES.length - 1; i++) {
    assert.equal(canTransitionPhase(CHANGE_PHASES[i], CHANGE_PHASES[i + 1]), true, `${CHANGE_PHASES[i]} → ${CHANGE_PHASES[i + 1]}`);
  }
  for (const p of ["draft", "planned", "executing", "verifying", "landing"]) {
    assert.equal(canTransitionPhase(p, "cancelled"), true, `${p} → cancelled 旁路`);
  }
  for (const p of ["landed", "archived", "cancelled"]) {
    assert.equal(canTransitionPhase(p, "cancelled"), false, `${p} → cancelled 应非法`);
  }
  // rework / 退回 executing
  assert.equal(canTransitionPhase("verifying", "executing"), true);
  assert.equal(canTransitionPhase("landing", "executing"), true);
  // 跳级 / 终态后迁移 / 未知 phase
  assert.equal(canTransitionPhase("draft", "executing"), false);
  assert.equal(canTransitionPhase("planned", "landing"), false);
  assert.equal(canTransitionPhase("landed", "executing"), false);
  assert.equal(canTransitionPhase("archived", "draft"), false);
  assert.equal(canTransitionPhase("cancelled", "draft"), false);
  assert.equal(canTransitionPhase("bogus", "draft"), false);
  assert.equal(isChangePhase("bogus"), false);
  assert.throws(
    () => assertPhaseTransition("draft", "landed"),
    (e) => e instanceof ChangeStoreError && e.code === "change_phase_transition_invalid",
  );
});

test("setChangePhase 走真表：合法推进 + landed_sha 落库；非法迁移被拒且行不变", async () => {
  const db = makeSqliteDb();
  await ensureChangesTable({ db });
  const created = await createChange({ changeId: "ch-state", intent: "state machine" }, { db, now: () => 1000 });
  assert.equal(created.phase, "draft");
  assert.equal(created.created_at, 1000);

  // 跳级 draft → executing 必须被拒，且行保持 draft
  await assert.rejects(
    () => setChangePhase("ch-state", "executing", { db }),
    (e) => e.code === "change_phase_transition_invalid",
  );
  assert.equal((await getChange("ch-state", { db })).phase, "draft");

  await setChangePhase("ch-state", "planned", { db, now: () => 2000 });
  await setChangePhase("ch-state", "executing", { db, now: () => 3000 });
  await setChangePhase("ch-state", "verifying", { db, now: () => 3500 });
  // review 失败退回 executing（rework）
  await setChangePhase("ch-state", "executing", { db, now: () => 3600 });
  await setChangePhase("ch-state", "verifying", { db, now: () => 3700 });
  await setChangePhase("ch-state", "landing", { db, now: () => 4000 });
  // landing 红退回 executing 也合法
  await setChangePhase("ch-state", "executing", { db, now: () => 4100 });
  await setChangePhase("ch-state", "verifying", { db, now: () => 4200 });
  await setChangePhase("ch-state", "landing", { db, now: () => 4300 });
  const landed = await setChangePhase("ch-state", "landed", { db, landedSha: "abc123def", now: () => 5000 });
  assert.equal(landed.phase, "landed");
  assert.equal(landed.landed_sha, "abc123def");
  assert.equal(landed.updated_at, 5000);
  const archived = await setChangePhase("ch-state", "archived", { db, now: () => 6000 });
  assert.equal(archived.phase, "archived");
  // 终态后不可再迁移
  await assert.rejects(
    () => setChangePhase("ch-state", "executing", { db }),
    (e) => e.code === "change_phase_transition_invalid",
  );
  await assert.rejects(
    () => setChangePhase("missing-change", "planned", { db }),
    (e) => e.code === "change_not_found",
  );
  await assert.rejects(
    () => createChange({ changeId: "ch-state" }, { db }),
    (e) => e.code === "change_already_exists",
  );
  // 按 phase 过滤读面
  const archivedRows = await listChanges({ phase: "archived", db });
  assert.deepEqual(archivedRows.map((r) => r.change_id), ["ch-state"]);
  assert.equal((await listChanges({ phase: "draft", db })).length, 0);
  assert.ok(ALL_CHANGE_PHASES.includes("cancelled"));
  db.close();
});

// ── 3. 单目录解析：phase / 文件面 / 契约字段 ─────────────────────────────────
test("changeRowFromDir：blueprint_id / intent / acceptance / files_union / phase / timestamps 完整", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tide-change-store-"));
  try {
    // 活跃且已物化 tasks → planned
    const dir = path.join(tmp, "demo-change");
    writeFiles(dir, {
      "proposal.md": PROPOSAL,
      "tasks.yaml": TASKS_YAML,
      "acceptance.yaml": ACCEPTANCE_YAML,
      ".openspec.yaml": "schema: spec-driven\ncreated: 2026-12-23\n",
    });
    const row = changeRowFromDir("demo-change", dir, { archived: false, now: () => 999 });
    assert.equal(row.change_id, "demo-change");
    assert.equal(row.phase, "planned");
    assert.equal(row.blueprint_id, "us-demo-story");
    assert.match(row.intent, /^---\nstories: \[us-demo-story\]/);
    assert.match(row.intent, /## Why/);
    assert.equal(row.acceptance.scenarios.length, 2);
    assert.equal(row.acceptance.scenarios[0].scenario, "A1");
    assert.equal(row.acceptance.scenarios[0].command, "node --test scripts/test-a.mjs");
    assert.equal(row.acceptance.scenarios[0].expect, "pass");
    assert.equal(row.acceptance.tasks.length, 2);
    assert.equal(row.acceptance.tasks[0].id, "1.1");
    assert.deepEqual(row.acceptance.tasks[0].files, ["scripts/a.mjs", "lib/b.js"]);
    assert.equal(row.acceptance.tasks[0].acceptance[0].command, "node --test scripts/a.mjs");
    assert.deepEqual(row.acceptance.tasks[1].needs, ["1.1"]);
    assert.deepEqual(row.files_union, ["lib/b.js", "scripts/a.mjs", "scripts/test-a.mjs"]);
    assert.equal(row.created_at, Date.parse("2026-12-23T00:00:00.000Z"));
    assert.equal(typeof row.updated_at, "number");
    assert.ok(Number.isFinite(row.updated_at));
    assert.equal(row.landed_sha, null);

    // 只有 proposal（未物化 tasks）→ draft
    const draftDir = path.join(tmp, "draft-change");
    writeFiles(draftDir, { "proposal.md": PROPOSAL.replace(/demo-change/g, "draft-change") });
    const draftRow = changeRowFromDir("draft-change", draftDir, { archived: false });
    assert.equal(draftRow.phase, "draft");
    assert.equal(draftRow.blueprint_id, "us-demo-story");
    assert.deepEqual(draftRow.files_union, []);
    assert.deepEqual(draftRow.acceptance.tasks, []);

    // 归档目录：phase=archived，change_id 去日期前缀，created 取日期前缀
    const archivedDir = path.join(tmp, "archive", "2026-12-01-old-change");
    writeFiles(archivedDir, {
      "proposal.md": PROPOSAL.replace(/demo-change/g, "old-change"),
      "tasks.yaml": TASKS_YAML.replace(/demo-change/g, "old-change"),
    });
    const archivedRow = changeRowFromDir("old-change", archivedDir, { archived: true });
    assert.equal(archivedRow.change_id, "old-change");
    assert.equal(archivedRow.phase, "archived");
    assert.equal(archivedRow.blueprint_id, "us-demo-story");
    assert.equal(archivedRow.created_at, Date.parse("2026-12-01T00:00:00.000Z"));
    assert.deepEqual(archivedRow.files_union, ["lib/b.js", "scripts/a.mjs", "scripts/test-a.mjs"]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ── 4. 真实仓回填幂等 ───────────────────────────────────────────────────────
// 公开快照把 openspec/changes/ 整个排除（内部规划文档），那份树里没有可回填的真实 change——
// 判不出，不是通过（同 test-zhiyu-site.mjs 的 NO_CHANGES_DIR 哨兵）。
const CHANGES_DIR = path.join(REPO, "openspec", "changes");
const NO_CHANGES_DIR = fs.existsSync(CHANGES_DIR)
  ? false
  : "openspec/changes/ 不在本树（公开快照排除内部规划文档）——真实仓回填判不出，不是通过";
test("backfillChangesFromDisk：真实 openspec/changes（含 archive）回填两次逐字段一致", { skip: NO_CHANGES_DIR }, async () => {
  const db = makeSqliteDb();
  const first = await backfillChangesFromDisk({ root: REPO, db });
  const second = await backfillChangesFromDisk({ root: REPO, db });

  assert.ok(first.scanned > 100, `应回填上百个 change，实际 ${first.scanned}`);
  assert.equal(second.scanned, first.scanned);
  assert.equal(second.total, first.total);
  assert.deepEqual(second.rows, first.rows, "两次回填结果必须逐字段一致（幂等）");

  // 本 change 自身：phase/文件面/契约字段完整
  const row = first.rows.find((r) => r.change_id === "tide-change-db-first");
  assert.ok(row, "回填缺 tide-change-db-first 行");
  // 归档前 phase=planned；merge 轮 openspec archive 之后，同一 change 的合法 phase 是 archived。
  const liveDir = fs.existsSync(path.join(REPO, "openspec/changes/tide-change-db-first"));
  assert.equal(row.phase, liveDir ? "planned" : "archived");
  assert.equal(row.blueprint_id, "us-tide-change-db-first");
  assert.match(row.intent, /# Proposal: tide-change-db-first/);
  assert.ok(row.files_union.includes("lib/tide-change-store.js"), "files_union 缺 lib/tide-change-store.js");
  assert.ok(row.files_union.includes("scripts/tide-pg-migrate.sql"), "files_union 缺 scripts/tide-pg-migrate.sql");
  assert.ok(
    row.files_union.includes("scripts/test-tide-change-db-first.mjs"),
    "files_union 缺 scripts/test-tide-change-db-first.mjs",
  );
  assert.ok(row.acceptance.scenarios.length >= 2, "acceptance.scenarios 应含 acceptance.yaml 两条场景");
  const gateCommands = [
    ...row.acceptance.scenarios.map((s) => s.command),
    ...row.acceptance.tasks.flatMap((t) => t.acceptance.map((a) => a.command)),
  ];
  assert.ok(
    gateCommands.includes("node --test scripts/test-tide-change-db-first.mjs"),
    `acceptance 缺本卡判据命令：${JSON.stringify(gateCommands)}`,
  );
  assert.ok(Number.isFinite(row.created_at) && row.created_at > 0, "created_at 应为有效时间戳");
  assert.ok(Number.isFinite(row.updated_at) && row.updated_at > 0, "updated_at 应为有效时间戳");
  assert.equal(row.landed_sha, null);

  // archive 目录也回填，且 change_id 已去掉日期前缀
  const archivedRows = first.rows.filter((r) => r.phase === "archived");
  assert.ok(archivedRows.length > 100, `archive 回填不足：${archivedRows.length}`);
  assert.ok(
    archivedRows.every((r) => !/^\d{4}-\d{2}-\d{2}-/.test(r.change_id)),
    "归档 change_id 必须去掉日期前缀",
  );
  assert.ok(
    first.rows.every((r) => isChangePhase(r.phase)),
    "回填结果含未知 phase",
  );
  db.close();
});

// ── 5. 回填不回退已推进状态；仅 PG 行（无文件）保留 ───────────────────────────
test("回填不回退已推进 phase / landed_sha；仅 PG 的行（无 openspec 目录）保留不动", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tide-change-backfill-"));
  const db = makeSqliteDb();
  try {
    const fixtureRoot = path.join(tmp, "repo");
    const changeDir = path.join(fixtureRoot, "openspec", "changes", "demo-change");
    writeFiles(changeDir, {
      "proposal.md": PROPOSAL,
      "tasks.yaml": TASKS_YAML,
      "acceptance.yaml": ACCEPTANCE_YAML,
      ".openspec.yaml": "schema: spec-driven\ncreated: 2026-12-23\n",
    });
    // 被归档的旧 change 也在 fixture 里
    writeFiles(path.join(fixtureRoot, "openspec", "changes", "archive", "2026-12-01-old-change"), {
      "proposal.md": PROPOSAL.replace(/demo-change/g, "old-change"),
    });

    await ensureChangesTable({ db });
    // 仅 PG 立案（无文件目录、未 commit）
    await createChange(
      {
        changeId: "pg-only-change",
        phase: "planned",
        blueprintId: "us-pg-only",
        intent: "intent 只在 PG",
        acceptance: {
          scenarios: [{ story: "us-pg-only", scenario: "A1", kind: "command-succeeds", command: "true", expect: "pass" }],
          tasks: [],
        },
        filesUnion: ["lib/pg-only.js", "lib/pg-only.js"],
      },
      { db, now: () => 1111 },
    );

    const first = await backfillChangesFromDisk({ root: fixtureRoot, db });
    assert.equal(first.scanned, 2, "fixture 里应有 2 个 change（1 活跃 + 1 归档）");
    assert.equal(first.total, 3, "PG-only 行应保留，加上回填 2 行");

    const pgOnly = await getChange("pg-only-change", { db });
    assert.equal(pgOnly.phase, "planned");
    assert.equal(pgOnly.intent, "intent 只在 PG");
    assert.deepEqual(pgOnly.files_union, ["lib/pg-only.js"]);

    // 活跃 change 推进到 executing 后再次回填：不得被回退成 planned
    await setChangePhase("demo-change", "executing", { db, now: () => 5000 });
    await backfillChangesFromDisk({ root: fixtureRoot, db });
    assert.equal((await getChange("demo-change", { db })).phase, "executing");

    // landed_sha 也不被回填的 null 覆盖
    await setChangePhase("demo-change", "verifying", { db, now: () => 5100 });
    await setChangePhase("demo-change", "landing", { db, now: () => 5200 });
    await setChangePhase("demo-change", "landed", { db, landedSha: "deadbeef", now: () => 5300 });
    await backfillChangesFromDisk({ root: fixtureRoot, db });
    const landed = await getChange("demo-change", { db });
    assert.equal(landed.phase, "landed");
    assert.equal(landed.landed_sha, "deadbeef");

    // 归档 change 回填成 archived；重复回填不变
    const archived = await getChange("old-change", { db });
    assert.equal(archived.phase, "archived");
    assert.equal(archived.created_at, Date.parse("2026-12-01T00:00:00.000Z"));
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ── 5. 1.2 渲染器：行 → openspec 文件（等价 + 幂等） ─────────────────────────
test("1.2 渲染器：changeRowFromDir 行渲染出等价 proposal/tasks.yaml/acceptance.yaml，重复渲染幂等", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tide-change-render-"));
  try {
    const srcDir = path.join(tmp, "src");
    writeFiles(srcDir, {
      "proposal.md": PROPOSAL,
      "tasks.yaml": TASKS_YAML,
      "acceptance.yaml": ACCEPTANCE_YAML,
      ".openspec.yaml": "schema: spec-driven\ncreated: 2026-12-23\n",
    });
    const row = changeRowFromDir("demo-change", srcDir, { now: () => Date.parse("2026-12-23T00:00:00.000Z") });
    const files = renderChangeFiles(row);
    assert.equal(files["proposal.md"], PROPOSAL, "proposal.md 与原文逐字节一致（intent 是全文）");
    assert.deepEqual(
      yaml.load(files["tasks.yaml"]),
      yaml.load(TASKS_YAML),
      "tasks.yaml 语义等价（含 role/harness/needs/files/acceptance.cls/note）",
    );
    assert.deepEqual(yaml.load(files["acceptance.yaml"]), yaml.load(ACCEPTANCE_YAML), "acceptance.yaml 语义等价");
    assert.match(files[".openspec.yaml"], /schema: spec-driven/);
    assert.match(files[".openspec.yaml"], /created: 2026-12-23/);

    const dstRoot = path.join(tmp, "repo");
    const r1 = renderChangeToDir(row, { root: dstRoot });
    assert.deepEqual(r1.written.slice().sort(), [
      ".openspec.yaml",
      "acceptance.yaml",
      "proposal.md",
      "tasks.md",
      "tasks.yaml",
    ]);
    const onDisk = yaml.load(fs.readFileSync(path.join(dstRoot, "openspec/changes/demo-change/tasks.yaml"), "utf8"));
    assert.deepEqual(onDisk, yaml.load(TASKS_YAML));

    const r2 = renderChangeToDir(row, { root: dstRoot });
    assert.deepEqual(r2.written, [], "第二次渲染不应写盘（幂等）");
    assert.equal(r2.unchanged.length, 5);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("1.2/1.3 仅 PG 立案（无文件目录）→ materialize 渲染三件套并可被 planBuildableOf 放行", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tide-change-pg-only-"));
  const db = makeSqliteDb();
  try {
    await ensureChangesTable({ db });
    const tasks = [
      {
        id: "1.1",
        kind: "implement",
        role: "tide-implementer",
        change: "pg-only-change",
        harness: "doubao",
        files: ["lib/pg-only.js"],
        acceptance: [
          { id: "gate-1", kind: "command-succeeds", command: "node --test scripts/test-x.mjs", cls: "codeable" },
        ],
        cls: "codeable",
        priority: 5,
      },
    ];
    await createChange(
      {
        changeId: "pg-only-change",
        phase: "planned",
        blueprintId: "us-demo-story",
        intent: PROPOSAL.replace(/demo-change/g, "pg-only-change"),
        acceptance: {
          scenarios: yaml.load(ACCEPTANCE_YAML).scenarios,
          tasks,
          meta: { review_verify: "combined" },
        },
        filesUnion: ["lib/pg-only.js"],
      },
      { db, now: () => 1000 },
    );

    // 对照（旧实现）：只有 PG 行、没有 openspec 目录 → 调度前置判据拒绝
    const before = planBuildableOf("pg-only-change", { repo: tmp });
    assert.equal(before.ok, false);
    assert.match(before.reason, /change dir missing/);

    const mat = await materializeMissingChangesFromPg({ root: tmp, db });
    assert.deepEqual(mat.materialized.map((m) => m.changeId), ["pg-only-change"]);
    assert.deepEqual(mat.materialized[0].written.slice().sort(), [
      ".openspec.yaml",
      "acceptance.yaml",
      "proposal.md",
      "tasks.md",
      "tasks.yaml",
    ]);

    const dir = path.join(tmp, "openspec/changes/pg-only-change");
    const rendered = yaml.load(fs.readFileSync(path.join(dir, "tasks.yaml"), "utf8"));
    assert.equal(rendered.review_verify, "combined", "tasks.yaml 顶层 meta 保留");
    assert.equal(rendered.tasks[0].cls, "codeable", "任务级 cls 保留");
    assert.equal(rendered.tasks[0].priority, 5, "任务级 priority 保留");
    assert.equal(rendered.tasks[0].acceptance[0].command, "node --test scripts/test-x.mjs");
    assert.equal(yaml.load(fs.readFileSync(path.join(dir, "acceptance.yaml"), "utf8")).scenarios.length, 2);

    // 下一拍调度前置判据放行：仅 PG 立案（无文件、未 commit）即可进入 first_dispatch
    const after = planBuildableOf("pg-only-change", { repo: tmp });
    assert.equal(after.ok, true, `planBuildableOf 应放行仅 PG 立案的 change：${JSON.stringify(after)}`);

    // 重复 materialize 幂等：已经有全部文件 → 不再写
    const again = await materializeMissingChangesFromPg({ root: tmp, db });
    assert.deepEqual(again.materialized, []);
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("1.3 旧文件缺失（目录只剩 notes/ 残骸）：PG 行在 → materialize 补齐，调度判据照常放行", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tide-change-residue-"));
  const db = makeSqliteDb();
  try {
    await ensureChangesTable({ db });
    writeFiles(path.join(tmp, "openspec/changes/residue-change"), {
      "notes/verify-1.md": "# old verify\n",
    });
    await createChange(
      {
        changeId: "residue-change",
        phase: "executing",
        intent: PROPOSAL.replace(/demo-change/g, "residue-change"),
        acceptance: {
          scenarios: [],
          tasks: [
            {
              id: "1.1",
              kind: "implement",
              role: "tide-implementer",
              change: "residue-change",
              files: ["lib/residue.js"],
              acceptance: [{ id: "gate-1", kind: "command-succeeds", command: "node --test scripts/test-x.mjs" }],
            },
          ],
        },
        filesUnion: ["lib/residue.js"],
      },
      { db, now: () => 2000 },
    );

    // 对照（旧实现）：目录存在但只有 notes/ → 判死
    const before = planBuildableOf("residue-change", { repo: tmp });
    assert.equal(before.ok, false);
    assert.match(before.reason, /neither tasks\.yaml nor tasks\.md/);

    const res = await materializeChangeFromPgById("residue-change", { root: tmp, db });
    assert.ok(res && res.written.includes("tasks.yaml"));
    // 残骸 notes 不被删（只补缺文件，不清理现场）
    assert.ok(fs.existsSync(path.join(tmp, "openspec/changes/residue-change/notes/verify-1.md")));

    const after = planBuildableOf("residue-change", { repo: tmp });
    assert.equal(after.ok, true, `补齐后应放行：${JSON.stringify(after)}`);

    // 已存在文件不覆盖：再 materialize 同一行无缺文件 → null
    assert.equal(await materializeChangeFromPgById("residue-change", { root: tmp, db }), null);
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
test("1.3 归档护栏：PG 行还是 planned 但 archive/ 已有归档 → 绝不渲染回 active", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tide-change-archive-guard-"));
  const db = makeSqliteDb();
  try {
    await ensureChangesTable({ db });
    writeFiles(path.join(tmp, "openspec/changes/archive/2026-12-24-archived-race"), {
      "proposal.md": "# archived\n",
      "tasks.yaml": "tasks: []\n",
    });
    // 归档后 phase 同步未接：PG 行仍是 planned（陈旧行）
    await createChange(
      {
        changeId: "archived-race",
        phase: "planned",
        intent: "# stale row\n",
        acceptance: { scenarios: [], tasks: [] },
      },
      { db },
    );

    const res = await materializeMissingChangesFromPg({ root: tmp, db });
    assert.deepEqual(res.materialized, [], "归档 change 不得被渲染回 active（否则每拍复活）");
    assert.equal(
      fs.existsSync(path.join(tmp, "openspec/changes/archived-race")),
      false,
      "不得创建 active 目录",
    );
    assert.equal(await materializeChangeFromPgById("archived-race", { root: tmp, db }), null);
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("1.3 批量渲染不补存量 change：盘上已有 proposal/tasks.md 的老 change 不写脏主树", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tide-change-legacy-skip-"));
  const db = makeSqliteDb();
  try {
    await ensureChangesTable({ db });
    // 老 change：只有散文式 tasks.md + proposal.md，没有 tasks.yaml
    const dir = path.join(tmp, "openspec/changes/legacy-prose-change");
    writeFiles(dir, {
      "proposal.md": "# legacy\n",
      "tasks.md": "## 1.1 do something\n- [x] done\n",
    });
    await createChange(
      {
        changeId: "legacy-prose-change",
        phase: "planned",
        intent: "# legacy\n",
        acceptance: {
          scenarios: [],
          tasks: [{ id: "1.1", title: "do something", files: [], acceptance: [] }],
        },
      },
      { db },
    );

    const res = await materializeMissingChangesFromPg({ root: tmp, db });
    assert.deepEqual(res.materialized, [], "存量 change 不得被批量补渲染");
    assert.equal(
      fs.existsSync(path.join(dir, "tasks.yaml")),
      false,
      "不得给老 change 伪造 tasks.yaml（会写成 untracked 脏文件）",
    );
    assert.equal(
      await materializeChangeFromPgById("legacy-prose-change", { root: tmp, db, requireMissingSource: true }),
      null,
      "调度兜底（requireMissingSource）同样不给老 change 补 tasks.yaml",
    );
    // 显式 topUpExisting 才补
    const topUp = await materializeMissingChangesFromPg({ root: tmp, db, topUpExisting: true });
    assert.equal(topUp.materialized.length, 1);
    assert.ok(fs.existsSync(path.join(dir, "tasks.yaml")));
  } finally {
    db.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
