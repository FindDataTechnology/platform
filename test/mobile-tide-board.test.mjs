// Pure-rule tests for the tide board row view (round 20).
//
// Pins what a phone actually showed on the live 2330-task ledger at 390×844
// before this round: the `updated` column was a 13-digit epoch number, the
// status/verdict cells were the ledger's English words in a Chinese UI,
// `cancelled` (735 rows) could not be selected in the status filter, and the
// table headers were hard-coded English. The fixture is trimmed verbatim from
// GET /api/tide/tasks on 127.0.0.1:3155 — types included, especially the
// numeric `updatedAt` and the 1970-era stamp on one real row.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  MOBILE_TIDE_BOARD_CORE_REL,
  MOBILE_TIDE_BOARD_LOCALES,
  MOBILE_TIDE_BOARD_PAGE_REL,
  evaluateMobileTideBoard,
} from "../scripts/mobile-parity-gate.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");

async function loadKernel() {
  const dir = mkdtempSync(path.join(tmpdir(), "mobile-tide-board-"));
  writeFileSync(path.join(dir, "mobile-time.mts"), read("packages/core/src/mobile-time.ts"));
  const src = read(MOBILE_TIDE_BOARD_CORE_REL).replace('from "./mobile-time"', 'from "./mobile-time.mts"');
  writeFileSync(path.join(dir, "tide-board.mts"), src);
  return import(pathToFileURL(path.join(dir, "tide-board.mts")).href);
}

const k = await loadKernel();
const SAMPLE = JSON.parse(read("test/fixtures/tide-tasks-live-sample.json"));

test("真样本：每一行都归一化出来，每一行的状态都有词条 key（不是英文原词上屏）", () => {
  const rows = k.normalizeTideBoard(SAMPLE);
  assert.equal(rows.length, SAMPLE.tasks.length, "真样本每一条都要归一化出来");
  assert.equal(rows.length, 10);
  for (const r of rows) {
    assert.ok(r.statusKey, `${r.taskId} 的 status=${r.status} 没有词条 key，手机界面会显示英文原词`);
    assert.ok(r.statusKey.startsWith("tideBoard.statuses."));
  }
  const byStatus = (s) => rows.find((r) => r.status === s);
  for (const s of ["blocked", "queued", "ready", "offered", "done", "cancelled", "failed"]) {
    assert.ok(byStatus(s), `真样本里应当有 ${s} 这一行`);
    assert.equal(byStatus(s).statusKey, `tideBoard.statuses.${s}`);
  }
});

test("真样本：筛选清单必须能选到 cancelled（真实台账 735 条）", () => {
  assert.ok(k.TIDE_BOARD_STATUSES.includes("cancelled"));
  assert.equal(k.TIDE_BOARD_STATUSES[0], "all");
  // 真样本出现过的每个状态都能在筛选清单里找到
  const seen = new Set(SAMPLE.tasks.map((t) => t.status));
  for (const s of seen) assert.ok(k.TIDE_BOARD_STATUSES.includes(s), `筛选里没有 ${s}`);
});

test("真样本：Gate 判定走词条 key；null 判定保持 null（页面显示 —，不显示 'null'）", () => {
  const rows = k.normalizeTideBoard(SAMPLE);
  const withVerdict = rows.find((r) => r.gateVerdict === "env_gated_pending");
  assert.equal(withVerdict.gateKey, "tideBoard.verdicts.env_gated_pending");
  const pass = rows.find((r) => r.gateVerdict === "pass");
  assert.equal(pass.gateKey, "tideBoard.verdicts.pass");
  const block = rows.find((r) => r.gateVerdict === "block");
  assert.equal(block.gateKey, "tideBoard.verdicts.block");
  const fail = rows.find((r) => r.gateVerdict === "fail");
  assert.equal(fail.gateKey, "tideBoard.verdicts.fail");
  const unknown = rows.find((r) => r.gateVerdict === "unknown");
  assert.equal(unknown.gateKey, "tideBoard.verdicts.unknown");
  const none = rows.find((r) => r.gateVerdict === null);
  assert.equal(none.gateKey, null);
  // 台账实发的每个判定词都在 TIDE_BOARD_VERDICTS 里
  for (const v of new Set(SAMPLE.tasks.map((t) => t.gateVerdict).filter(Boolean))) {
    assert.ok(k.TIDE_BOARD_VERDICTS.includes(v), `判定词 ${v} 没登记`);
  }
});

