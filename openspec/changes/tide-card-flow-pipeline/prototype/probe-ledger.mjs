#!/usr/bin/env node
// ── probe-ledger: the re-runnable evidence probe for tide-card-flow-pipeline ────────────
//
// Reads the REAL tide ledger (read-only) and prints the four flags the change is about,
// each with the numbers behind it. Exit is four-state so a scheduler can read it later
// (constraint: closed-loop-must-have-probe-and-reader — this file is the probe HALF only;
// no scheduled reader exists yet, so the loop is NOT closed).
//
//   0 green  — no flag fired (the pipeline shows none of the four diseases)
//
// External contract (tasks.yaml 2.3 acceptance + proposal §probe contract):
//   capacity_idle_while_queued, merge_head_wait, batch_registration (four flags at
//   2026-12-13 baseline), plus per-mechanism absence flags:
//   segment_switch_deferred_absent / segment_worker_absent. The two named by the gate are
//   capacity_idle_while_queued and merge_head_wait; never rename them.
//   1 red    — at least one flag fired. At the 2026-12-13 baseline three fire from real data
//              (capacity_idle_while_queued / merge_head_wait / flow_mechanism_absent);
//              batch_registration is data-dependent — judge the flag, never the absolute number.
//   2 error  — usage / ledger / sqlite3 problem. MUST NOT be folded into 1: a probe that
//              crashes exits 1, and a scheduler then reads "diseases present" when in fact
//              the probe cannot judge. Every such path is routed to 2 below.
//
// Usage: node probe-ledger.mjs [--db ~/.facet/tide.db] [--json] [--ceiling 10] [--self-test]
//        --self-test proves both directions of all four flags (and the ms/秒 口径) without
//        touching the real ledger; no scheduled reader is required to run it.

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const EXIT_GREEN = 0;
const EXIT_RED = 1;
const EXIT_ERROR = 2;

// 判据阈值 —— 与 proposal.md「病 3 / Q3a」同口径，别单独改这里当口径。
const MERGE_WAIT_MINUTES = 60; // 病 1：merge ready 最老 > 60 分钟，必须是「严格大于」
const BATCH_SPAN_MS = 60_000; // 病 3：60 秒 = 60000ms；created_at 是 epoch 毫秒
const BATCH_SHARE = 0.5; // 病 3：过半数多卡 change 整批立账，必须是「严格大于」
// 保留 flow_mechanism_absent 作为对外聚合 flag（proposal/tasks.md 按它取证），
// 另加逐机制 flag，让「3.3 已落 / 3.4 未落」的半接状态也能被读者判出来。
const MECH_EVENTS = [
  "tasks.segment_switch_deferred",
  "segment_worker.start",
  "segment_worker.card",
  "segment_worker.idle_exit",
];

class ProbeError extends Error {}

// ── 纯逻辑：判据本身（无 IO，便于 node --test 直接 import 测） ────────────────────────

// 入参就是四个判据各自需要的数字；返回 flags。四个 flag 的名字是本 change 的对外契约
// （tasks.yaml 2.3 的 file-contains 判据点名的就是前两个）。
export function evaluateFlags(m) {
  const flags = [];
  if (Number(m.runningTotal) < m.ceiling && Number(m.queuedTotal) > 0) {
    flags.push({
      code: "capacity_idle_while_queued",
      detail: `running=${m.runningTotal}/${m.ceiling} 但 queued=${m.queuedTotal}——产能没打满，链在等（病 1）`,
    });
  }
  if (Number(m.mergeReadyMaxMin) > MERGE_WAIT_MINUTES) {
    flags.push({
      code: "merge_head_wait",
      detail: `merge ready 最老 ${Math.round(Number(m.mergeReadyMaxMin) * 10) / 10} 分钟（>${MERGE_WAIT_MINUTES}），queued=${m.mergeQueued}（病 1）`,
    });
  }
  if (m.multiChanges > 0 && m.batchChanges / m.multiChanges > BATCH_SHARE) {
    flags.push({
      code: "batch_registration",
      detail: `${m.batchChanges}/${m.multiChanges} 个多卡 change 的卡在 ${BATCH_SPAN_MS / 1000} 秒内整批立账（病 3）`,
    });
  }
  if (Number(m.mechTotal) === 0) {
    flags.push({
      code: "flow_mechanism_absent",
      detail: "segment_switch_deferred / segment_worker.* 事件 0 条——机制不存在（病 2/3 的修法未接）",
    });
  }
  for (const [eventName, code, label] of [
    ["tasks.segment_switch_deferred", "segment_switch_deferred_absent", "换段抑制"],
    ["segment_worker.card", "segment_worker_absent", "常驻段工人"],
  ]) {
    if (Number(m.mechEvents?.[eventName] ?? 0) === 0) {
      flags.push({ code, detail: `${label}事件 0 条——机制不存在（病 2/3 的修法未接）` });
    }
  }
  return flags;
}

