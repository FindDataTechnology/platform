// 真浏览器验收「多机开发」手机页 /mobile-work.html：
//   机器/项目渲染 → 点项目「发任务」→ 任务详情轮询到 committed 并显示模型输出。
// 复跑：FACET_BASE=http://127.0.0.1:3399 node scripts/browser-check-mobile-work.mjs
//   MOBILE_WORK_PROJECT  destination project (default: facet)
//   MOBILE_WORK_SHOT     screenshot path (default: /tmp/mobile-work-browser.png)
import { chromium } from "playwright";

const BASE = process.env.FACET_BASE || "http://127.0.0.1:3399";
const SHOT = process.env.MOBILE_WORK_SHOT || "/tmp/mobile-work-browser.png";
const PROJECT = process.env.MOBILE_WORK_PROJECT || "facet";
const TOKEN = `PAGE-${PROJECT.toUpperCase().replace(/[^A-Z0-9]/g, "")}-${Date.now().toString(36).toUpperCase()}`;

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  console.log(`PASS ${msg}`);
}

const api = async (path) => {
  const r = await fetch(`${BASE}${path}`);
  return { status: r.status, body: await r.json().catch(() => null) };
};

const browser = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
  locale: "zh-CN",
});
const page = await ctx.newPage();
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e)));

try {
  await page.goto(`${BASE}/mobile-work.html`, { waitUntil: "domcontentloaded" });
  await page.getByRole("heading", { level: 1, name: "多机开发" }).waitFor({ timeout: 15000 });
  assert(true, "页面渲染标题「多机开发」");

  // 机器区：至少两台机器卡片，含项目 pill
  await page.locator(".machine").first().waitFor({ timeout: 15000 });
  const machineCount = await page.locator(".machine").count();
  const machineText = await page.locator("#machines").innerText();
  assert(machineCount >= 2, `机器区渲染 ${machineCount} 台机器（≥2）`);
  assert(machineText.includes("win-xinru2") && machineText.includes("win-chengsi"), "机器区列出 win-xinru2 / win-chengsi");
  assert(machineText.includes("doubao-cdp") && machineText.includes("marvis-cdp"), "机器卡片显示 harness（doubao-cdp / marvis-cdp）");

  // 项目区：目标项目卡片存在，且有待发任务的「发任务」按钮
  const proj = page.locator(".project", { has: page.locator(".name", { hasText: new RegExp(`^${PROJECT}$`) }) }).first();
  await proj.waitFor({ timeout: 10000 });
  const projText = await proj.innerText();
  assert(projText.includes("win-"), `项目卡片 ${PROJECT} 显示承载机器：${projText.replace(/\s+/g, " ").slice(0, 80)}`);
  const goBtn = proj.locator("button.go");
  assert(await goBtn.isEnabled(), `项目 ${PROJECT} 的「发任务」按钮可点`);
  await page.screenshot({ path: SHOT.replace(/\.png$/, "-overview.png"), fullPage: false });

  // 发任务
  await goBtn.click();
  await page.locator("#compose.open").waitFor({ timeout: 5000 });
  const composeTitle = await page.locator("#compose-title").innerText();
  assert(composeTitle.includes(PROJECT), `派发面板标题指向项目 ${PROJECT}`);
  const prompt = `请原样回复这个令牌，只输出令牌本身：${TOKEN}`;
  await page.locator("#prompt").fill(prompt);
  await page.locator("#compose-send").click();

  // 详情面板：轮询到 committed
  await page.locator("#detail.open").waitFor({ timeout: 10000 });
  await page.locator("#detail-body .line", { hasText: prompt }).first().waitFor({ timeout: 10000 });
  await page.locator("#detail-body .state.committed").waitFor({ timeout: 240000 });
  const detailText = await page.locator("#detail-body").innerText();
  assert(detailText.includes("已完成"), "任务详情轮询到终态「已完成」");
  assert(/win-[a-z0-9]+/.test(detailText) && !detailText.includes("等待机器领取"), "终态详情显示实际执行机器（非「等待机器领取」）");
  assert(!/^null$/m.test(detailText), "详情不把空字段渲染成 null");
  const output = (await page.locator("#detail-body pre").innerText().catch(() => "")) || "";
  assert(output.includes(TOKEN), `任务详情显示模型输出（含 ${TOKEN}）`);
  assert(!(await page.locator("#detail-cancel").isVisible()), "终态任务隐藏「取消任务」按钮");
  await page.screenshot({ path: SHOT, fullPage: false });

  await page.locator("#detail-close").click();
  await page.locator("#detail").waitFor({ state: "hidden", timeout: 5000 });
  assert(true, "点「关闭」收起详情面板");

  // 关闭详情后刷新列表：最近任务里能看到刚才那单
  await page.locator(".task", { hasText: TOKEN }).first().waitFor({ timeout: 15000 });
  assert((await page.locator(".task", { hasText: TOKEN }).count()) >= 1, "最近任务列表出现刚派发的任务");

  // 后端侧复核：按令牌在列表里定位任务，再读详情确认 committed 与 output
  const list = await api(`/api/facet/mobile/work?project=${encodeURIComponent(PROJECT)}&limit=10`);
  const hit = (list.body?.tasks ?? []).find((t) => String(t.title ?? "").includes(TOKEN));
  assert(Boolean(hit), "后端任务列表含该令牌任务");
  const detail = await api(`/api/facet/mobile/work/${hit.id}`);
  assert(detail.body?.task?.state === "committed" && detail.body?.task?.project === PROJECT, `后端确认 ${hit.id} committed @ ${PROJECT}`);
  assert((detail.body?.output ?? "").includes(TOKEN), "后端 output 含同一令牌");
  assert(/^win-/.test(String(detail.body?.task?.node ?? "")), `后端 task.node 记录执行机器：${detail.body?.task?.node}`);
  const taskId = hit.id;

  assert(pageErrors.length === 0, `无页面脚本错误（pageerror=${pageErrors.length}${pageErrors.length ? ": " + pageErrors.join(" | ") : ""}）`);
  console.log(`MOBILE_WORK_BROWSER_OK token=${TOKEN} task=${taskId ?? "?"} shot=${SHOT}`);
} finally {
  await browser.close();
}