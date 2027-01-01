// 真浏览器验收「一份能力，双面呈现」：manifest 单源 → 人类视图 / 建设视角双投影。
// 覆盖：能力目录人类视角（45 张卡、搜索、领域筛选、视角切换）、chat 交互预览、
// meeting 录音→纪要→确认发送预览、建设看板视角标注、generic 投影（含自动生成中文案）、
// 移动端无横向溢出、英文展示文案。
//
// 复跑：FACET_BASE=http://127.0.0.1:3223 node scripts/browser-check-ability-dual-view.mjs
// 截图目录：ABILITY_SHOT_DIR=/tmp（默认）。
import { chromium } from "playwright";

const BASE = process.env.FACET_BASE || "http://127.0.0.1:3223";
const OUT = process.env.ABILITY_SHOT_DIR || "/tmp";
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
};

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 }, locale: "zh-CN" });
  await ctx.addInitScript(() => {
    localStorage.setItem("platform.locale", "zh-CN");
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  // ── 能力目录人类视图 ──────────────────────────────────────────────────────
  await page.goto(`${BASE}/#/abilities`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="ability-catalog-human"]', { timeout: 30000 });
  await page.waitForSelector('[data-testid="ability-catalog-item"]', { timeout: 30000 });
  const cards = await page.locator('[data-testid="ability-catalog-item"]').count();
  check("能力目录人类视图有 45 张卡", cards === 45, `${cards} 张`);
  check("能力目录默认人类视角", (await page.getByTestId("ability-view-human").getAttribute("aria-selected")) === "true");
  check("能力目录有视角切换", (await page.getByTestId("ability-view-switch").count()) === 1);
  await page.fill('[data-testid="ability-human-search"]', "会议");
  await page.waitForTimeout(300);
  const filtered = await page.locator('[data-testid="ability-catalog-item"]').count();
  check("人类视角可搜索", filtered > 0 && filtered < 45, `搜索“会议” ${filtered} 张`);
  await page.fill('[data-testid="ability-human-search"]', "");
  await page.waitForTimeout(300);

  // 领域筛选（人类视图）
  const domainSelect = page.getByTestId("ability-human-domain-filter");
  check("人类视角有领域筛选", (await domainSelect.count()) === 1);
  const domainValue = await domainSelect.locator("option").nth(1).getAttribute("value");
  if (domainValue) {
    await domainSelect.selectOption(domainValue);
    await page.waitForTimeout(250);
    const inDomain = await page.locator('[data-testid="ability-catalog-item"]').count();
    check("领域筛选缩小结果集", inDomain > 0 && inDomain < 45, `${domainValue}: ${inDomain} 张`);
    await domainSelect.selectOption("all");
    await page.waitForTimeout(250);
  }
  await page.screenshot({ path: `${OUT}/dual-abilities-human-zh.png`, fullPage: true });

  // ── 建设视角 ──────────────────────────────────────────────────────────────
  await page.getByTestId("ability-view-builder").click();
  await page.waitForSelector('[data-testid="versioned-ability-registry"]', { timeout: 10000 });
  check("建设视角有版本化注册表", (await page.getByTestId("versioned-ability-registry").count()) === 1);
  check("建设视角有旧目录筛选", (await page.getByTestId("ability-catalog-filter").count()) === 1);
  await page.screenshot({ path: `${OUT}/dual-abilities-builder-zh.png`, fullPage: true });
  await page.getByTestId("ability-view-human").click();
  await page.waitForSelector('[data-testid="ability-catalog-human"]');

  // ── chat 详情：人类标题 / 场景 / 交互预览 / 折叠技术规格 ─────────────────
  await page.goto(`${BASE}/#/abilities/chat`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="ability-human-hero"]', { timeout: 30000 });
  const tagline = await page.getByTestId("ability-human-tagline").innerText();
  check("chat 详情有一句话", tagline.includes("把每一次对话"), tagline.slice(0, 40));
  check("chat 详情有 3 个典型场景", (await page.locator('[data-testid^="ability-human-scenario-"]').count()) === 3);
  check("chat 详情有对话预览", (await page.getByTestId("ability-human-preview-chat").count()) === 1);
  check("chat 技术规格默认折叠", (await page.getByTestId("ability-detail-technical").getAttribute("open")) === null);
  await page.fill('[data-testid="ability-human-preview-chat-input"]', "帮我把这次对话整理成交接说明");
  await page.getByTestId("ability-human-preview-chat-send").click();
  await page.waitForTimeout(200);
  const threadText = await page.getByTestId("ability-human-preview-chat").innerText();
  check("chat 预览可交互输入", threadText.includes("帮我把这次对话整理成交接说明"));
  await page.screenshot({ path: `${OUT}/dual-ability-chat-zh.png`, fullPage: true });
  await page.getByTestId("ability-detail-technical-toggle").click();
  await page.waitForTimeout(250);
  const techOpen = await page.getByTestId("ability-detail-technical").getAttribute("open");
  check("技术规格可展开", techOpen !== null);
  check("展开后有 kit 交付面", (await page.getByTestId("ability-detail-kit").count()) === 1);
  await page.screenshot({ path: `${OUT}/dual-ability-chat-technical-zh.png`, fullPage: true });

  // 预览 CTA 进入真实对话
  await page.getByTestId("ability-human-preview-chat-use").click();
  await page.waitForTimeout(1200);
  check("预览 CTA 进入真实对话", page.url().includes("#/chat"), page.url().split("#")[1] || "");

  // ── meeting 详情：录音 → 转写 → 可编辑纪要 → 勾选确认 → 发送示意 ────────
  await page.goto(`${BASE}/#/abilities/meeting`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="ability-human-preview-meeting"]', { timeout: 30000 });
  check("meeting 详情有会议预览", (await page.getByTestId("ability-human-preview-meeting").count()) === 1);
  await page.getByTestId("ability-human-preview-meeting-start").click();
  await page.waitForTimeout(350);
  check("meeting 预览可开始录音", (await page.getByTestId("ability-human-preview-meeting-stop").count()) === 1);
  await page.getByTestId("ability-human-preview-meeting-stop").click();
  await page.waitForSelector('[data-testid="ability-human-preview-meeting-minutes"]', { timeout: 5000 });
  check("meeting 转写后出现可编辑纪要", (await page.getByTestId("ability-human-preview-meeting-minutes").count()) === 1);
  check("meeting 发送按钮默认禁用", await page.getByTestId("ability-human-preview-meeting-send").isDisabled());
  await page.getByTestId("ability-human-preview-meeting-confirm").check();
  await page.getByTestId("ability-human-preview-meeting-send").click();
  await page.waitForTimeout(200);
  const meetingText = await page.getByTestId("ability-human-preview-meeting").innerText();
  check("meeting 预览可确认发送", meetingText.includes("已发送（示意）"));
  await page.screenshot({ path: `${OUT}/dual-ability-meeting-zh.png`, fullPage: true });

  // ── 建设看板视角标注 ──────────────────────────────────────────────────────
  await page.goto(`${BASE}/#/abilities/board`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="portfolio-inventory"]', { timeout: 30000 });
  const boardText = await page.locator('[data-testid="ability-portfolio-board"]').innerText();
  check("建设看板标明构建者/运营视图", boardText.includes("构建者 / 运营视图"));

  // ── 普通能力（有 explain → 自动生成 presentation）通用投影 ────────────────
  await page.goto(`${BASE}/#/abilities/bench-eval-query`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="ability-human-preview"]', { timeout: 30000 });
  check(
    "普通能力（自动生成中文案）有通用人类投影",
    (await page.getByTestId("ability-human-hero").count()) === 1 && (await page.getByTestId("ability-human-scenarios").count()) === 1,
  );
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="ability-human-tagline"]')?.textContent ?? "").includes("统一读取法律、政务、数据本体三域的评测批次与通过率"),
    null,
    { timeout: 15000 },
  );
  const benchTag = await page.getByTestId("ability-human-tagline").innerText();
  check("自动生成 tagline 去掉了“需要…时”前缀", !/^需要|时。?$/.test(benchTag) && benchTag.includes("统一读取法律、政务、数据本体三域的评测批次与通过率"), benchTag.slice(0, 40));
  await page.screenshot({ path: `${OUT}/dual-ability-generic-zh.png`, fullPage: true });

  // 无 explain 的手写展示（法律领域）
  await page.goto(`${BASE}/#/abilities/legal-research`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector('[data-testid="ability-human-preview"]', { timeout: 30000 });
  await page.waitForFunction(
    () => (document.querySelector('[data-testid="ability-human-tagline"]')?.textContent ?? "").includes("并核验条文效力"),
    null,
    { timeout: 15000 },
  );
  const legalTag = await page.getByTestId("ability-human-tagline").innerText();
  check("手写展示的能力有 tagline", legalTag.includes("法律检索") || legalTag.includes("法条"), legalTag.slice(0, 40));

  check("桌面页面无未捕获错误", errors.length === 0, errors.slice(0, 2).join(" | "));
  await ctx.close();

  // ── 移动端：chat 详情与能力目录无横向溢出 ────────────────────────────────
  const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "zh-CN" });
  await mctx.addInitScript(() => {
    localStorage.setItem("platform.locale", "zh-CN");
  });
  const mp = await mctx.newPage();
  await mp.goto(`${BASE}/#/abilities/chat`, { waitUntil: "domcontentloaded" });
  await mp.waitForSelector('[data-testid="ability-human-preview-chat"]', { timeout: 30000 });
  const overflowDetail = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check("手机 chat 详情无横向溢出", overflowDetail <= 1, `${overflowDetail}px`);
  await mp.screenshot({ path: `${OUT}/dual-ability-chat-mobile-zh.png`, fullPage: true });
  await mp.goto(`${BASE}/#/abilities`, { waitUntil: "domcontentloaded" });
  await mp.waitForSelector('[data-testid="ability-catalog-human"]', { timeout: 30000 });
  await mp.waitForSelector('[data-testid="ability-catalog-item"]', { timeout: 30000 });
  const overflowList = await mp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check("手机能力目录无横向溢出", overflowList <= 1, `${overflowList}px`);
  await mctx.close();

  // ── 英文 locale：展示文案使用英文覆盖，而不是中文回退 ────────────────────
  const ectx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "en-US" });
  await ectx.addInitScript(() => {
    localStorage.setItem("platform.locale", "en-US");
  });
  const ep = await ectx.newPage();
  await ep.goto(`${BASE}/#/abilities/chat`, { waitUntil: "domcontentloaded" });
  await ep.waitForSelector('[data-testid="ability-human-hero"]', { timeout: 30000 });
  const enTag = await ep.getByTestId("ability-human-tagline").innerText();
  check("英文详情使用英文展示文案", enTag.includes("Turn every conversation"), enTag.slice(0, 50));
  await ep.goto(`${BASE}/#/abilities/bench-eval-query`, { waitUntil: "domcontentloaded" });
  await ep.waitForSelector('[data-testid="ability-human-hero"]', { timeout: 30000 });
  const enBench = await ep.getByTestId("ability-human-tagline").innerText();
  check("英文自动生成文案为英文", /[A-Za-z]{4,}/.test(enBench) && !/[\u4e00-\u9fff]/.test(enBench), enBench.slice(0, 60));
  await ectx.close();
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} PASS`);
if (failed.length) process.exit(1);
