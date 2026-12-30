// Tests for the /tide board paging round (round 22).
//
// What was wrong: the phone asked /api/tide/tasks for the WHOLE ledger. On the
// live instance that is 2330 rows / 516KB and 12–44s server-side, because
// buildTideTasks ran one `SELECT … FROM task_events WHERE task_id = ?` per task
// over the synchronous PG bridge. The board only ever showed 20 rows a page.
//
// Pins: the kernel reads a paged payload (and an old un-paged one) honestly,
// appending never duplicates a taskId, the server rejects bad paging params
// instead of silently falling back to "all rows", ORDER BY keeps "no usable
// timestamp sorts last", and buildTideTasks asks the DB a constant number of
// questions (not one per task).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import Database from "better-sqlite3";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");

async function loadKernel() {
  const dir = mkdtempSync(path.join(tmpdir(), "mobile-tide-paging-"));
  writeFileSync(path.join(dir, "mobile-time.mts"), read("packages/core/src/mobile-time.ts"));
  const src = read("packages/core/src/tide-board.ts").replace('from "./mobile-time"', 'from "./mobile-time.mts"');
  writeFileSync(path.join(dir, "tide-board.mts"), src);
  return import(pathToFileURL(path.join(dir, "tide-board.mts")).href);
}

const k = await loadKernel();
const srv = await import("../facet/tide-overview-routes.js");

const row = (taskId, over = {}) => ({ taskId, changeId: null, status: "done", gateVerdict: "pass", evidence: [], updatedAt: 1798399402371, ...over });

test("内核：分页载荷读成 {rows,total,loaded,hasMore}", () => {
  const payload = { count: 20, total: 2330, limit: 20, offset: 0, hasMore: true, tasks: Array.from({ length: 20 }, (_, i) => row(`t-${i}`)) };
  const page = k.normalizeTideBoardPage(payload);
  assert.equal(page.rows.length, 20);
  assert.equal(page.loaded, 20);
  assert.equal(page.total, 2330);
  assert.equal(page.hasMore, true);
});

test("内核：旧服务端（无 total / hasMore）当成一整页，而不是「还有 0 条」或假装空", () => {
  const legacy = { count: 3, tasks: [row("a"), row("b"), row("c")] };
  const page = k.normalizeTideBoardPage(legacy);
  assert.equal(page.total, 3);
  assert.equal(page.hasMore, false);
  // 裸数组同样处理
  const arr = k.normalizeTideBoardPage([row("a"), row("b")]);
  assert.equal(arr.total, 2);
  assert.equal(arr.hasMore, false);
});

test("内核：total 比实际拿到的行少时以行数为准（不显示「已显示 5 / 共 3」）", () => {
  const page = k.normalizeTideBoardPage({ total: 3, tasks: [row("a"), row("b"), row("c"), row("d")] });
  assert.equal(page.total, 4);
});

test("内核：零行的页不可能「还有更多」（否则加载更多永远加载不出东西）", () => {
  const page = k.normalizeTideBoardPage({ total: 500, hasMore: true, tasks: [] });
  assert.equal(page.loaded, 0);
  assert.equal(page.hasMore, false);
});

test("内核：追加分页不重复 taskId（台账在两页之间头插了新行时）", () => {
  const first = [row("b"), row("c")];
  const second = [row("c"), row("d"), row("e")];
  const merged = k.appendTideBoardRows(first, second);
  assert.deepEqual(merged.map((r) => r.taskId), ["b", "c", "d", "e"]);
});

test("内核：每页 20 条，且不超过服务端上限 200", () => {
  assert.equal(k.TIDE_BOARD_PAGE_SIZE, 20);
  assert.ok(k.TIDE_BOARD_PAGE_SIZE <= srv.TIDE_TASKS_MAX_LIMIT);
});