// ceiling 必须能判定：NaN / 0 / 负数会让 capacity_idle_while_queued 恒不成立，
// 那是「判据在真实数据上触发不了」——必须响，不能静默变绿。
export function parseCeiling(raw) {
  const text = String(raw ?? "").trim();
  const n = Number(text);
  if (!/^\d+$/.test(text) || !Number.isInteger(n) || n <= 0) {
    throw new ProbeError(
      `bad --ceiling / TIDE_SESSION_MAX_LIVE: ${JSON.stringify(raw)}（需正整数；非法值会让 capacity_idle_while_queued 恒不触发）`,
    );
  }
  return n;
}

export function parseSpanRows(lines) {
  const out = { batch: 0, spread: 0 };
  for (const line of lines) {
    const [bucket, n] = line.split("|");
    if (bucket === "batch") out.batch = Number(n);
    if (bucket === "spread") out.spread = Number(n);
  }
  return out;
}

// 病 3 的 SQL：span 是毫秒，阈值必须是毫秒。曾经写成 span<=60（=60ms）而文档写 60 秒，
// 真实台账上 33/71（46%）判绿、36/71（51%）判红——差一个数量级就翻 verdict。
export function spanClassSql(batchSpanMs = BATCH_SPAN_MS) {
  return `select case when span<=${batchSpanMs} then 'batch' else 'spread' end b, count(*)
     from (select change_id, max(created_at)-min(created_at) span, count(*) n
             from task_ledger where change_id is not null group by change_id having n>1)
    group by b`;
}

// 病 1 的 merge 龄期 SQL：必须给**毫秒原值**，不能在这里 round() 到整分。
// 旧写法 round(max(...)) 会把 60 分 29 秒判成 60 分钟，而判据是「最老 > 60 分钟」——
// 取整发生在判定之前 = 判据少触发 30 秒（constraint ①：先证它会红，别让取整吃掉红侧）。
// 取整只留给显示层（report / 人读行），判定拿 exact。
export function mergeWaitSql(nowMs) {
  return `select status, count(*), max((${nowMs}-created_at)/60000.0)
     from task_ledger where task_id like '%--merge' group by status`;
}

// ── 台账 IO（只读；任何失败都归 2，不归 1） ──────────────────────────────────────────

