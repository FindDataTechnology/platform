// 真浏览器验收 #/rbac 条件策略：录入条件 JSON → 策略表显示条件 →
// 投影面板显示「条件」徽标 → MCP 工具元数据带条件 → 撤销清理。
// 复跑：FACET_BASE=http://127.0.0.1:3166 node scripts/browser-check-rbac-conditions.mjs
import { chromium } from "playwright";

const BASE = process.env.FACET_BASE || "http://127.0.0.1:3166";
const SHOT = process.env.RBAC_COND_SHOT || "/tmp/rbac-conditions-browser.png";
const PRINCIPAL_ID = `browser-cond-${Date.now().toString(36)}`;
const RESOURCE = "tool:fd-erp-ledger-mcp.post_event";
const CONDITIONS = { field: "args.amount", op: "lte", value: 1000 };

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  console.log(`PASS ${msg}`);
}

const api = async (path, init) => {
  const r = await fetch(`${BASE}${path}`, { headers: { "content-type": "application/json" }, ...init });
  return { status: r.status, body: await r.json().catch(() => null) };
};

const browser = await chromium.launch({ channel: "chrome", headless: true });
const page = await browser.newPage({ viewport: { width: 1280, height: 1600 }, locale: "zh-CN" });
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e)));

try {
  await page.goto(`${BASE}/#/rbac`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { level: 1, name: "权限与决策" }).waitFor({ timeout: 15000 });
  assert(true, "#/rbac 渲染「权限与决策」页");

  // 填条件策略：agent:<id> allow call tool:fd-erp-ledger-mcp.post_event，conditions amount<=1000
  await page.locator('label:has-text("主体类型") select').selectOption("agent");
  await page.getByPlaceholder("email / agent id / team id").fill(PRINCIPAL_ID);
  await page.getByPlaceholder("/api/tide/*").fill(RESOURCE);
  const selects = page.locator('label:has-text("效果 / 档位") select');
  await selects.nth(0).selectOption("allow");
  await selects.nth(1).selectOption("enforce");
  await page.getByRole("checkbox", { name: "call", exact: true }).check();
  await page.getByPlaceholder("备注（给下一个人看）").fill("browser-conditions-check");
  await page.getByPlaceholder("留空 = 无条件；非法条件会被服务端 400 拒收").fill(JSON.stringify(CONDITIONS));
  await page.getByRole("button", { name: "保存", exact: true }).click();

  const row = page.locator("section", { hasText: "策略" }).locator("tbody tr", { hasText: `agent:${PRINCIPAL_ID}` }).first();
  await row.waitFor({ timeout: 10000 });
  const rowText = await row.textContent();
  assert(rowText.includes(RESOURCE), "策略表出现新行（工具资源）");
  assert(rowText.includes("条件："), "策略表显示「条件：…」");
  assert(rowText.includes('"field":"args.amount"'), "策略表展示条件 JSON 内容");

  const created = await api("/api/rbac/policies");
  const hit = (created.body?.policies ?? []).find((p) => p.principal?.id === PRINCIPAL_ID && !p.revokedAt);
  assert(Boolean(hit) && hit.conditions?.field === "args.amount" && hit.conditions?.op === "lte" && hit.conditions?.value === 1000,
    "后端确认条件策略落库（args.amount lte 1000）");

  // 投影面板：agent:<id> 应显示条件工具与「· 条件」徽标
  await page.getByPlaceholder("agent:legal-bot").fill(`agent:${PRINCIPAL_ID}`);
  await page.getByRole("button", { name: "看投影" }).click();
  await page.getByText("Agent 能力视图（只有 R × A）").waitFor({ timeout: 10000 });
  const agentPanel = page.locator("div", { hasText: "Agent 能力视图（只有 R × A）" }).filter({ has: page.getByText(RESOURCE) }).last();
  await agentPanel.getByText(RESOURCE).waitFor({ timeout: 10000 });
  const condBadge = agentPanel.getByText("· 条件").first();
  await condBadge.waitFor({ timeout: 10000 });
  assert(await condBadge.isVisible(), "Agent 投影显示「· 条件」徽标");
  const badgeTitle = await condBadge.getAttribute("title");
  assert(String(badgeTitle).includes('"args.amount"'), "条件徽标 title 带条件详情");

  const mcp = await api(`/api/rbac/mcp-tools?server=erp&principal=agent:${PRINCIPAL_ID}`);
  const tool = (mcp.body?.tools ?? []).find((t) => t["x-rbac-resource"] === RESOURCE);
  assert(Boolean(tool), "MCP 工具清单投影出条件工具（调用时按参数裁决）");
  assert(tool["x-rbac-conditional"] === true, "MCP 工具带 x-rbac-conditional=true");
  assert(
    Array.isArray(tool["x-rbac-conditions"]) && tool["x-rbac-conditions"].some((c) => c.field === "args.amount" && c.op === "lte" && c.value === 1000),
    "MCP 工具带 x-rbac-conditions",
  );
  assert(String(tool.description).includes("带条件约束"), "MCP 工具描述标明「带条件约束」");

  await page.screenshot({ path: SHOT, fullPage: true });
  console.log(`PASS 截图已保存 ${SHOT}`);

  // 撤销清理
  await row.getByRole("button", { name: "撤销" }).click();
  await row.waitFor({ state: "detached", timeout: 10000 });
  assert(true, "点「撤销」后策略行消失");
  const after = await api("/api/rbac/policies?includeRevoked=1");
  const revoked = (after.body?.policies ?? []).find((p) => p.principal?.id === PRINCIPAL_ID);
  assert(Boolean(revoked?.revokedAt), "后端确认策略软撤销");

  assert(pageErrors.length === 0, `页面无未捕获异常（pageerror=${pageErrors.length}）`);
  console.log("BROWSER_CONDITIONS_OK");
} finally {
  // 兜底清理：脚本中途失败也能撤掉测试策略
  const list = await api("/api/rbac/policies");
  for (const p of list.body?.policies ?? []) {
    if (p.principal?.id === PRINCIPAL_ID && !p.revokedAt) {
      await api(`/api/rbac/policies/${p.id}`, { method: "DELETE" });
    }
  }
  await browser.close();
}