test("真样本：epoch 毫秒的 updatedAt 变成 ISO 与可读时间（不是 13 位数字）", () => {
  const rows = k.normalizeTideBoard(SAMPLE, new Date(1798399402371));
  const first = rows.find((r) => r.taskId === "bl-tide-offer-claim-window--merge");
  assert.equal(first.updatedAt, new Date(1798399402371).toISOString());
  assert.equal(first.updatedAtMs, 1798399402371);
  assert.match(first.updatedLabel, /^\d{2}:\d{2}$/, "同一天显示 HH:MM");
  assert.ok(!/\d{13}/.test(first.updatedLabel));
});

test("时间标签三档：同日 HH:MM / 同年 MM-DD HH:MM / 跨年 YYYY-MM-DD", () => {
  const stamp = new Date(2026, 11, 27, 19, 23);
  assert.equal(k.tideBoardTimeLabel(stamp, new Date(2026, 11, 27, 8, 0)), "19:23");
  assert.equal(k.tideBoardTimeLabel(stamp, new Date(2026, 11, 28, 8, 0)), "12-27 19:23");
  assert.equal(k.tideBoardTimeLabel(stamp, new Date(2027, 0, 2, 8, 0)), "2026-12-27");
  assert.equal(k.tideBoardTimeLabel(null, new Date()), "—");
  assert.equal(k.tideBoardTimeLabel("not a date", new Date()), "—");
});

test("真样本里那条 updatedAt=200 的行：不显示 1970-01-01，而是「—」且排最后", () => {
  const rows = k.normalizeTideBoard(SAMPLE, new Date(1798399402371));
  const bogus = rows.find((r) => r.taskId === "task-4da844892cb3f");
  assert.equal(bogus.updatedAt, null);
  assert.equal(bogus.updatedAtMs, null);
  assert.equal(bogus.updatedLabel, "—");
  for (const dir of ["asc", "desc"]) {
    const sorted = k.sortTideBoardRows(rows, "updatedAt", dir);
    assert.equal(sorted[sorted.length - 1].taskId, "task-4da844892cb3f", `${dir} 时没有时间的行必须排最后`);
  }
});

test("排序：updatedAt 降序第一行是最新的那条；taskId 排序可回退", () => {
  const rows = k.normalizeTideBoard(SAMPLE, new Date(1798399402371));
  const desc = k.sortTideBoardRows(rows, "updatedAt", "desc");
  assert.equal(desc[0].updatedAtMs, Math.max(...SAMPLE.tasks.map((t) => t.updatedAt).filter((v) => v > 1e12)));
  const byId = k.sortTideBoardRows(rows, "taskId", "asc");
  assert.deepEqual(
    byId.map((r) => r.taskId),
    [...byId.map((r) => r.taskId)].sort((a, b) => a.localeCompare(b)),
  );
  assert.equal(k.sortTideBoardRows(rows, null, "asc"), rows, "没选排序键时原样返回（不动对象）");
});

test("真样本：截图证据只留 kind=screenshot 且带 path 的", () => {
  const rows = k.normalizeTideBoard(SAMPLE);
  const withShots = rows.find((r) => r.evidenceShots.length > 0);
  assert.ok(withShots, "真样本里应有一行带截图证据");
  for (const r of rows) {
    for (const s of r.evidenceShots) assert.ok(s.path && typeof s.path === "string");
  }
});

test("真样本：没 taskId 的行丢掉（没人叫得出名字的行不可操作）；裸数组也接", () => {
  assert.equal(k.normalizeTideBoard({ tasks: [{ status: "queued" }, ...SAMPLE.tasks.slice(0, 2)] }).length, 2);
  assert.equal(k.normalizeTideBoard(SAMPLE.tasks.slice(0, 2)).length, 2);
  assert.deepEqual(k.normalizeTideBoard(null), []);
});

