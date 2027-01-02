// 真浏览器验收 FACET 交互壳的 IA（facet-ia-rework 第一版）：
// 登录落点 → 工作台首页四格规模/看板/已装功能集/样板/能力地图的真实数据 →
// 主行四门（工作台/对话/能力/方案）+ 控制台五项的分组菜单都能真点进目标页 →
// 首页看板卡片落到 #/dashboards 并由 surface 现场渲染 → 旧 hash 兼容跳转 → 未登录面不空白。
//
// 这是「外壳的骨架」契约：IA 声明在 facet/web/src/nav-model.ts，首页取数在
// home-model.ts，任何一侧改了口径都会在这里挂掉。
//
// 复跑：PORT=3223 HOST=127.0.0.1 ... node facet/index.js
//       FACET_BASE=http://127.0.0.1:3223 node scripts/browser-check-facet-ia.mjs
// 本机没有 chromium_headless_shell，所以显式走本地 Chrome（channel: "chrome"）。
import { chromium } from "playwright";

const BASE = process.env.FACET_BASE || "http://127.0.0.1:3223";
const SHOT_HOME = process.env.FACET_IA_HOME_SHOT || "/tmp/facet-home-1440.png";
const SHOT_CONSOLE = process.env.FACET_IA_CONSOLE_SHOT || "/tmp/facet-console-menu.png";
const PRIMARY_ORDER = ["工作台", "对话", "能力", "方案"];

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  console.log(`PASS ${msg}`);
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "zh-CN" });
// 本地部署的 locale 存在 localStorage，先钉成 zh-CN，断言才不随机器语言漂。
context.addInitScript(() => localStorage.setItem("platform.locale", "zh-CN"));
const page = await context.newPage();
const pageErrors = [];
page.on("pageerror", (error) => pageErrors.push(String(error)));
const hash = () => page.evaluate(() => window.location.hash);

