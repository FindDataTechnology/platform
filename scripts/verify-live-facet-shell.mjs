// Live acceptance for overhaul-facet-shell-ia-and-space — the INTERACTIVE
// surfaces of the facet shell, against production.
//
//   node scripts/verify-live-facet-shell.mjs            # all sections
//   node scripts/verify-live-facet-shell.mjs --no-login # skip the signed-in half
//
// Why this exists on top of e2e/facet-shell.spec.js: the e2e suite runs against
// a stub identity on a local server, so it cannot see what only shows up with a
// real Logto account on the real deployment. Two production defects shipped
// past it (both found by this script's ancestors, hand-written twice):
//
//   • the account menu clipped its own first characters off the left edge at
//     390px while `document.scrollWidth` stayed 0 — a "no horizontal scroll"
//     guard is structurally blind to it, because the text is simply off-screen;
//   • signed-out deep links fall back to the landing page, which is the decided
//     contract (App.tsx viewFromHash) and NOT a defect — pinned here so a
//     future "fix" that loses the viewer's intent has to face a red run.
//
// Every assertion is paired so it cannot pass vacuously: the market search must
// first return a non-empty subset, then zero, then the full set again; the width
// matrix checks the panel's own box, not the document's scrollWidth.

import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dotenv = (k) => (readFileSync(path.join(ROOT, ".env"), "utf8").match(new RegExp(`^${k}=(.*)$`, "m")) || [])[1]?.trim();
const FACET = process.env.FACET_URL || "https://facet.finddatatech.cloud";
const EMAIL = dotenv("PAAS_TEST_IDENTIFIER");
const PASSWORD = dotenv("PAAS_TEST_PASSWORD");
const SKIP_LOGIN = process.argv.includes("--no-login");

// ── --probe: the availability check this surface never had ───────────────────
// The market plane is single-homed on one node and has NO external probe: on
// 2026-11-11 that node was suspended by the provider and 谦面 stayed 502 for
// ~50 minutes before a human noticed. `--probe` is the cheap half — no browser,
// no login, three URLs, one line of output, non-zero exit when any of them is
// unhealthy — so a cron/alert can run it every couple of minutes:
//
//   # /etc/cron.d/facet-probe   (or any scheduler you already alert from)
//   */2 * * * * cd /path/to/paas && node scripts/verify-live-facet-shell.mjs --probe || <notify>
//
// It checks BOTH hosts on purpose: the platform gateway proxies /api/packs onto
// facet, so an outage shows up on platform.finddatatech.cloud too — and that is
// the URL a user of 壹座 actually hits.
if (process.argv.includes("--probe")) {
  const targets = [
    { name: "facet shell", url: `${FACET}/` , expect: 200 },
    { name: "facet market", url: `${FACET}/api/packs`, expect: 200 },
    { name: "platform market (proxied)", url: "https://platform.finddatatech.cloud/api/packs", expect: 200 },
  ];
  let bad = 0;
  for (const t of targets) {
    const started = Date.now();
    let code = 0;
    try {
      const res = await fetch(t.url, { redirect: "manual", signal: AbortSignal.timeout(8000) });
      code = res.status;
    } catch {
      code = 0; // 0 = connection refused / DNS / timeout
    }
    const healthy = code === t.expect;
    if (!healthy) bad += 1;
    console.log(`${healthy ? "OK" : "FAIL"} ${t.name} ${code} ${Date.now() - started}ms ${t.url}`);
  }
  process.exit(bad === 0 ? 0 : 1);
}

let failures = 0;
const ok = (label, cond, detail = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
  if (!cond) failures += 1;
};

const CARD = '[data-testid^="pack-card-"]';
const VIEWS = [
  { hash: "", h1: "千人千面 —— 智能体素材广场", title: "介绍 · 谦面 Facet" },
  { hash: "packs", h1: "智能体市场", title: "智能体市场 · 谦面 Facet" },
  { hash: "mcp", h1: "MCP 与技能", title: "MCP 与技能 · 谦面 Facet" },
  { hash: "docs", h1: "使用指南", title: "使用指南 · 谦面 Facet" },
];

const browser = await chromium.launch();
const page = await (await browser.newContext({ locale: "zh-CN", viewport: { width: 1280, height: 900 } })).newPage();
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 140)));