function runSqlite(dbPath, query) {
  let out;
  try {
    out = execFileSync("sqlite3", ["-cmd", ".timeout 5000", dbPath, query], {
      encoding: "utf8",
      maxBuffer: 32 << 20,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (err) {
    if (err && err.code === "ENOENT") {
      throw new ProbeError(`sqlite3 not found on PATH（读 ${dbPath} 需要它）`);
    }
    const stderr = String((err && err.stderr) || "").trim();
    throw new ProbeError(`sqlite3 failed on ${dbPath}: ${stderr || (err && err.message) || err}`);
  }
  return out.trim() ? out.trim().split("\n") : [];
}

const lines = (rows) => rows.map((line) => line.split("|"));

// ── self-test：四个 flag 的红/绿两向 + 边界 + 毫秒口径（不碰真台账） ────────────────

const SELF_TEST_CASES = [
  {
    name: "baseline 真实快照（2026-12-13T08:30）四个 flag 全红",
    input: {
      runningTotal: 7, queuedTotal: 90, ceiling: 10,
      mergeReadyMaxMin: 1542, mergeQueued: 26,
      multiChanges: 71, batchChanges: 36,
      mechEvents: { "tasks.segment_switch_deferred": 0, "segment_worker.card": 0 }, mechTotal: 0,
    },
    fire: ["capacity_idle_while_queued", "merge_head_wait", "batch_registration", "flow_mechanism_absent", "segment_switch_deferred_absent", "segment_worker_absent"],
  },
  {
    name: "健康态全部 flag 全绿",
    input: {
      runningTotal: 10, queuedTotal: 0, ceiling: 10,
      mergeReadyMaxMin: 5, mergeQueued: 0,
      multiChanges: 10, batchChanges: 0,
      mechEvents: { "tasks.segment_switch_deferred": 3, "segment_worker.card": 12 }, mechTotal: 15,
    },
    fire: [],
  },
  {
    name: "边界不触（running==ceiling、merge 恰好 60、batch 恰好半数、机制 1 条）",
    input: {
      runningTotal: 10, queuedTotal: 5, ceiling: 10,
      mergeReadyMaxMin: 60, mergeQueued: 1,
      multiChanges: 10, batchChanges: 5,
      mechEvents: { "tasks.segment_switch_deferred": 1, "segment_worker.card": 1 }, mechTotal: 2,
    },
    fire: [],
  },
  {
    name: "边界触（差 1 到 ceiling、61 分钟、6/10 过半、机制 0）",
    input: {
      runningTotal: 9, queuedTotal: 1, ceiling: 10,
      mergeReadyMaxMin: 61, mergeQueued: 0,
      multiChanges: 10, batchChanges: 6,
      mechEvents: { "tasks.segment_switch_deferred": 0, "segment_worker.card": 0 }, mechTotal: 0,
    },
    fire: ["capacity_idle_while_queued", "merge_head_wait", "batch_registration", "flow_mechanism_absent", "segment_switch_deferred_absent", "segment_worker_absent"],
  },
  {
    name: "半接：换段抑制已落但常驻工人仍 0 → 只报常驻工人缺席",
    input: {
      runningTotal: 10, queuedTotal: 0, ceiling: 10,
      mergeReadyMaxMin: 1, mergeQueued: 0,
      multiChanges: 0, batchChanges: 0,
      mechEvents: { "tasks.segment_switch_deferred": 2, "segment_worker.card": 0 }, mechTotal: 2,
    },
    fire: ["segment_worker_absent"],
  },
];

function runSelfTest() {
  const results = [];
  const check = (name, ok, detail = "") => results.push({ name, ok, detail });

  // tasks.yaml 2.3 的两条 file-contains 判据点名这两个 flag 字面量。名字被改掉时
  // 先在这里红，别等 gate 才发现对外契约断了。
  const source = readFileSync(fileURLToPath(import.meta.url), "utf8");
  for (const name of ["capacity_idle_while_queued", "merge_head_wait"]) {
    check(`contract: 源码点名 ${name}`, source.includes(`"${name}"`));
  }

  for (const c of SELF_TEST_CASES) {
    const got = evaluateFlags(c.input).map((f) => f.code).sort();
    const want = [...c.fire].sort();
    check(`flags: ${c.name}`, JSON.stringify(got) === JSON.stringify(want), `got=${JSON.stringify(got)} want=${JSON.stringify(want)}`);
  }

  // ceiling 非法值必须抛（否则判据恒不触发）
  for (const bad of ["abc", "0", "-1", "", "1.5"]) {
    let threw = false;
    try {
      parseCeiling(bad);
    } catch {
      threw = true;
    }
    check(`ceiling 非法值 ${JSON.stringify(bad)} 必须报错`, threw);
  }
  check("ceiling 合法值 10", parseCeiling("10") === 10);

  // 毫秒口径：真 sqlite3、临时库；30 秒跨度必须算 batch，2 分钟跨度必须算 spread。
  // 旧代码 span<=60 在同一夹具上得 batch=0 —— 这条就是能红的那一侧。
  const tmp = mkdtempSync(path.join(os.tmpdir(), "probe-ledger-"));
  try {
    const fixture = path.join(tmp, "fixture.db");
    runSqlite(fixture, "create table task_ledger (change_id text, created_at integer)");
    runSqlite(
      fixture,
      `insert into task_ledger values
         ('ch-batch', 1000), ('ch-batch', 31000),
         ('ch-spread', 0), ('ch-spread', 120000)`,
    );
    const parsed = parseSpanRows(runSqlite(fixture, spanClassSql()));
    check(
      "span 口径：30 秒跨度算 batch、120 秒算 spread",
      parsed.batch === 1 && parsed.spread === 1,
      `got=${JSON.stringify(parsed)}`,
    );
    const oldBug = parseSpanRows(runSqlite(fixture, spanClassSql(60)));
    check(
      "span 口径负例：旧阈值 60(=60ms) 在同一夹具上把两个 change 全漏判成 spread（证明本判据会红）",
      oldBug.batch === 0 && oldBug.spread === 2,
      `got=${JSON.stringify(oldBug)}`,
    );

    // merge 龄期：判定必须用毫秒原值比 60 分。60 分 24 秒在旧 round() 口径下得 60 分 ->
    // 判绿漏判；这条夹具就是新判据会红、旧口径不会红的那一侧。
    const mergeNow = 1_800_000_000_000;
    const mergeDb = path.join(tmp, "merge.db");
    runSqlite(mergeDb, "create table task_ledger (task_id text, status text, created_at integer)");
    runSqlite(mergeDb, `insert into task_ledger values ('ch--merge', 'ready', ${mergeNow - 3_624_000})`);
    const mergeExact = Number((lines(runSqlite(mergeDb, mergeWaitSql(mergeNow))).find(([s]) => s === "ready") ?? [])[2]);
    check(
      "merge 龄期：60 分 24 秒（60.4）按毫秒原值判红",
      mergeExact > MERGE_WAIT_MINUTES && Math.round(mergeExact * 10) / 10 === 60.4,
      `exact=${mergeExact}`,
    );
    const mergeRoundedOld = Number(
      (lines(
        runSqlite(
          mergeDb,
          `select status, count(*), round(max((${mergeNow}-created_at)/60000.0))
             from task_ledger where task_id like '%--merge' group by status`,
        ),
      ).find(([s]) => s === "ready") ?? [])[2],
    );
    check(
      "merge 龄期负例：旧 round() 口径在同一夹具上得 60 分、不触发（证明新判据不是恒真）",
      mergeRoundedOld === 60 && !(mergeRoundedOld > MERGE_WAIT_MINUTES),
      `rounded=${mergeRoundedOld}`,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }

  // 错误路径：库不存在 / 文件不是库，都必须走 2 而不是崩成 1
  check("不存在的库 -> ProbeError", (() => {
    try {
      runSqlite(path.join(tmp, "absent.db"), "select 1");
      return false;
    } catch (err) {
      return err instanceof ProbeError;
    }
  })());
  check("不是库的文件 -> ProbeError", (() => {
    try {
      runSqlite(fileURLToPath(import.meta.url), "select 1");
      return false;
    } catch (err) {
      return err instanceof ProbeError;
    }
  })());

  const failed = results.filter((r) => !r.ok);
  if (failed.length) {
    for (const r of failed) console.log(`not ok - ${r.name}${r.detail ? ` (${r.detail})` : ""}`);
    console.error(`probe-ledger --self-test: ${failed.length}/${results.length} failed`);
    return EXIT_ERROR;
  }
  console.log(`probe-ledger --self-test: ok - ${results.length}/${results.length}`);
  return EXIT_GREEN;
}

// ── main ─────────────────────────────────────────────────────────────────────────────

function main() {
  const argv = process.argv.slice(2);
  const flag = (name) => argv.includes(name);
  const opt = (name, dflt) => {
    const i = argv.indexOf(name);
    return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : dflt;
  };

  if (flag("--self-test")) return runSelfTest();

  const db = opt("--db", path.join(os.homedir(), ".facet", "tide.db"));
  const ceiling = parseCeiling(opt("--ceiling", process.env.TIDE_SESSION_MAX_LIVE || 10));
  const asJson = flag("--json");

  if (!existsSync(db)) throw new ProbeError(`no ledger at ${db} (pass --db)`);

  const nowMs = Date.now();

  // 1) segment composition + capacity idleness (disease 1 & 2)
  const rows = lines(
    runSqlite(
      db,
      `select kind,
              sum(status in ('ready','offered','queued','running')),
              sum(status='running'), sum(status='offered'), sum(status='queued')
         from task_ledger group by kind`,
    ),
  );

  const active = {};
  const running = {};
  const queued = {};
  for (const [kind, a, r, , q] of rows) {
    active[kind || "implement"] = Number(a);
    running[kind || "implement"] = Number(r);
    queued[kind || "implement"] = Number(q);
  }
  const runningTotal = Object.values(running).reduce((a, b) => a + b, 0);
  const queuedTotal = Object.values(queued).reduce((a, b) => a + b, 0);

  // 2) merge head-of-line wait (disease 1's sharpest edge) —— 精确到毫秒，判定不取整
  const merge = lines(runSqlite(db, mergeWaitSql(nowMs)));
  const mergeReadyMaxMin = Number((merge.find(([s]) => s === "ready") ?? [])[2] ?? 0) || 0;
  const mergeQueued = Number((merge.find(([s]) => s === "queued") ?? [])[1] ?? 0) || 0;
  const mergeReadyDisplay = Math.round(mergeReadyMaxMin * 10) / 10;

  // 3) batch registration (disease 3's substrate): multi-card changes whose cards all
  //    landed inside BATCH_SPAN_MS
  const { batch: batchChanges, spread } = parseSpanRows(runSqlite(db, spanClassSql()));
  const multiChanges = batchChanges + spread;

  // 4) mechanism absence: are the new events flowing at all?
  const mech = lines(
    runSqlite(
      db,
      `select kind, count(*) from task_events
        where kind in ('${MECH_EVENTS.join("','")}')
        group by kind`,
    ),
  );
  const mechEvents = Object.fromEntries(mech.map(([k, n]) => [k, Number(n)]));
  const mechTotal = Object.values(mechEvents).reduce((a, b) => a + b, 0);

  const flags = evaluateFlags({
    runningTotal, queuedTotal, ceiling, mergeReadyMaxMin, mergeQueued,
    multiChanges, batchChanges, mechEvents, mechTotal,
  });

  const report = {
    db,
    ceiling,
    thresholds: { mergeWaitMinutes: MERGE_WAIT_MINUTES, batchSpanMs: BATCH_SPAN_MS, batchShare: BATCH_SHARE },
    active,
    running,
    queued,
    runningTotal,
    queuedTotal,
    merge: { readyMaxMinutes: mergeReadyDisplay, readyMaxMinutesExact: mergeReadyMaxMin, queued: mergeQueued },
    changes: { multi: multiChanges, batch: batchChanges },
    mechanismEvents: mechEvents,
    flags,
    verdict: flags.length ? "red" : "green",
  };

  if (asJson) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`probe-ledger: ${db}`);
    console.log(`  段配额 active  implement=${active.implement ?? 0} review=${active.review ?? 0} verify=${active.verify ?? 0}`);
    console.log(`  产能          running=${runningTotal}/${ceiling}  queued=${queuedTotal}`);
    console.log(`  merge 头阻    ready 最老 ${mergeReadyDisplay} 分钟  queued=${mergeQueued}`);
    console.log(`  批量立账      ${batchChanges}/${multiChanges} 个多卡 change 在 ${BATCH_SPAN_MS / 1000} 秒内齐`);
    console.log(`  机制事件      ${JSON.stringify(mechEvents)}`);
    for (const f of flags) console.log(`  ✗ ${f.code}: ${f.detail}`);
    console.log(`  verdict: ${report.verdict}`);
  }
  return flags.length ? EXIT_RED : EXIT_GREEN;
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
}

if (isMain()) {
  // exitCode 而非 process.exit()：管道下的 stdout 要能刷完再退，调度方读的是这个码。
  try {
    process.exitCode = main();
  } catch (err) {
    const msg = String((err && err.message) || err);
    const asJson = process.argv.slice(2).includes("--json");
    // 任何失败必须是 2：探针读不了台账而崩成 1 时，定时读者会把「探针坏了」读成「三病在」。
    if (asJson) console.log(JSON.stringify({ verdict: "error", error: msg }, null, 2));
    else console.error(`probe-ledger: ${msg}`);
    process.exitCode = EXIT_ERROR;
  }
}
