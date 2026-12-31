// Measure the /tide board the way a phone shows it, against REAL board data.
//
// Why this exists: the viewport gate measures layout (overflow, control size,
// LCP) but it settles on a fixed timer and blocks non-origin requests. With the
// 2330-task ledger the board answers in ~0.9–3s and the rows only appear after
// that, so the gate screenshotted the skeleton — and with its external block
// on, the cross-port board URL got aborted and the gate screenshotted
// "读取 tide 台账失败" (round 20). Both are "pass" verdicts over a page that
// never showed a row. This probe waits for a real data row, then records what
// the first rows actually say.
//
// On a phone the board is a card list: the 6-column table is 560px wide and is
// desktop-only (round 20), because on a 390px screen the status / updated
// columns existed only behind a horizontal scroll.
//
// Usage:
//   node scripts/mobile-tide-board-probe.mjs --base http://127.0.0.1:4180 \
//        --out evidence/mobile-audit/api-mode-r20 --name tide-board-after

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const BASE = arg("base", "http://127.0.0.1:4180").replace(/\/$/, "");
const OUT = path.resolve(ROOT, arg("out", "evidence/mobile-audit/api-mode-r20"));
const NAME = arg("name", "tide-board");
const TIMEOUT_MS = Number(arg("timeout", "30000"));

const { chromium, devices } = await import("playwright");
const browser = await chromium.launch({ channel: process.env.MOBILE_GATE_BROWSER_CHANNEL || "chrome" });
const context = await browser.newContext({ ...devices["iPhone 13"], locale: "zh-CN", colorScheme: "light" });
const page = await context.newPage();

const t0 = Date.now();
let tasksStatus = null;
let tasksAt = null;
page.on("response", (r) => {
  if (r.url().includes("/api/tide/tasks")) {
    tasksStatus = r.status();
    tasksAt = Date.now() - t0;
  }
});
await page.goto(`${BASE}/tide?view=tasks`, { waitUntil: "load", timeout: TIMEOUT_MS });
const loadedAt = Date.now() - t0;

// Cards only exist once real rows arrived; the skeleton is not a board.
const gotRows = await page
  .waitForSelector("[data-testid=tide-board-page] [data-testid=tide-card]", { timeout: TIMEOUT_MS })
  .then(() => true)
  .catch(() => false);
const rowsAt = Date.now() - t0;

const report = {
  base: BASE,
  probedAt: new Date().toISOString(),
  viewport: "390x844 (iPhone 13)",
  tasksEndpoint: { status: tasksStatus, atMs: tasksAt },
  loadedAtMs: loadedAt,
  firstDataRowAtMs: gotRows ? rowsAt : null,
  tableRendered: gotRows,
  rows: [],
  headers: [],
  filterStatusOptions: [],
  overflowPx: null,
  smallControls: [],
  errorStateShown: false,
  loadingShown: false,
};

