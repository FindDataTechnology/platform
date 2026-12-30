// 线上 FACET 发版前 / 发版后的同一把尺：线上到底在服务哪一版、访客能不能看到
// 「整套解释」（能力导览 → 能力目录 → 能力解释页 → 领域 → 能力建设看板）。
//
// 背景（2026-12-31 用户线上实测）：线上 facet.finddatatech.cloud 长期停在旧构建，
// 访客只看到「对话 / 介绍」两个入口，看不到能力解释页、也看不到能力导览；发版前
// 没人拿这把尺量过，所以这类「线上和本地不是同一套东西」的问题只能靠人撞见。
//
// 用法：
//   node scripts/check-prod-facet-surface.mjs              # 量线上（默认 facet.finddatatech.cloud）
//   FACET_BASE=http://127.0.0.1:3223 node scripts/check-prod-facet-surface.mjs   # 量本地
// 退出码：0 全过；1 有不过（打印每一条 PASS/FAIL）。只读，不写任何东西。
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const BASE = (process.env.FACET_BASE || "https://facet.finddatatech.cloud").replace(/\/$/, "");
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const results = [];
const check = (ok, name, detail = "") => {
  results.push({ ok, name, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
};

const bundleOf = (html) => (html.match(/assets\/index-[A-Za-z0-9_-]+\.js/) ?? [""])[0];

// 1) 线上入口脚本 vs 本地当前构建：不是同一个 bundle 就说明线上不是这一版。
let localBundle = "";
try {
  localBundle = bundleOf(readFileSync(path.join(repoRoot, "facet/web/dist/index.html"), "utf8"));
} catch {
  /* 没构建过本地 dist：只量线上，不比较 */
}
let prodBundle = "";
try {
  const html = await (await fetch(`${BASE}/`, { redirect: "follow" })).text();
  prodBundle = bundleOf(html);
} catch (err) {
  check(false, "线上入口可访问", String(err));
}
if (prodBundle) {
  check(true, "线上入口可访问", `${BASE} → ${prodBundle}`);
  if (localBundle) {
    check(prodBundle === localBundle, "线上 bundle = 本地当前构建", `prod ${prodBundle} / local ${localBundle}`);
  }
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "zh-CN" });
context.addInitScript(() => localStorage.setItem("platform.locale", "zh-CN"));
// 统一按「匿名访客」量：本地开发机 whoami 会返回 owner@local（没有登录服务），
// 不拦掉就看的是登录后的 #/home 而不是访客首屏。
await context.route("**/api/whoami", (r) =>
  r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ loginEnabled: true }) }),
);
const page = await context.newPage();
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e)));
const text = async (sel) => ((await page.locator(sel).first().textContent()) ?? "").replace(/\s+/g, " ").trim();

try {
  // 2) 新壳：匿名主行必须有能力入口（旧壳只有 对话/介绍）。
  await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3500);
  check((await page.getByTestId("facet-nav-abilities").count()) > 0, "主行有「能力」入口（新 IA 壳）");
  check(
    (await page.getByTestId("facet-nav-catalog").count()) + (await page.getByTestId("facet-nav-packs").count()) > 0,
    "主行有「资源」入口（功能集/领域/目录）",
  );

  // 3) 匿名首屏的「能力导览」：三层 + 三条示例能力，可点进解释页。
  const guide = await page.getByTestId("entry-ability-guide").count();
  check(guide === 1, "入口页有能力导览区块（entry-ability-guide）");
  if (guide === 1) {
    for (const key of ["domains", "abilities", "forms"]) {
      check((await page.getByTestId(`entry-ability-guide-layer-${key}`).count()) === 1, `导览三层有 ${key}`);
    }
    const layerText = await text('[data-testid="entry-ability-guide-layer-abilities"]');
    check(/\d/.test(layerText), "导览报出能力数量（真实读数）", layerText.slice(0, 60));
    const ex = page.locator('[data-testid="entry-ability-guide-example"]');
    const exCount = await ex.count();
    check(exCount >= 1, "导览给出可点的示例能力", `${exCount} 条`);
    if (exCount > 0) {
      const href = await ex.first().getAttribute("href");
      check(typeof href === "string" && href.includes("/abilities/"), "示例能力指向解释页地址", String(href));
      await ex.first().click();
      await page.waitForSelector('[data-testid="ability-detail"]', { timeout: 15000 }).catch(() => {});
      check((await page.getByTestId("ability-detail").count()) === 1, "从导览能点进能力解释页");
      if ((await page.getByTestId("ability-detail").count()) === 1) {
        check((await text('[data-testid="ability-detail-title"]')).length > 0, "解释页有标题", await text('[data-testid="ability-detail-title"]'));
        for (const code of ["zh-CN", "en", "es", "fr", "ja"]) {
          check((await page.getByTestId(`ability-detail-locale-${code}`).count()) === 1, `解释页有五语切换 ${code}`);
        }
      }
    }
  }

  // 4) 能力目录：卡片 + 解释入口。
  await page.goto(`${BASE}/#/abilities`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="ability-catalog-item"], [data-testid="ability-catalog-empty"]', { timeout: 25000 }).catch(() => {});
  const cards = await page.locator('[data-testid="ability-catalog-item"]').count();
  check(cards > 0, "能力目录有卡片", `${cards} 张`);
  check((await page.locator('[data-testid="ability-catalog-explain"]').count()) === cards && cards > 0, "每张能力卡都有解释入口");

  // 5) 领域方案：Ability 数与能力目录同源（曾经是 0）。
  await page.goto(`${BASE}/#/domains`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="domains-summary"]', { timeout: 25000 }).catch(() => {});
  const domainSummary = (await page.getByTestId("domains-summary").count()) ? await text('[data-testid="domains-summary"]') : "";
  check(!/\b0\s*Ability\b/.test(domainSummary) && /[1-9]\d*\s*Ability/.test(domainSummary), "领域方案页报出非零 Ability 数", domainSummary.slice(0, 80));

  // 6) 能力建设看板：总账能力在前、有数。
  await page.goto(`${BASE}/#/abilities/board`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="portfolio-inventory"]', { timeout: 25000 }).catch(() => {});
  const inv = (await page.getByTestId("inventory-abilities").count()) ? await text('[data-testid="inventory-abilities"]') : "";
  check(/[1-9]\d*/.test(inv), "能力建设看板总账报出 Ability 数", inv.slice(0, 60));

  // 7) 功能集（智能体市场）：匿名可见的 pack 入口；本地无公开包时允许为空，但页面要能开。
  await page.goto(`${BASE}/#/packs`, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  const marketText = (await page.evaluate(() => document.body.innerText)).replace(/\s+/g, " ");
  check(/智能体市场|Agent market|Market/.test(marketText), "功能集市场页可打开", marketText.slice(0, 40));

  check(pageErrors.length === 0, "页面无未捕获错误", pageErrors.slice(0, 2).join(" | "));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} PASS${failed.length ? ` — ${failed.length} FAIL` : ""}`);
if (failed.length) {
  console.log("\n没过的项（说明线上还不是当前这一版，或这一版把它改坏了）：");
  for (const f of failed) console.log(`  - ${f.name}${f.detail ? ` (${f.detail})` : ""}`);
  process.exit(1);
}