// ── 门的规则：看板页不许退回原样上屏 ────────────────────────────────────────
const realLocales = () => {
  const out = {};
  for (const loc of MOBILE_TIDE_BOARD_LOCALES) out[loc] = JSON.parse(read(`web/src/locales/${loc}/common.json`));
  return out;
};
const realInput = () => ({
  coreSource: read(MOBILE_TIDE_BOARD_CORE_REL),
  pageSource: read(MOBILE_TIDE_BOARD_PAGE_REL),
  locales: realLocales(),
});

test("门：真实文件通过（mobile-tide-board-parity/1）", () => {
  const r = evaluateMobileTideBoard(realInput());
  assert.equal(r.ok, true, r.problems.join(" ; "));
  assert.equal(r.schema, "mobile-tide-board-parity/1");
});

test("门：看板页把 row.updatedAt / row.status / row.gateVerdict 原样上屏 → 判红", () => {
  for (const field of ["updatedAt", "status", "gateVerdict"]) {
    const inp = realInput();
    inp.pageSource = inp.pageSource.replace("</table>", `<td>{renderValue(row.${field})}</td></table>`);
    assert.ok(inp.pageSource.includes(`renderValue(row.${field})`));
    const r = evaluateMobileTideBoard(inp);
    assert.equal(r.ok, false, `${field} 应为红`);
    assert.ok(r.problems.some((p) => p.includes(`row.${field}`)), r.problems.join(" ; "));
  }
});

test("门：页面自己写 STATUS_OPTIONS / 不走 normalizeTideBoard → 判红", () => {
  const a = realInput();
  a.pageSource = `${a.pageSource}\nconst STATUS_OPTIONS = ["all", "queued"];\n`;
  let r = evaluateMobileTideBoard(a);
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.includes("STATUS_OPTIONS")));

  const b = realInput();
  b.pageSource = b.pageSource.replace(/normalizeTideBoard/g, "normalizeSomethingElse");
  r = evaluateMobileTideBoard(b);
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.includes("normalizeTideBoard")));
});

test("门：内核 TIDE_BOARD_STATUSES 漏掉 cancelled → 判红", () => {
  const inp = realInput();
  inp.coreSource = inp.coreSource.replace('  "cancelled",\n', "");
  const r = evaluateMobileTideBoard(inp);
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.includes("cancelled")));
});

test("门：任一语言缺 verdicts.env_gated_pending 或缺 statuses.cancelled → 判红", () => {
  const a = realInput();
  delete a.locales.ja.tideBoard.verdicts.env_gated_pending;
  let r = evaluateMobileTideBoard(a);
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.includes("ja") && p.includes("env_gated_pending")));

  const b = realInput();
  delete b.locales.fr.tideBoard.statuses.cancelled;
  r = evaluateMobileTideBoard(b);
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.includes("fr") && p.includes("cancelled")));
});

test("门：手机端退回 560px 宽的表格（没有 tide-cards 卡片列表）→ 判红", () => {
  const inp = realInput();
  inp.pageSource = inp.pageSource.replace(/data-testid="tide-cards"/g, 'data-testid="tide-list"');
  const r = evaluateMobileTideBoard(inp);
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.includes("tide-cards")), r.problems.join(" ; "));
});

test("门：手机端没有排序入口或排序不走词条 → 判红", () => {
  const a = realInput();
  a.pageSource = a.pageSource.replace(/tide-mobile-sort/g, "tide-mobile-tools");
  let r = evaluateMobileTideBoard(a);
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.includes("tide-mobile-sort")));

  const b = realInput();
  b.pageSource = b.pageSource.replace(/tideBoard\.sort\.updated/g, "sortUpdated");
  r = evaluateMobileTideBoard(b);
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.includes("tideBoard.sort.updated")));
});

test("门：任一语言缺 tideBoard.sort.task / sort.updated → 判红", () => {
  const a = realInput();
  delete a.locales.es.tideBoard.sort;
  const r = evaluateMobileTideBoard(a);
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.includes("es") && p.includes("sort")), r.problems.join(" ; "));
});
