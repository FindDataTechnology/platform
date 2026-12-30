// Probe the /tide board's paging on a phone, against the REAL ledger (round 22).
//
// Round 20 fixed the board's readability; the board still asked for the whole
// ledger in one request. Measured on the live ledger (2330 rows):
//   · response 516KB
//   · server buildTideTasks took 12–44s — one `SELECT … FROM task_events
//     WHERE task_id = ?` per task over the synchronous PG bridge (an N+1)
// Round 22 batches the evidence query, adds limit/offset/sort/dir to
// /api/tide/tasks, and makes the page fetch one phone screenful at a time with
// 「加载更多」.
//
// The port-3155 instance is an older release that predates those query params,
// so this probe mounts the route from THIS checkout (in-process express over
// the real PG ledger) behind the static SPA proxy, then drives the phone:
//   first paint = 20 cards + 「已显示 20 / 共 N 条」+ 「加载更多」
//   tap 加载更多 = 40 cards, still no duplicate task id
//   and records what each /api/tide/tasks request actually cost.
//
// Usage:
//   node scripts/mobile-tide-board-paging-probe.mjs \
//        --out evidence/mobile-audit/api-mode-r22 --name tide-paging

import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const OUT = path.resolve(ROOT, arg("out", "evidence/mobile-audit/api-mode-r22"));
const NAME = arg("name", "tide-paging");
const GATEWAY_PORT = Number(arg("gateway-port", "4390")) // 4190 is on the fetch "bad port" list (undici refuses it);
const PROXY_PORT = Number(arg("proxy-port", "4181"));
const TIMEOUT_MS = Number(arg("timeout", "60000"));
const GW = `http://127.0.0.1:${GATEWAY_PORT}`;
const PX = `http://127.0.0.1:${PROXY_PORT}`;

const { default: express } = await import("express");
const { registerTideOverviewRoutes, tideDbPath } = await import("../facet/tide-overview-routes.js");

// ── in-process gateway: the real route from this checkout + /api/config ──────
const app = express();
app.use(express.json());
app.get("/api/config", (_req, res) => {
  // What a real deployment returns (loopback board URL); serve-spa-static
  // rewrites a loopback board url to the proxy's own origin, like production.
  res.json({ tideBoardUrl: GW, capabilities: { devicePairing: false } });
});
// The SPA asks who is logged in before it renders a route; without this the
// page stops at 「无法加载认证状态」 and never asks the board for a row.
app.get("/api/auth/me", (_req, res) => {
  res.json({ mode: "none", email: "owner@local", groups: [], adminGroups: [], isAdmin: false, authenticated: true, loginUrl: "", logoutUrl: "", ssoConfigured: false, ssoAuthenticated: false, ssoEmail: null });
});
registerTideOverviewRoutes(app, {
  resolveUser: () => ({ email: "probe@local", via: "local" }),
  posture: { localMode: true },
});
const gateway = app.listen(GATEWAY_PORT, "127.0.0.1", () => console.error("[paging-probe] gateway listening", JSON.stringify(gateway.address())));
gateway.on("error", (e) => console.error("[paging-probe] gateway error", e.code, e.message));