try {
  // ── Public faces: one h1, per-view title, no horizontal scroll ──────────────
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    for (const v of VIEWS) {
      await page.goto(`${FACET}/#/${v.hash}`, { waitUntil: "networkidle" });
      await page.waitForTimeout(500);
      const seen = await page.evaluate(() => ({
        h1: document.querySelector("h1")?.textContent?.trim() ?? null,
        title: document.title,
        overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      }));
      ok(`${width}px #/${v.hash || "(intro)"} 标题与视图一致`, seen.h1 === v.h1 && seen.title === v.title, JSON.stringify(seen));
      ok(`${width}px #/${v.hash || "(intro)"} 无横向滚动`, seen.overflow <= 1, `overflow=${seen.overflow}`);
    }
  }

  // ── Machine surface must stay absent on the facet host ─────────────────────
  for (const p of ["llms.txt", "llms-full.txt", "catalog.json"]) {
    const code = await page.evaluate(async (u) => (await fetch(`/${u}`)).status, p);
    ok(`机器面 /${p} 应 404`, code === 404, `HTTP ${code}`);
  }

  // ── Market: search is a server query (Enter / button), not a live filter ───
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${FACET}/#/packs`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1500);
  const all = await page.locator(CARD).count();
  ok("市场渲染卡片", all > 5, `n=${all}`);
  ok("卡片在共享容器内", await page.locator(`[data-testid="facet-container"] ${CARD}`).first().isVisible());
  // The typed value alone must NOT filter — with a server-side query that is
  // the contract, and asserting it here stops a future "instant filter" change
  // from silently making the search button lie.
  const keyword = (await page.locator(CARD).first().innerText()).split("\n")[0].trim().slice(0, 3);
  const search = page.getByTestId("pack-search-input");
  await search.fill(keyword);
  await page.waitForTimeout(900);
  ok("只输入不回车不过滤（服务端查询契约）", (await page.locator(CARD).count()) === all, keyword);
  await search.press("Enter");
  await page.waitForTimeout(1800);
  const hit = await page.locator(CARD).count();
  await search.fill("zzz-no-such-pack-zzz");
  await search.press("Enter");
  await page.waitForTimeout(1800);
  const none = await page.locator(CARD).count();
  ok(`回车后按「${keyword}」收敛`, hit > 0 && hit <= all, `${all}→${hit}`);
  ok("无匹配归零（非空转对照）", none === 0 && hit > 0, `${hit}→${none}`);
  await search.fill("");
  await search.press("Enter");
  await page.waitForTimeout(1800);
  ok("清空后回到全量", (await page.locator(CARD).count()) >= all);

  // ── Pack detail dialog: opens, carries the always-visible action bar ───────
  await page.locator(CARD).first().locator('[role="button"]').first().click();
  await page.waitForTimeout(1600);
  const dialog = page.getByTestId("pack-detail");
  const dialogOpen = await dialog.isVisible();
  ok("详情弹窗打开", dialogOpen);
  if (dialogOpen) {
    ok("详情带常驻操作条", await page.getByTestId("pack-action-bar").isVisible());
    ok("详情标题非空", ((await dialog.locator("h1,h2,h3").first().innerText()) || "").trim().length > 0);
    await page.keyboard.press("Escape");
    await page.waitForTimeout(700);
    ok("Escape 关闭详情", !(await dialog.isVisible()));
    await page.locator(CARD).first().locator('[role="button"]').first().click();
    await page.waitForTimeout(1400);
    await page.getByTestId("pack-detail-close").click();
    await page.waitForTimeout(700);
    ok("关闭按钮能关", !(await dialog.isVisible()));
  }

  // ── Docs: TOC jumps, search filters this page's own copy, install tabs ────
  await page.goto(`${FACET}/#/docs`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1200);
  const navs = page.locator('[data-testid^="docs-nav-"]');
  ok("文档目录有条目", (await navs.count()) >= 4, `条目=${await navs.count()}`);
  const anchorId = await navs.nth(1).getAttribute("data-testid");
  await navs.nth(1).click();
  await page.waitForTimeout(1200);
  const anchorTop = await page.evaluate((id) => {
    const el = document.querySelector(`[data-testid="${id}"]`);
    return el ? Math.round(el.getBoundingClientRect().top) : null;
  }, anchorId);
  ok("点目录把该节带进视口", anchorTop !== null && anchorTop < 400, `${anchorId} top=${anchorTop}`);
  const docSearch = page.getByTestId("docs-search");
  await docSearch.fill("安装");
  await page.waitForTimeout(700);
  ok("文档搜索有结果", (await page.locator('[data-testid="docs-search-results"] *').count()) > 0);
  await docSearch.fill("zzqqxx");
  await page.waitForTimeout(700);
  ok("文档搜索无结果给空态", await page.getByTestId("docs-search-empty").isVisible());
  await docSearch.fill("");
  const tabs = page.locator('[data-testid^="docs-install-tab-"]');
  ok("安装方式有多标签", (await tabs.count()) >= 2, `标签=${await tabs.count()}`);
  await tabs.nth(1).click();
  await page.waitForTimeout(700);
  ok("切标签有对应面板", await page.locator('[data-testid^="docs-install-client-"],[data-testid="docs-install-yizuo"]').first().isVisible());

  if (SKIP_LOGIN) {
    console.log("\n(signed-in half skipped: --no-login)");
  } else if (!EMAIL || !PASSWORD) {
    ok("PAAS_TEST_IDENTIFIER / PAAS_TEST_PASSWORD 已配置", false, "缺凭据，无法验登录后面");
  } else {
    // ── Signed-in faces: the three views that only exist behind identity ────
    await page.goto(`${FACET}/auth/login`, { waitUntil: "domcontentloaded", timeout: 90_000 });
    const identifier = page.locator('input[name="identifier"]');
    try {
      await identifier.waitFor({ state: "visible", timeout: 12_000 });
      await identifier.fill(EMAIL);
      await identifier.press("Enter");
      const password = page.locator('input[name="password"]');
      await password.waitFor({ state: "visible", timeout: 30_000 });
      await password.fill(PASSWORD);
      await password.press("Enter");
    } catch {
      console.log("  （Logto 未要求输入：沿用既有会话）");
    }
    await page.waitForURL(/facet\.finddatatech\.cloud/, { timeout: 90_000 });
    await page.waitForTimeout(2500);
    ok("登录态可见（看用户 chip，不看 URL）", await page.getByTestId("facet-user-chip").isVisible());

    // The menu is rendered only while open, so the trigger is the chip.
    const chip = page.getByTestId("facet-user-chip");
    const menu = page.getByTestId("facet-account-menu");
    ok("未展开时菜单不存在", (await menu.count()) === 0);
    for (const width of [320, 360, 390, 414, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(`${FACET}/#/`, { waitUntil: "networkidle" });
      await page.waitForTimeout(500);
      await chip.click();
      await page.waitForTimeout(300);
      const box = await menu.evaluate((el) => {
        const r = el.getBoundingClientRect();
        const item = document.querySelector('[data-testid="facet-account-mine"]').getBoundingClientRect();
        return { left: Math.round(r.left), right: Math.round(r.right), vw: document.documentElement.clientWidth, itemLeft: Math.round(item.left) };
      });
      // The panel's own box, not the document: `right-0` + `w-56` put its left
      // edge at −17px at 390px with scrollWidth still 0.
      ok(`${width}px 账号菜单在视口内且首字不被切`, box.left >= -1 && box.right <= box.vw + 1 && box.itemLeft >= 0, JSON.stringify(box));
      await page.keyboard.press("Escape");
    }

    await chip.click();
    await page.waitForTimeout(300);
    const itemIds = await page.locator('[data-testid^="facet-account-"]').evaluateAll((els) => els.map((e) => e.dataset.testid));
    ok("菜单含 我的发布 / 内容运营 / 退出", ["facet-account-mine", "facet-account-curate", "facet-account-logout"].every((k) => itemIds.includes(k)), itemIds.join(","));
    await page.getByTestId("facet-account-mine").click();
    await page.waitForTimeout(1200);
    ok("点菜单进我的发布且 hash 跟上", page.url().includes("#/mine") && (await page.getByTestId("facet-mine-view").isVisible()));
    const mineH1 = (await page.locator("h1").first().textContent())?.trim();
    ok("我的发布 h1", mineH1 === "我的发布", JSON.stringify(mineH1));
    // 100 cards in 50 rows is the two-column tiling this change introduced.
    const tiling = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('[data-testid^="facet-mine-row-"]')];
      const tops = new Set(rows.map((r) => Math.round(r.getBoundingClientRect().y / 8) * 8));
      return { rows: rows.length, distinctTops: tops.size };
    });
    ok("我的发布铺成多列（行数 < 卡数）", tiling.rows === 0 || tiling.distinctTops < tiling.rows, JSON.stringify(tiling));

    for (const [hash, testid, label] of [
      ["curate", "facet-curate-view", "内容运营"],
      ["studio", "facet-studio-face", "创作台"],
    ]) {
      await page.goto(`${FACET}/#/${hash}`, { waitUntil: "networkidle" });
      await page.waitForTimeout(1400);
      ok(`#/${hash} 进${label}`, await page.getByTestId(testid).isVisible());
    }
    await page.setViewportSize({ width: 390, height: 844 });
    for (const hash of ["mine", "curate", "studio"]) {
      await page.goto(`${FACET}/#/${hash}`, { waitUntil: "networkidle" });
      await page.waitForTimeout(900);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      ok(`390px #/${hash} 无横向滚动`, overflow <= 1, `overflow=${overflow}`);
    }
  }

  // ── Anonymous deep links: falling back to the landing page is the contract ──
  const anon = await (await browser.newContext({ locale: "zh-CN", viewport: { width: 1280, height: 900 } })).newPage();
  for (const hash of ["mine", "curate", "studio"]) {
    await anon.goto(`${FACET}/#/${hash}`, { waitUntil: "networkidle" });
    await anon.waitForTimeout(600);
    const state = await anon.evaluate(() => ({ h1: document.querySelector("h1")?.textContent?.trim() ?? null, hash: location.hash }));
    // The hash must survive: after sign-in the same link lands on the gated view.
    ok(`匿名 #/${hash} 落介绍页且 hash 不丢`, state.h1 === "千人千面 —— 智能体素材广场" && state.hash === `#/${hash}`, JSON.stringify(state));
  }
  await anon.context().close();

  ok("无未捕获页面错误", pageErrors.length === 0, pageErrors.join(" | "));
} finally {
  await browser.close();
}

console.log(failures === 0 ? "\nALL PASS" : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
