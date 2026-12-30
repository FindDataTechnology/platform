// 真浏览器验收「Ability-first + 多语言解释」这一版读面：
//   #/abilities      能力在前、实现形式折叠（默认收起、点开有内容）、有解释入口
//   #/abilities/<id> 能力解释页：做什么 / 由什么形式承载 / 界面出口 / 提供方 /
//                    五语解释切换（切语言换解释文本、有自有解释的标 ●）
//   #/abilities/board 能力资产总账能力在前（73 能力 / 211 技能 / 18 工具包），
//                    公开包口径折叠且如实报 0（有说明，不冒充「没有能力」），
//                    领域卡上能直接点到能力解释页
//
// 复跑：FACET_BASE=http://127.0.0.1:3223 node scripts/browser-check-ability-explain.mjs
// （本机没有 chromium_headless_shell，显式走本地 Chrome。）
import { chromium } from "playwright";

const BASE = process.env.FACET_BASE || "http://127.0.0.1:3223";
const SHOT_DIR = process.env.ABILITY_SHOT_DIR || "/tmp";

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  console.log(`PASS ${msg}`);
}

const browser = await chromium.launch({ channel: "chrome", headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "zh-CN" });
context.addInitScript(() => localStorage.setItem("platform.locale", "zh-CN"));
const page = await context.newPage();
const pageErrors = [];
page.on("pageerror", (error) => pageErrors.push(String(error)));
const text = async (id) => ((await page.getByTestId(id).first().textContent()) ?? "").replace(/\s+/g, " ").trim();