if (gotRows) {
  const measured = await page.evaluate(() => {
    const root = document.querySelector("[data-testid=tide-board-page]");
    const table = root.querySelector("table[data-testid=tide-table]");
    const headers = table
      ? [...table.querySelectorAll("thead th")].map((th) => th.innerText.trim().replace(/\s+/g, " "))
      : [];
    const cardEls = [...root.querySelectorAll("[data-testid=tide-card]")];
    const cards = cardEls
      .slice(0, 6)
      .map((c) =>
        c
          .innerText
          .split("\n")
          .map((x) => x.trim())
          .filter(Boolean)
          .join(" | "),
      );
    const cardRects = cardEls.slice(0, 6).map((c) => {
      const r = c.getBoundingClientRect();
      return { left: Math.round(r.left), right: Math.round(r.right) };
    });
    // Does the board require horizontal scrolling on a 390px viewport, or do
    // the cards (status + updated + task/change/verdict) fit as they are?
    const cardsFitViewport = cardEls.length > 0 && cardRects.every((r) => r.left >= 0 && r.right <= window.innerWidth);
    const tableHiddenOnMobile = table
      ? getComputedStyle(table.closest("div")).display === "none"
      : null;
    const select = root.querySelector("select[data-testid=tide-filter-status]");
    const options = select ? [...select.options].map((o) => ({ value: o.value, label: o.textContent.trim() })) : [];
    const small = [...document.querySelectorAll("button, a, input, select, [role=button]")]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && (r.width < 44 || r.height < 44);
      })
      .map((el) => `${el.tagName.toLowerCase()}[${Math.round(el.getBoundingClientRect().width)}x${Math.round(el.getBoundingClientRect().height)}]`);
    const text = document.body.innerText;
    return {
      headers,
      cards,
      cardsFitViewport,
      tableHiddenOnMobile,
      cardCount: cardEls.length,
      options,
      small,
      overflowPx: document.documentElement.scrollWidth - window.innerWidth,
      errorStateShown: /读取 tide 台账失败/.test(text),
      loadingShown: /正在读取潮汐台账/.test(text),
      pager: (root.innerText.match(/\d+\s*\/\s*\d+/) || [null])[0],
    };
  });
  Object.assign(report, {
    rows: measured.cards,
    cardsFitViewport: measured.cardsFitViewport,
    tableHiddenOnMobile: measured.tableHiddenOnMobile,
    cardCount: measured.cardCount,
    headers: measured.headers,
    filterStatusOptions: measured.options,
    overflowPx: measured.overflowPx,
    smallControls: measured.small,
    errorStateShown: measured.errorStateShown,
    loadingShown: measured.loadingShown,
    totalRowsInDom: measured.cardCount,
    pager: measured.pager,
  });
} else {
  const text = await page.evaluate(() => document.body.innerText.slice(0, 400));
  report.bodyTextSample = text.replace(/\n+/g, " | ");
  report.errorStateShown = /读取 tide 台账失败/.test(text);
  report.loadingShown = /正在读取潮汐台账/.test(text);
}

mkdirSync(OUT, { recursive: true });
await page.screenshot({ path: path.join(OUT, `${NAME}.png`) });
writeFileSync(path.join(OUT, `${NAME}.json`), `${JSON.stringify(report, null, 2)}\n`);

const md = [
  `# 手机 /tide 真数据实测（${report.base}，390×844）`,
  "",
  `探测时间：${report.probedAt}`,
  "",
  `- 节点：tasks 接口 HTTP ${report.tasksEndpoint.status} @ ${report.tasksEndpoint.atMs ?? "—"}ms；页面 load @ ${report.loadedAtMs}ms；第一张数据卡 @ ${report.firstDataRowAtMs ?? "未出现"}ms`,
  `- 看板是否渲染出真数据：**${report.tableRendered ? "是" : "否"}**（错误态 ${report.errorStateShown ? "有" : "无"} / 加载态 ${report.loadingShown ? "显示中" : "已结束"}）`,
  `- 横向溢出：${report.overflowPx ?? "—"}px；<44pt 控件：${report.smallControls.length}`,
  `- 手机布局：卡片列表（${report.tableHiddenOnMobile ? "560px 宽表格已在手机上隐藏" : "表格在手机上也显示着"}）；卡片无需横滑即可完整显示：**${report.cardsFitViewport ? "是" : "否"}**`,
  "",
  report.headers.length ? `桌面表头（词条化，手机上隐藏）：${report.headers.join(" | ")}` : "",
  "",
  ...(report.rows.length ? ["手机上前 6 张卡片实际显示：", "", "```", ...report.rows, "```", ""] : []),
  ...(report.filterStatusOptions.length
    ? [`状态筛选可选项：${report.filterStatusOptions.map((o) => `${o.value}=${o.label}`).join("、")}`, ""]
    : []),
].filter((l) => l !== undefined);
writeFileSync(path.join(OUT, `${NAME}.md`), `${md.join("\n")}\n`);

console.log(`[tide-board-probe] tableRendered=${report.tableRendered} firstRowAt=${report.firstDataRowAtMs}ms tasksHttp=${report.tasksEndpoint.status} cardsFit=${report.cardsFitViewport} tableHidden=${report.tableHiddenOnMobile} overflow=${report.overflowPx}px small=${report.smallControls.length}`);
for (const r of report.rows.slice(0, 3)) console.log(`  card: ${r}`);
console.log(`[tide-board-probe] headers: ${report.headers.join(" | ")}`);
console.log(`[tide-board-probe] wrote ${OUT}/${NAME}.{json,md,png}`);
await browser.close();