test("服务端：查询参数解析——默认全量、合法分页原样、非法显式报错", () => {
  const d = srv.parseTideTasksQuery({});
  assert.deepEqual({ limit: d.limit, offset: d.offset, sort: d.sort, dir: d.dir, error: d.error }, { limit: null, offset: 0, sort: "updatedAt", dir: "desc", error: null });

  const p = srv.parseTideTasksQuery({ limit: " 20 ", offset: "40", sort: "taskId", dir: "ASC", change: " chg-1 ", status: "blocked" });
  assert.equal(p.limit, 20);
  assert.equal(p.offset, 40);
  assert.equal(p.sort, "taskId");
  assert.equal(p.dir, "asc");
  assert.equal(p.change, "chg-1");
  assert.equal(p.status, "blocked");
  assert.equal(p.error, null);

  const bad = [
    [{ limit: "500" }, "invalid_limit"],
    [{ limit: "0" }, "invalid_limit"],
    [{ limit: "-3" }, "invalid_limit"],
    [{ limit: "abc" }, "invalid_limit"],
    [{ offset: "20" }, "invalid_offset"], // offset 离不开 limit
    [{ limit: "5", offset: "abc" }, "invalid_offset"],
    [{ limit: "5", sort: "nope" }, "invalid_sort"],
    [{ limit: "5", dir: "up" }, "invalid_dir"],
  ];
  for (const [q, reason] of bad) {
    assert.equal(srv.parseTideTasksQuery(q).error?.reason, reason, JSON.stringify(q));
  }
});

test("服务端：ORDER BY——无时间戳的行永远垫底（与内核 sortTideBoardRows 同规则）", () => {
  assert.equal(srv.tideTasksOrderBy("updatedAt", "desc"), "updated_at DESC NULLS LAST, task_id ASC");
  assert.equal(srv.tideTasksOrderBy("updatedAt", "asc"), "updated_at ASC NULLS LAST, task_id ASC");
  assert.equal(srv.tideTasksOrderBy("taskId", "asc"), "task_id ASC, updated_at DESC");
  assert.equal(srv.tideTasksOrderBy("taskId", "desc"), "task_id DESC, updated_at DESC");
});