try {
  // ── 1) #/abilities：摘要能力在前，形式退到右侧 ─────────────────────────────
  await page.goto(`${BASE}/#/abilities`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="ability-catalog-item"]', { timeout: 30000 });

  const summaryAbilities = await text("ability-catalog-summary-abilities");
  assert(/73\s*项能力/.test(summaryAbilities), `摘要以能力打头（${summaryAbilities}）`);
  const summaryDomains = await text("ability-catalog-summary-domains");
  const summaryPacks = await text("ability-catalog-summary-packs");
  const summaryForms = await text("ability-catalog-summary-forms");
  assert(/17\s*个领域/.test(summaryDomains) && /个提供包/.test(summaryPacks), `摘要接着报领域与提供包（${summaryDomains} / ${summaryPacks}）`);
  assert(/实现形式/.test(summaryForms) && /技能/.test(summaryForms) && /工具包/.test(summaryForms), `形式句在右侧次要位（${summaryForms}）`);
  const boxOrder = await page.evaluate(() => {
    const xs = ["ability-catalog-summary-abilities", "ability-catalog-summary-domains", "ability-catalog-summary-packs", "ability-catalog-summary-forms"].map(
      (id) => document.querySelector(`[data-testid="${id}"]`)?.getBoundingClientRect().x ?? -1,
    );
    return xs;
  });
  assert(boxOrder.every((x) => x >= 0) && boxOrder[0] <= boxOrder[1] && boxOrder[1] <= boxOrder[2], `摘要视觉顺序 能力 → 领域 → 提供包（x=${boxOrder.join(",")}）`);

  const cards = await page.locator('[data-testid="ability-catalog-item"]').count();
  assert(cards === 73, `目录卡 73 张（实际 ${cards}）`);
  const explainLinks = await page.locator('[data-testid="ability-catalog-explain"]').count();
  assert(explainLinks === 73, `每张卡都有解释入口（${explainLinks}）`);

  // ── 2) 卡片形式默认折叠，点开有内容 ───────────────────────────────────────
  const firstCard = page.locator('[data-testid="ability-catalog-item"]').first();
  const firstCardText = ((await firstCard.textContent()) ?? "").replace(/\s+/g, " ");
  const details = firstCard.locator('[data-testid="ability-card-forms"]').first();
  assert((await details.count()) === 1, "首卡有「实现形式」折叠块");
  assert((await details.evaluate((el) => el.open)) === false, "实现形式默认收起");
  const formsSummary = ((await details.locator("summary").textContent()) ?? "").replace(/\s+/g, " ").trim();
  assert(/实现形式/.test(formsSummary) && /×\d/.test(formsSummary), `折叠行只报形式与条数（${formsSummary.slice(0, 60)}）`);
  await details.locator("summary").click();
  assert((await details.evaluate((el) => el.open)) === true, "点开后展开");
  const openedChips = await details.locator('[data-testid^="ability-card-forms-"]').count();
  assert(openedChips >= 1, `展开后能看到分组（${openedChips} 组）`);
  await details.locator("summary").click();
  assert((await details.evaluate((el) => el.open)) === false, "再点收起");

  await page.screenshot({ path: `${SHOT_DIR}/ab-abilities-zh.png`, fullPage: false });

  // ── 3) 解释入口 → 能力详情页 ──────────────────────────────────────────────
  const explainHref = await firstCard.locator('[data-testid="ability-catalog-explain"]').getAttribute("href");
  assert(typeof explainHref === "string" && explainHref.startsWith("#/abilities/"), `解释链接指向 #/abilities/<id>（${explainHref}）`);
  const abilityId = decodeURIComponent(explainHref.slice("#/abilities/".length));
  await firstCard.locator('[data-testid="ability-catalog-explain"]').click();
  await page.waitForSelector('[data-testid="ability-detail"]', { timeout: 15000 });
  assert((await page.evaluate(() => window.location.hash)) === `#/abilities/${encodeURIComponent(abilityId)}`, `落到详情路由 #/abilities/${abilityId}`);

  const detailTitle = await text("ability-detail-title");
  assert(detailTitle.length > 0 && firstCardText.includes(detailTitle), `详情页标题来自卡片（${detailTitle}）`);
  for (const section of ["ability-detail-what", "ability-detail-forms", "ability-detail-interface", "ability-detail-provider", "ability-detail-locales", "ability-detail-siblings"]) {
    assert((await page.getByTestId(section).count()) === 1, `详情页有 ${section} 区块`);
  }
  const what = await text("ability-detail-what");
  assert(what.replace("它做什么", "").trim().length > 10, `「它做什么」有正文（${what.slice(0, 50)}…）`);
  const forms = await text("ability-detail-forms");
  assert(/实现形式|由什么形式承载/.test(forms), `「由什么形式承载」有说明（${forms.slice(0, 40)}…）`);

  // 五语语言 chips：数量、自有解释标记、覆盖度
  for (const code of ["zh-CN", "en", "es", "fr", "ja"]) {
    assert((await page.getByTestId(`ability-detail-locale-${code}`).count()) === 1, `语言切换有 ${code}`);
  }
  const coverage = await text("ability-detail-locale-coverage");
  assert(/5\s*\/\s*5/.test(coverage.replace(/\s+/g, " ")) || /\d\s*\/\s*\d/.test(coverage), `覆盖度文案有数字（${coverage}）`);
  const ownZh = (await page.getByTestId("ability-detail-locale-zh-CN").textContent()) ?? "";
  assert(ownZh.includes("●"), `zh-CN 标为有自有解释（${ownZh}）`);

  const previewZh = await text("ability-detail-locale-preview");
  await page.screenshot({ path: `${SHOT_DIR}/ab-detail-zh.png`, fullPage: true });

  // 切到英文：预览文本必须换成英文，且不能再是中文那一版
  await page.getByTestId("ability-detail-locale-en").click();
  await page.waitForTimeout(150);
  const previewEn = await text("ability-detail-locale-preview");
  assert(previewEn !== previewZh, "切到 English 后解释文本变了");
  const cjk = (s) => (s.match(/[\u4e00-\u9fff]/g) ?? []).length;
  assert(cjk(previewEn.toLowerCase()) < cjk(previewZh) && /[A-Za-z]{4,}/.test(previewEn), `English 预览不是中文原文（${previewEn.slice(0, 60)}…）`);
  await page.screenshot({ path: `${SHOT_DIR}/ab-detail-en.png`, fullPage: true });

  // 切到 es / ja 也各自有文本差异（不做语言质量断言，只证明是独立解释而非同一串）
  const seen = new Set([previewZh, previewEn]);
  for (const code of ["es", "fr", "ja"]) {
    await page.getByTestId(`ability-detail-locale-${code}`).click();
    await page.waitForTimeout(100);
    const t = await text("ability-detail-locale-preview");
    assert(t.length > 0 && !seen.has(t), `${code} 预览是独立文本（${t.slice(0, 36)}…）`);
    seen.add(t);
  }

  // 不存在的 id：诚实给「目录里没有这项能力」+ 返回入口，不空白
  await page.goto(`${BASE}/#/abilities/__not_a_real_ability__`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="ability-detail-missing"]', { timeout: 15000 });
  assert(/没有这项能力/.test(await text("ability-detail-missing")), "未知 id 给缺失态");
  await page.getByTestId("ability-detail-missing").locator("a").click();
  await page.waitForSelector('[data-testid="ability-catalog-item"]', { timeout: 15000 });
  assert((await page.evaluate(() => window.location.hash)) === "#/abilities", "缺失态的返回链接回到 #/abilities");

  // ── 4) #/abilities/board：总账能力在前，公开包口径折叠并如实报零 ────────────
  await page.goto(`${BASE}/#/abilities/board`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="portfolio-inventory"]', { timeout: 30000 });
  const invAbilities = await text("inventory-abilities");
  assert(/73/.test(invAbilities) && /绑定\s*73/.test(invAbilities), `总账第一格是 Ability 73 且已绑定（${invAbilities}）`);
  const invSkills = await text("inventory-skills");
  const invToolkits = await text("inventory-toolkits");
  assert(/211/.test(invSkills) && /目录声明/.test(invSkills), `总账按目录口径报技能 211（${invSkills.slice(0, 50)}）`);
  assert(/18/.test(invToolkits) && /目录声明/.test(invToolkits), `总账按目录口径报工具包 18（${invToolkits.slice(0, 50)}）`);
  const invInterface = await text("inventory-interface");
  assert(/23/.test(invInterface), `总账报声明界面出口的 Ability 23 项（${invInterface.slice(0, 50)}）`);

  const publicScope = page.getByTestId("inventory-public-scope");
  assert((await publicScope.count()) === 1, "公开包口径收在独立折叠块");
  assert((await publicScope.evaluate((el) => el.open)) === false, "公开包口径默认收起");
  const publicSummary = await text("inventory-public-scope-summary");
  assert(/scope=public_published_packs/.test(publicSummary) && /公开包\s*0\s*个/.test(publicSummary), `折叠行如实写 scope 与 0 个公开包（${publicSummary}）`);
  await publicScope.locator("summary").click();
  const zeroNote = await text("inventory-public-zero-explainer");
  assert(/不是「没有能力」/.test(zeroNote) && /73/.test(zeroNote) && /211/.test(zeroNote), `零值有说明并指回目录口径（${zeroNote.slice(0, 70)}…）`);
  const pubPacks = await text("inventory-public-packs");
  assert(/^公开 Packs（唯一）\s*0/.test(pubPacks), `公开包数照实报 0（${pubPacks.slice(0, 30)}）`);

  // 领域卡上能直接点到能力解释页（能力是看板的主语）
  const abilityChips = page.locator('[data-testid^="portfolio-abilities-"] a');
  const chipCount = await abilityChips.count();
  assert(chipCount > 0, `领域卡上直接列出能力名（${chipCount} 个入口）`);
  const chipHref = await abilityChips.first().getAttribute("href");
  assert(typeof chipHref === "string" && chipHref.startsWith("#/abilities/"), `领域卡能力名点进解释页（${chipHref}）`);
  await page.screenshot({ path: `${SHOT_DIR}/ab-board-zh.png`, fullPage: false });

  // ── 5) 领域方案页：#/domains/<id> 的能力条同样「形式折叠 + 解释入口」 ────────
  const domainCard = page.locator('[data-testid^="portfolio-abilities-"]').first();
  const domainId = ((await domainCard.getAttribute("data-testid")) ?? "").replace("portfolio-abilities-", "");
  const chipHrefInBoard = await domainCard.locator("a").first().getAttribute("href");
  await page.goto(`${BASE}/#/domains/${encodeURIComponent(domainId)}`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="domain-abilities"]', { timeout: 20000 });
  const domainForms = page.locator('[data-testid="domain-abilities"] [data-testid="domain-ability-forms"]').first();
  assert((await domainForms.count()) === 1, `领域页能力条有实现形式折叠（${domainId}）`);
  assert((await domainForms.evaluate((el) => el.open)) === false, "领域页实现形式默认收起");
  const domainFormsSummary = ((await domainForms.locator("summary").textContent()) ?? "").replace(/\s+/g, " ");
  assert(/实现形式/.test(domainFormsSummary) && /×\d/.test(domainFormsSummary), `领域页折叠行只报形式与条数（${domainFormsSummary.slice(0, 50)}）`);
  const domainExplain = page.locator('[data-testid="domain-abilities"] [data-testid="domain-ability-explain"]').first();
  assert(typeof chipHrefInBoard === "string" && (await domainExplain.getAttribute("href")) === chipHrefInBoard, `领域页解释链接与看板指向同一能力（${chipHrefInBoard}）`);
  await domainExplain.click();
  await page.waitForSelector('[data-testid="ability-detail"]', { timeout: 15000 });
  assert((await text("ability-detail-title")).length > 0, "从领域页点进能力解释页");
  await page.screenshot({ path: `${SHOT_DIR}/ab-domain-zh.png`, fullPage: false });

  assert(pageErrors.length === 0, `页面无未捕获错误（${pageErrors.slice(0, 2).join(" | ")}）`);
  console.log("\nALL PASS — ability explain surface ok");
} finally {
  await browser.close();
}