// ── static SPA proxy → in-process gateway ────────────────────────────────────
const proxy = spawn(
  process.execPath,
  ["scripts/serve-spa-static.mjs", "--root", "web/dist", "--port", String(PROXY_PORT), "--api", GW],
  { cwd: ROOT, stdio: "ignore" },
);
const waitUp = async (url, ms) => {
  const until = Date.now() + ms;
  let last = null;
  while (Date.now() < until) {
    try {
      const r = await fetch(url);
      if (r.ok) return true;
      last = `HTTP ${r.status}`;
    } catch (err) {
      last = String(err?.cause?.code ?? err?.message ?? err);
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  console.error(`[paging-probe] ${url} not up: ${last}`);
  return false;
};

const cleanups = [];
cleanups.push(() => gateway.close());
cleanups.push(() => proxy.kill("SIGTERM"));

try {
  if (!(await waitUp(`${GW}/api/tide/tasks?limit=1`, TIMEOUT_MS))) throw new Error("in-process gateway did not come up");
  if (!(await waitUp(`${PX}/`, TIMEOUT_MS))) throw new Error("static proxy did not come up");

  // ── 1. the route itself, over real HTTP, on the real ledger ───────────────
  const hit = async (qs) => {
    const t = Date.now();
    const r = await fetch(`${GW}/api/tide/tasks${qs ? `?${qs}` : ""}`);
    const buf = Buffer.from(await r.arrayBuffer());
    const ms = Date.now() - t;
    let body = null;
    try {
      body = JSON.parse(buf.toString("utf8"));
    } catch {
      /* keep null */
    }
    return { qs: qs || "(none)", status: r.status, ms, bytes: buf.length, body };
  };
  const p1 = await hit("limit=20&offset=0");
  const p1b = await hit("limit=20&offset=0");
  const p2 = await hit("limit=20&offset=20");
  const sortedAsc = await hit("limit=20&sort=taskId&dir=asc");
  const badLimit = await hit("limit=500");
  const zeroLimit = await hit("limit=0");
  const offsetOnly = await hit("offset=20");
  const badSort = await hit("limit=5&sort=nope");
  const badOffset = await hit("limit=5&offset=abc");
  const all = await hit("");

  const ids = (b) => (Array.isArray(b?.tasks) ? b.tasks.map((x) => x.taskId) : []);
  const overlap = ids(p1.body).filter((id) => ids(p2.body).includes(id));
  const endpoint = {
    page1: { status: p1.status, ms: p1.ms, bytes: p1.bytes, count: p1.body?.count, total: p1.body?.total, hasMore: p1.body?.hasMore, limit: p1.body?.limit, offset: p1.body?.offset },
    page1Repeat: { status: p1b.status, ms: p1b.ms, bytes: p1b.bytes, count: p1b.body?.count, total: p1b.body?.total },
    page2: { status: p2.status, ms: p2.ms, bytes: p2.bytes, count: p2.body?.count, total: p2.body?.total, hasMore: p2.body?.hasMore, offset: p2.body?.offset },
    pageOverlap: overlap,
    sortedByTaskAsc: { status: sortedAsc.status, first: ids(sortedAsc.body)[0] ?? null, isSorted: JSON.stringify(ids(sortedAsc.body)) === JSON.stringify([...ids(sortedAsc.body)].sort()) },
    all: { status: all.status, ms: all.ms, bytes: all.bytes, count: all.body?.count, total: all.body?.total, hasMore: all.body?.hasMore, limit: all.body?.limit },
    rejections: [badLimit, zeroLimit, offsetOnly, badSort, badOffset].map((r) => ({ qs: r.qs, status: r.status, reason: r.body?.error?.reason ?? null })),
  };

  // ── 2. the phone ──────────────────────────────────────────────────────────
  const { chromium, devices } = await import("playwright");
  const browser = await chromium.launch({ channel: process.env.MOBILE_GATE_BROWSER_CHANNEL || "chrome" });
  const context = await browser.newContext({ ...devices["iPhone 13"], locale: "zh-CN", colorScheme: "light" });
  const page = await context.newPage();

  const reqs = [];
  const netLog = [];
  const pageErrors = [];
  page.on("console", (m) => { if (m.type() === "error") pageErrors.push(m.text().slice(0, 200)); });
  page.on("pageerror", (e) => pageErrors.push(String(e?.message ?? e).slice(0, 200)));
  page.on("requestfailed", (r) => netLog.push(`FAILED ${r.url().replace(PX, "")} ${r.failure()?.errorText ?? ""}`));
  page.on("response", (r) => {
    const u = r.url().replace(PX, "");
    if (/\/api\/|\/tide$/.test(u)) netLog.push(`${r.status()} ${u.replace(/\?.*/, "")}`);
  });
  page.on("response", async (r) => {
    if (!r.url().includes("/api/tide/tasks")) return;
    let bytes = null;
    try {
      bytes = (await r.body()).length;
    } catch {
      /* body not available */
    }
    reqs.push({ url: r.url().replace(PX, ""), status: r.status(), bytes });
  });

  let reportDiag = null;
  const t0 = Date.now();
  await page.goto(`${PX}/tide?view=tasks`, { waitUntil: "load", timeout: TIMEOUT_MS });
  const gotCards = await page
    .waitForSelector("[data-testid=tide-card]", { timeout: TIMEOUT_MS })
    .then(() => true)
    .catch(() => false);
  const firstPaintMs = Date.now() - t0;

  const read = () =>
    page.evaluate(() => {
      const cards = [...document.querySelectorAll("[data-testid=tide-card]")];
      const idsOnScreen = cards.map((c) => c.querySelector(".font-mono")?.textContent?.trim() ?? "");
      const status = document.querySelector("[data-testid=tide-paging-status]")?.textContent?.trim() ?? null;
      const more = document.querySelector("[data-testid=tide-load-more]");
      return {
        cards: cards.length,
        uniqueCards: new Set(idsOnScreen).size,
        firstCard: cards[0]?.textContent?.replace(/\s+/g, " ").trim().slice(0, 120) ?? null,
        lastCard: cards.at(-1)?.textContent?.replace(/\s+/g, " ").trim().slice(0, 120) ?? null,
        pagingStatus: status,
        loadMoreShown: Boolean(more),
        loadMoreLabel: more?.textContent?.trim() ?? null,
        loadMoreHeight: more ? Math.round(more.getBoundingClientRect().height) : null,
        scrollWidth: document.documentElement.scrollWidth,
        viewportWidth: window.innerWidth,
        errorShown: Boolean(document.querySelector("[data-testid=tide-error]")),
      };
    });

  const first = gotCards ? await read() : null;
  if (!gotCards) {
    const diag = await page.evaluate(() => ({
      url: location.href,
      title: document.title,
      bodyText: (document.body?.innerText ?? "").replace(/\s+/g, " ").slice(0, 400),
      scripts: document.querySelectorAll("script").length,
      rootChildren: document.getElementById("root")?.childElementCount ?? null,
    }));
    console.error("[paging-probe] no cards; diag:", JSON.stringify(diag));
    console.error("[paging-probe] net:", JSON.stringify(netLog.slice(-20)));
    console.error("[paging-probe] console errors:", JSON.stringify(pageErrors.slice(0, 10)));
    reportDiag = diag;
  }
  let second = null;
  if (first?.loadMoreShown) {
    const before = reqs.length;
    await page.click("[data-testid=tide-load-more]");
    const grew = await page
      .waitForFunction((n) => document.querySelectorAll("[data-testid=tide-card]").length > n, first.cards, { timeout: TIMEOUT_MS })
      .then(() => true)
      .catch(() => false);
    // let the paging status re-render
    await page.waitForTimeout(300);
    second = { grew, ...(await read()), newRequests: reqs.slice(before) };
  }
  // Bring the paging controls into view so the shot shows what changed:
  // 「已显示 40 / 共 2330 条」+ 「加载更多」.
  await page.evaluate(() => document.querySelector("[data-testid=tide-paging]")?.scrollIntoView({ block: "end" })).catch(() => null);
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(OUT, `${NAME}.png`), fullPage: false }).catch(() => null);

  const report = {
    schema: "mobile-tide-board-paging-probe/1",
    probedAt: new Date().toISOString(),
    viewport: "390x844 (iPhone 13)",
    ledger: tideDbPath(),
    gateway: GW,
    proxy: PX,
    endpoint,
    phone: { firstPaintMs, first, second, requests: reqs, networkTrace: netLog.slice(-30), consoleErrors: pageErrors.slice(0, 10), diag: reportDiag },
  };

  mkdirSync(OUT, { recursive: true });
  writeFileSync(path.join(OUT, `${NAME}.json`), `${JSON.stringify(report, null, 2)}\n`);

  const md = [];
  md.push("# 手机 /tide 看板按页取数（真实台账 · 真实 HTTP）", "");
  md.push(`- 台账：\`${report.ledger}\`（真实 PG）`);
  md.push(`- 路由：本仓 \`facet/tide-overview-routes.js\` 挂 in-process express（\`${GW}\`）→ 静态代理 \`${PX}\` → iPhone 13 视口`);
  md.push(`- 探针时间：${report.probedAt}`, "");
  md.push("## 接口（/api/tide/tasks）", "");
  md.push("| 请求 | 状态 | 耗时 ms | 字节 | count | total | hasMore |", "|---|---|---|---|---|---|---|");
  const row = (label, r) => md.push(`| ${label} | ${r.status} | ${r.ms} | ${r.bytes} | ${r.count ?? "—"} | ${r.total ?? "—"} | ${r.hasMore ?? "—"} |`);
  row("`limit=20&offset=0`（首屏）", endpoint.page1);
  row("`limit=20&offset=0`（复测）", endpoint.page1Repeat);
  row("`limit=20&offset=20`（第二页）", endpoint.page2);
  row("无分页参数（旧行为，全量）", endpoint.all);
  md.push("", `- 两页重叠 taskId：${endpoint.pageOverlap.length} 条（应为 0）`);
  md.push(`- \`sort=taskId&dir=asc\` 首行：\`${endpoint.sortedByTaskAsc.first}\`，字典序升序：${endpoint.sortedByTaskAsc.isSorted ? "是" : "否"}`);
  md.push(`- 坏参数被显式拒绝（不静默退回全量）：${endpoint.rejections.map((r) => `\`${r.qs}\` → ${r.status} ${r.reason}`).join("；")}`);
  md.push("", "## 手机（390×844）", "");
  md.push(`- 首屏出卡片：${report.phone.firstPaintMs}ms`);
  if (first) {
    md.push(`- 卡片数 ${first.cards}（唯一 ${first.uniqueCards}）· 分页状态「${first.pagingStatus}」· 加载更多按钮：${first.loadMoreShown ? `有（${first.loadMoreHeight}px 高，字「${first.loadMoreLabel}」）` : "无"}`);
    md.push(`- 首张卡：${first.firstCard}`);
    md.push(`- 横向溢出：scrollWidth ${first.scrollWidth} / viewport ${first.viewportWidth}`);
  } else {
    md.push("- ❌ 没等到 tide-card");
  }
  if (second) {
    md.push(`- 点「加载更多」后：卡片数 ${second.cards}（唯一 ${second.uniqueCards}，增长 ${second.grew ? "是" : "否"}）· 分页状态「${second.pagingStatus}」· 按钮仍在：${second.loadMoreShown ? "是" : "否"}（没有更多时应消失）`);
    md.push(`- 这次点击发出的请求：${second.newRequests.map((r) => `${r.url} → ${r.status} / ${r.bytes}B`).join("；") || "无"}`);
  }
  md.push("", "## 手机端实际发出的 /api/tide/tasks 请求", "");
  for (const r of reqs) md.push(`- \`${r.url}\` → ${r.status} / ${r.bytes}B`);
  md.push("", `- 截图：\`${NAME}.png\``, "");
  writeFileSync(path.join(OUT, `${NAME}.md`), `${md.join("\n")}\n`);

  console.log(md.join("\n"));
  await browser.close();
} finally {
  for (const c of cleanups) {
    try {
      c();
    } catch {
      /* already gone */
    }
  }
}
