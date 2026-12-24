// 真浏览器点通 #/rbac（tasks.md 2.1 的取证脚本，不依赖任何 mock）。
//
// 复跑：
//   node openspec/changes/agent-rbac-decision-point/notes/browser-check-rbac.mjs
// 前置：本机 facet 3155 在跑（local posture：/api/auth/me → owner@local，免登录）。
// 产出：stdout 逐条 PASS/FAIL + 截图（默认 /tmp/rbac-browser-check.png）。
// 说明：脚本自己造数据、自己撤销，结束时活策略数回到起始值。

import { chromium } from "playwright";

const BASE = process.env.FACET_BASE || "http://127.0.0.1:3155";
const SHOT = process.env.RBAC_SHOT || "/tmp/rbac-browser-check.png";
const PRINCIPAL_ID = `browser-e2e-${Date.now().toString(36)}`;

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  console.log(`PASS ${msg}`);
}

const api = async (path, init) => {
  const r = await fetch(`${BASE}${path}`, {
    headers: { "content-type": "application/json" },
    ...init,
  });
  return { status: r.status, body: await r.json().catch(() => null) };
};

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 1400 }, locale: "zh-CN" });
const consoleErrors = [];
page.on("pageerror", (e) => consoleErrors.push(String(e)));

try {
  // 1) 深链打开 #/rbac（签入态：owner@local）
  await page.goto(`${BASE}/#/rbac`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { level: 1, name: "权限与决策" }).waitFor({ timeout: 15000 });
  assert(true, "#/rbac 深链渲染「权限与决策」页");

  // 2) 导航 tab 可见
  const tab = page.locator('[data-testid="facet-tabs"] button', { hasText: "权限与决策" });
  assert(await tab.isVisible(), "顶部导航 tab「权限与决策」可见");
  assert((await tab.getAttribute("aria-current")) === "page", "当前 tab aria-current=page");

  // 3) 顶部常显默认档说明
  const headerText = await page.locator("header", { hasText: "当前默认档" }).innerText();
  assert(headerText.includes("当前默认档") && headerText.includes("放行"), "顶部常显「当前默认档：放行」");

  // 4) 表单新建一条 enforce deny 策略（owner@local 之后会撤销，不影响别人）
  await page.getByPlaceholder("email / agent id / team id").fill(PRINCIPAL_ID);
  await page.getByPlaceholder("/api/tide/*").fill("/api/mypacks");
  const selects = page.locator('label:has-text("效果 / 档位") select');
  await selects.nth(0).selectOption("deny");
  await selects.nth(1).selectOption("enforce");
  await page.getByPlaceholder("备注（给下一个人看）").fill("browser-check");
  await page.getByRole("button", { name: "保存", exact: true }).click();

  const row = page.locator("section", { hasText: "策略" }).locator("tbody tr", { hasText: `user:${PRINCIPAL_ID}` });
  await row.first().waitFor({ timeout: 10000 });
  const rowText = await row.first().innerText();
  assert(rowText.includes("/api/mypacks"), "策略表出现新行（资源 /api/mypacks）");
  assert(rowText.includes("deny") && rowText.includes("enforce"), "策略表显示 deny / enforce");
  assert(rowText.includes("browser-check"), "策略表显示备注 browser-check");

  const created = await api("/api/rbac/policies");
  const createdHit = (created.body?.policies ?? []).find(
    (p) => p.principal?.id === PRINCIPAL_ID && !p.revokedAt,
  );
  assert(Boolean(createdHit) && createdHit.mode === "enforce" && createdHit.effect === "deny",
    "后端 GET /api/rbac/policies 确认策略已落库且为 enforce deny");

  // 5) 策略表一键切档：enforce → shadow → enforce
  await row.first().getByRole("button", { name: "enforce" }).click();
  await row.first().getByRole("button", { name: "shadow" }).waitFor({ timeout: 10000 });
  assert(true, "策略表点档位按钮：enforce → shadow 生效");
  await row.first().getByRole("button", { name: "shadow" }).click();
  await row.first().getByRole("button", { name: "enforce" }).waitFor({ timeout: 10000 });
  assert(true, "策略表再点档位按钮：shadow → enforce 生效");

  // 6) 视图投影面板（3.6 可见面）：人类视图 vs Agent 视图 + MCP 工具数
  await page.getByPlaceholder("agent:legal-bot").fill("agent:browser-no-grant");
  await page.getByRole("button", { name: "看投影" }).click();
  await page.getByText("人类视图（资源与动作位全在，标 allowed）").waitFor({ timeout: 10000 });
  await page.getByText("Agent 能力视图（只有 R × A）").waitFor({ timeout: 10000 });
  const mcpText = await page.getByText(/MCP 工具数：/).innerText();
  assert(/MCP 工具数：\d+/.test(mcpText), `投影面板渲染且显示 ${mcpText.trim()}`);

  // 7) 决策记录区（按主体过滤控件在位）
  assert(await page.getByPlaceholder("按主体过滤（email / agent id）").isVisible(), "决策记录区按主体过滤输入可见");

  // 8) 撤销（软删）→ 活策略消失，勾「含已撤销」能看见历史
  await page.getByRole("button", { name: "撤销" }).first().click();
  await page
    .locator("section", { hasText: "策略" })
    .locator("tbody tr", { hasText: `${PRINCIPAL_ID}` })
    .first()
    .waitFor({ state: "detached", timeout: 10000 });
  assert(true, "点「撤销」后活策略列表不再显示该行");

  await page.getByText("含已撤销").click();
  const revokedRow = page.locator("section", { hasText: "策略" }).locator("tbody tr", { hasText: PRINCIPAL_ID }).first();
  await revokedRow.waitFor({ timeout: 10000 });
  assert((await revokedRow.getAttribute("class"))?.includes("opacity-50"), "勾「含已撤销」后可见已撤销行（软删非物理删）");

  const after = await api("/api/rbac/policies?includeRevoked=1");
  const revokedHit = (after.body?.policies ?? []).find((p) => p.principal?.id === PRINCIPAL_ID);
  assert(Boolean(revokedHit?.revokedAt), "后端确认该策略 revokedAt 已写（软删）");

  await page.screenshot({ path: SHOT, fullPage: true });
  console.log(`PASS 截图已保存 ${SHOT}`);

  assert(consoleErrors.length === 0, `页面无未捕获异常（pageerror=${consoleErrors.length}）`);
  console.log("BROWSER_CHECK_OK");
} finally {
  await browser.close();
}