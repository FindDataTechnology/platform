// 真浏览器验收 FACET 可见面 IA 重排（2027-01-02）：
//   首页能力口径 45（不是 73）→ 能力域 45 已发布 + 73 规划 → 建设看板不再 45/73 →
//   #/chat 执行设置默认折叠 → 主行四门 / 控制台六项。
// 复跑：node scripts/browser-check-facet-surface-ia.mjs（默认 3155；可 FACET_BASE=... 覆盖）
// 本机没有 chromium_headless_shell，显式走本地 Chrome（channel: "chrome"）。
import { chromium } from "playwright";

const BASE = process.env.FACET_BASE || "http://127.0.0.1:3155";
const SHOT_HOME = process.env.FACET_IA_HOME_SHOT || "/tmp/facet-surface-ia-home.png";
const SHOT_DOMAINS = process.env.FACET_IA_DOMAINS_SHOT || "/tmp/facet-surface-ia-domains.png";
const SHOT_CHAT = process.env.FACET_IA_CHAT_SHOT || "/tmp/facet-surface-ia-chat.png";
let passed = 0;

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  passed += 1;
  console.log(`PASS ${msg}`);
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "zh-CN" });
context.addInitScript(() => localStorage.setItem("platform.locale", "zh-CN"));
const page = await context.newPage();
const pageErrors = [];
page.on("pageerror", (error) => pageErrors.push(String(error)));

try {
  // 1) 首页：能力规模只认版本化注册表 45；能力地图也是已发布口径
  await page.goto(`${BASE}/#/home`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="facet-home-title"]', { timeout: 20000 });
  const statAbilities = (await page.getByTestId("facet-home-stat-abilities").innerText()).replace(/\s+/g, " ");
  assert(/\b45\b/.test(statAbilities), `首页规模能力 = 45 已发布（实际「${statAbilities}」）`);
  assert(!/\b73\b/.test(statAbilities), `首页规模能力不再显示 73（实际「${statAbilities}」）`);
  const mapText = (await page.getByTestId("facet-home-abilities").innerText()).replace(/\s+/g, " ");
  assert(mapText.includes("模型训练") || mapText.includes("model-training"), `首页能力地图展示已发布领域（${mapText.slice(0, 80)}…）`);
  assert(!mapText.includes("73"), "首页能力地图不含 73 声明计数");
  await page.screenshot({ path: SHOT_HOME });

  // 2) 能力域：17 域；45 个已发布 Ability；73 条只作为规划声明
  await page.goto(`${BASE}/#/domains`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="domains-summary"]', { timeout: 20000 });
  const domainsSummary = (await page.getByTestId("domains-summary").innerText()).replace(/\s+/g, " ");
  assert(domainsSummary.includes("17 个能力域"), `能力域摘要：17 个能力域（${domainsSummary.slice(0, 80)}…）`);
  assert(domainsSummary.includes("45 个已发布 Ability"), "能力域摘要：45 个已发布 Ability");
  assert(domainsSummary.includes("蓝图声明 73 条（规划口径，非已发布）"), "能力域摘要：73 条只作规划口径");
  const domainLink = (await page.getByTestId("domain-abilities-link").innerText()).replace(/\s+/g, " ");
  assert(domainLink.includes("查看全部 45 个"), `能力域入口指向 45 个（${domainLink}）`);
  assert((await page.getByTestId("domain-packs-link").getAttribute("href")) === "#/packs", "能力域不再指向旧 objects，改去方案市场");
  await page.screenshot({ path: SHOT_DOMAINS });

  // 3) 建设看板：已发布 Ability = 45，不再出现 45 / 73 的并列
  await page.goto(`${BASE}/#/abilities/board`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="portfolio-kpi-abilities"]', { timeout: 30000 });
  const kpi = (await page.getByTestId("portfolio-kpi-abilities").innerText()).replace(/\s+/g, " ");
  assert(/^已发布 Ability 45\b/.test(kpi), `建设看板 KPI 已发布 Ability = 45（${kpi.slice(0, 60)}…）`);
  assert(!kpi.includes("45 / 73") && !kpi.includes("/ 73"), "建设看板不再并列为 45 / 73");
  assert(kpi.includes("只作规划缺口，不计入已发布"), "建设看板把 73 条声明标为规划缺口");

  // 4) 对话：默认折叠执行设置
  await page.goto(`${BASE}/#/chat`, { waitUntil: "domcontentloaded" });
  const toggle = page.getByTestId("acp-advanced-toggle");
  await toggle.waitFor({ timeout: 30000 });
  assert((await toggle.getAttribute("aria-expanded")) === "false", "执行设置默认折叠");
  assert((await page.getByTestId("acp-harness-select").count()) === 0, "Harness 选择器默认不出现");
  assert((await page.getByTestId("acp-cwd-input").count()) === 0, "工作目录条默认不出现");
  assert((await page.getByTestId("acp-open-classic").count()) === 0, "经典 dsh 入口默认不出现");
  await toggle.click();
  await page.getByTestId("acp-harness-select").waitFor({ timeout: 5000 });
  assert((await toggle.getAttribute("aria-expanded")) === "true", "点击执行设置可展开");
  assert((await page.getByTestId("acp-cwd-input").isVisible()), "展开后工作目录条可见");
  assert((await page.getByTestId("acp-open-classic").isVisible()), "展开后经典 dsh 入口可见");
  await page.screenshot({ path: SHOT_CHAT });

  // 5) 主行四门 + 控制台六项
  await page.goto(`${BASE}/#/home`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="facet-tabs"]', { timeout: 20000 });
  const labels = (await page.locator('[data-testid="facet-tabs"] button').allInnerTexts()).map((s) => s.trim()).filter(Boolean);
  assert(JSON.stringify(labels.slice(0, 4)) === JSON.stringify(["工作台", "对话", "能力", "方案"]), `主行四门（${labels.join(" | ")}）`);
  await page.getByTestId("facet-nav-console").click();
  const consoleItems = await page.locator('[data-testid="facet-nav-console-panel"] [role="menuitem"]').allInnerTexts();
  assert(consoleItems.length === 6, `控制台菜单 6 项（${consoleItems.map((s) => s.trim()).join(" / ")}）`);

  assert(pageErrors.length === 0, `无页面异常（${pageErrors.length}）`);
  console.log(`ALL PASS (${passed} checks)`);
} finally {
  await browser.close();
}