try {
  // 1) 登录着陆：#/ 在登录态下必须被送到工作台，且不再抢回 #/。
  await page.goto(`${BASE}/#/`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="facet-home-title"]', { timeout: 20000 });
  assert((await hash()) === "#/home", `#/ 登录态落到 #/home（实际 ${await hash()}）`);

  // 2) 首页标题 + 规模四格是读面真数据（不是占位）。
  const title = (await page.getByTestId("facet-home-title").textContent() ?? "").trim();
  assert(title === "工作台", `首页 h1 = 工作台（实际 ${title}）`);
  const subtitle = (await page.getByTestId("facet-home-title").locator("xpath=following-sibling::p[1]").textContent() ?? "").trim();
  assert(/@/.test(subtitle), `副标题带账号（${subtitle.slice(0, 40)}）`);
  const stat = async (key) => (await page.getByTestId(`facet-home-stat-${key}`).textContent() ?? "").replace(/\s+/g, " ");
  const [boards, specs, abilities, domains] = await Promise.all(["boards", "specs", "abilities", "domains"].map(stat));
  for (const [key, text] of Object.entries({ boards, specs, abilities, domains })) {
    assert(/\d/.test(text), `规模「${key}」有数字（${text}）`);
  }
  assert(Number(boards.match(/\d+/)[0]) > 0 && Number(abilities.match(/\d+/)[0]) > 0, `规模：${boards} / ${specs} / ${abilities} / ${domains}`);

  // 3) 区块顺序 = 看板 → 已装功能集 → 工作台样板 → 能力地图（pack 面归到功能集，不重复铺看板）。
  const order = await page.evaluate(() =>
    [...document.querySelectorAll('[data-testid^="facet-home-"]')]
      .map((node) => node.getAttribute("data-testid"))
      .filter((id) => ["facet-home-boards", "facet-home-packs", "facet-home-specs", "facet-home-abilities"].includes(id)),
  );
  assert(
    JSON.stringify(order) === JSON.stringify(["facet-home-boards", "facet-home-packs", "facet-home-specs", "facet-home-abilities"]),
    `首页区块顺序 ${order.join(" → ")}`,
  );

  // 4) 看板区只铺平台面且封顶 9 块，同时给出「共 N 块」的出口。
  const cards = page.locator('[data-testid^="facet-home-board-"]');
  const cardCount = await cards.count();
  assert(cardCount >= 1 && cardCount <= 9, `看板卡片 ${cardCount} 块（≤9）`);
  const more = await page.getByTestId("facet-home-boards").locator("text=/共 \\d+ 块|of \\d+/").count();
  assert(more > 0, "看板区给出总块数提示");

  // 5) 主行是新的四门，且顺序固定。
  const labels = (await page.locator('[data-testid="facet-tabs"] button').allInnerTexts()).map((text) => text.trim()).filter(Boolean);
  assert(JSON.stringify(labels.slice(0, PRIMARY_ORDER.length)) === JSON.stringify(PRIMARY_ORDER), `主行 ${labels.join(" | ")}`);
  for (const id of ["home", "chat", "abilities", "packs", "console"]) {
    await page.waitForSelector(`[data-testid="facet-nav-${id}"]`, { timeout: 5000 });
  }
  assert(true, "五个入口 testid 齐（home/chat/abilities/packs/console）");

  // 6) 分组菜单真能点到目标页：能力 → 建设看板，方案 → 方案市场，控制台 → 运行观测。
  await page.getByTestId("facet-nav-abilities").click();
  await page.getByTestId("facet-nav-abilitiesBoard-menu-item").click();
  await page.waitForFunction(() => window.location.hash === "#/abilities/board", null, { timeout: 10000 });
  assert(true, "能力菜单 → #/abilities/board");

  await page.getByTestId("facet-nav-packs").click();
  await page.getByTestId("facet-nav-packs-menu-item").click();
  await page.waitForFunction(() => window.location.hash === "#/packs", null, { timeout: 10000 });
  assert(true, "方案菜单 → #/packs");

  await page.getByTestId("facet-nav-console").click();
  const consoleItems = await page.locator('[data-testid="facet-nav-console-panel"] [role="menuitem"]').count();
  assert(consoleItems === 5, `控制台菜单 ${consoleItems} 项（tide/infra/expose/rbac/comm）`);
  await page.screenshot({ path: SHOT_CONSOLE });
  await page.getByTestId("facet-nav-infra-menu-item").click();
  await page.waitForFunction(() => window.location.hash === "#/infra", null, { timeout: 10000 });
  assert(true, "控制台 → #/infra");

  // 6b) 旧入口兼容跳转：catalog → abilities，objects → packs，fleets/studio → tide。
  for (const [from, to] of [["#/catalog", "#/abilities"], ["#/objects", "#/packs"], ["#/fleets", "#/tide"], ["#/studio", "#/tide"]]) {
    await page.goto(`${BASE}/${from}`, { waitUntil: "domcontentloaded" });
    await page.waitForFunction((expected) => window.location.hash === expected, to, { timeout: 10000 });
    assert(true, `${from} → ${to}`);
  }

  // 7) 看板卡片点到 #/dashboards 后由 surface 现场渲染（不是空白页/不是 404）。
  await page.goto(`${BASE}/#/home`, { waitUntil: "domcontentloaded" });
  const firstCard = page.locator('[data-testid^="facet-home-board-"]').first();
  await firstCard.waitFor({ timeout: 20000 });
  const href = await firstCard.getAttribute("href");
  assert(Boolean(href) && href.startsWith("#/dashboards"), `看板卡片 href=${href}`);
  await firstCard.click();
  await page.waitForFunction(() => window.location.hash.startsWith("#/dashboards"), null, { timeout: 10000 });
  await page.waitForSelector('[data-fc="widget"], [data-testid="dashboard-board"]', { timeout: 20000 });
  assert(true, `看板卡片 → ${href} 现场渲染出内容`);

  // 8) 首页定版截图。
  await page.goto(`${BASE}/#/home`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="facet-home-boards"]', { timeout: 20000 });
  await page.screenshot({ path: SHOT_HOME });
  assert(true, `首页截图 ${SHOT_HOME}`);

  // 9) 干净上下文打开 #/home 不空白：匿名部署该给介绍页，本地 owner 兜底给工作台，两者都算通过。
  const fresh = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "zh-CN" });
  fresh.addInitScript(() => localStorage.setItem("platform.locale", "zh-CN"));
  const anon = await fresh.newPage();
  await anon.goto(`${BASE}/#/home`, { waitUntil: "domcontentloaded" });
  await anon.waitForSelector('[data-testid="facet-home-title"], [data-testid="entry-hero"]', { timeout: 20000 });
  const landed = (await anon.locator('[data-testid="facet-home-title"]').count()) ? "workspace" : "intro";
  assert(true, `干净上下文 #/home 有内容（落点 ${landed}）`);
  await fresh.close();

  assert(pageErrors.length === 0, `无页面异常（${pageErrors.length}）`);
} finally {
  await browser.close();
}