// ── buildTideTasks against a real (sqlite) ledger fixture ───────────────────
function fixtureDb(tasks) {
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE task_ledger (task_id TEXT PRIMARY KEY, wave_id TEXT, change_id TEXT, status TEXT, evidence_ref TEXT, updated_at INTEGER);
    CREATE TABLE task_events (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT, kind TEXT, detail TEXT);
  `);
  const ins = db.prepare("INSERT INTO task_ledger (task_id, wave_id, change_id, status, evidence_ref, updated_at) VALUES (?, 'w', 'chg', 'done', ?, ?)");
  for (const t of tasks) ins.run(t.task_id, t.evidence_ref ?? null, t.updated_at ?? 1798399402371);
  return db;
}
const gateEvent = (shots) => JSON.stringify({ checks: [{ id: "A1", evidence: { browser: { artifacts: shots } } }] });
const shot = (p) => ({ kind: "screenshot", path: p, check: "A1", step: 1 });

test("buildTideTasks：证据取每个任务最新一次 task.gate，且查询次数是常数（不再是 N+1）", () => {
  // Ledger rows as the route reads them (snake_case columns), not the view shape.
  const tasks = Array.from({ length: 25 }, (_, i) => ({ task_id: `t-${String(i).padStart(2, "0")}`, evidence_ref: JSON.stringify({ gateVerdict: "pass" }) }));
  const db = fixtureDb(tasks);
  const insEv = db.prepare("INSERT INTO task_events (task_id, kind, detail) VALUES (?, 'task.gate', ?)");
  insEv.run("t-00", gateEvent([shot("old.png")]));
  insEv.run("t-00", gateEvent([shot("new.png")]));
  insEv.run("t-01", gateEvent([shot("only.png")]));
  db.prepare("INSERT INTO task_events (task_id, kind, detail) VALUES (?, 'other.kind', ?)").run("t-02", gateEvent([shot("not-a-gate.png")]));

  let prepares = 0;
  const real = db.prepare.bind(db);
  const counted = { prepare: (sql) => { prepares += 1; return real(sql); } };
  const view = srv.buildTideTasks({ tasks, db: counted, dbFile: ":memory:" });

  assert.equal(view.count, 25);
  const ev = Object.fromEntries(view.tasks.map((t) => [t.taskId, t.evidence.map((e) => e.path)]));
  assert.deepEqual(ev["t-00"], ["new.png"], "同一任务两次闸门：取最新那次");
  assert.deepEqual(ev["t-01"], ["only.png"]);
  assert.deepEqual(ev["t-02"], [], "非 task.gate 事件不算证据");
  assert.deepEqual(ev["t-03"], []);
  assert.ok(prepares <= 2, `25 个任务只应准备 ≤2 条 SQL（分块批量），实际 ${prepares} 条——N+1 回来了吗`);
});

test("buildTideTasks：分页元信息（count 是本页行数，total 是命中总数，hasMore 按 offset 算）", () => {
  const tasks = Array.from({ length: 5 }, (_, i) => ({ task_id: `t-${i}` }));
  const db = fixtureDb(tasks);
  const p1 = srv.buildTideTasks({ tasks: tasks.slice(0, 2), db, total: 5, limit: 2, offset: 0 });
  assert.equal(p1.count, 2);
  assert.equal(p1.total, 5);
  assert.equal(p1.limit, 2);
  assert.equal(p1.offset, 0);
  assert.equal(p1.hasMore, true);

  const last = srv.buildTideTasks({ tasks: tasks.slice(4, 5), db, total: 5, limit: 2, offset: 4 });
  assert.equal(last.hasMore, false);
  assert.equal(last.total, 5);

  const legacy = srv.buildTideTasks({ tasks, db });
  assert.equal(legacy.total, 5);
  assert.equal(legacy.limit, null);
  assert.equal(legacy.hasMore, false);
});

test("buildTideTasks：证据查询失败时仍是 best-effort 空证据，不把整页打挂", () => {
  const db = fixtureDb([]);
  db.exec("DROP TABLE task_events");
  const view = srv.buildTideTasks({ tasks: [{ task_id: "t-0" }], db, total: 1, limit: 20, offset: 0 });
  assert.equal(view.count, 1);
  assert.deepEqual(view.tasks[0].evidence, []);
  assert.equal(view.hasMore, false);
});

// ── the parity-gate section that pins the fix ───────────────────────────────
const gate = await import("../scripts/mobile-parity-gate.mjs");

async function gateInputs() {
  const locales = {};
  for (const loc of gate.MOBILE_TIDE_BOARD_LOCALES) locales[loc] = JSON.parse(read(`web/src/locales/${loc}/common.json`));
  return {
    coreSource: read("packages/core/src/tide-board.ts"),
    pageSource: read("web/src/pages/TideTaskBoard.tsx"),
    serverSource: read(gate.MOBILE_TIDE_BOARD_PAGING_SERVER_REL),
    locales,
  };
}

test("对账门：当前源码通过分页章节（看板页按页取数 + 服务端分页 + 5 语词条）", async () => {
  const r = gate.evaluateMobileTideBoardPaging(await gateInputs());
  assert.equal(r.ok, true, r.problems.join(" ; "));
  assert.equal(r.schema, "mobile-tide-board-paging/1");
});

test("对账门：六类回归各判红一次（缺导出 / 无 LIMIT / N+1 / 客户端排序 / 无加载更多 / 缺词条）", async () => {
  const base = await gateInputs();
  const kinds = [
    ["内核去掉 normalizeTideBoardPage 导出", (x) => { x.coreSource = x.coreSource.replace(/export function normalizeTideBoardPage/g, "export function somethingElse"); }, "不再导出 normalizeTideBoardPage"],
    ["路由去掉 SQL 分页", (x) => { x.serverSource = x.serverSource.replace('sql += " LIMIT ? OFFSET ?";', ""); }, "LIMIT ? OFFSET ?"],
    ["buildTideTasks 又按任务逐个查", (x) => { x.serverSource += '\nfunction regress(tasks, db) { for (const t of tasks) { db.prepare("SELECT 1").get(t.task_id); } }\n'; }, "N+1"],
    ["页面又回客户端排序", (x) => { x.pageSource = x.pageSource.replace("appendTideBoardRows", "sortTideBoardRows"); }, "客户端排序"],
    ["页面去掉加载更多", (x) => { x.pageSource = x.pageSource.replace('data-testid="tide-load-more"', 'data-testid="tide-x"'); }, "tide-load-more"],
    ["页面不带 limit", (x) => { x.pageSource = x.pageSource.replace('qs.set("limit", String(PAGE_SIZE));', ""); }, "没带 limit"],
    ["某语缺 paging.more 词条", (x) => { delete x.locales.ja.tideBoard.paging.more; }, "ja: 缺 tideBoard.paging.more"],
  ];
  for (const [name, mutate, needle] of kinds) {
    const input = structuredClone({ ...base });
    mutate(input);
    const r = gate.evaluateMobileTideBoardPaging(input);
    assert.equal(r.ok, false, `${name} 应该判红`);
    assert.ok(r.problems.some((p) => p.includes(needle)), `${name} → ${r.problems.join(" ; ")}`);
  }
});
