// fd-prod acceptance smoke for add-input-request-cards (task 6.2).
//
// 走与 verify-live-user-questions.mjs 同一条路子：Logto 登录 → 新会话 → 让
// agent 真的调一次 request_input → 卡片出现 → 在卡上填字段并提交 → 卡片收敛成
// 只读摘要 → 回合结束。它验的是「这张卡在真实部署里跑得通」，不是模拟。
//
// 与问询卡冒烟的关键差别：这条链路**不经过 dsh 的 userQuestions seam**——它只
// 依赖 MCP 工具 + 平台侧挂起。所以同一脚本对 dsh 与被配置过的 ACP 部署都成立；
// ACP 侧需要部署环境给 INPUT_REQUEST_MCP_URL / INPUT_REQUEST_MCP_TOKEN /
// INPUT_REQUEST_OWNER_EMAIL（缺任一项该 agent 不挂这个工具，脚本会明确报
// 「工具面里没有 request_input」而不是超时）。
//
//   PLATFORM_URL=https://platform.finddatatech.cloud node scripts/verify-live-input-request.mjs
import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLATFORM = process.env.PLATFORM_URL || "https://platform.finddatatech.cloud";

function dotenv(key) {
  const m = readFileSync(path.join(ROOT, ".env"), "utf8").match(new RegExp(`^${key}=(.*)$`, "m"));
  return m ? m[1].trim() : null;
}

const EMAIL = dotenv("PAAS_TEST_IDENTIFIER");
const PASSWORD = dotenv("PAAS_TEST_PASSWORD");
if (!EMAIL || !PASSWORD) throw new Error("PAAS_TEST_IDENTIFIER / PAAS_TEST_PASSWORD not set in .env");

const ANSWER = `冒烟-${Date.now()}`;

// 登录页在 2026-11 的 IA 改版后是「营销页 + SSO 入口」，不再是直接表单：
// 先点 [data-testid="sso-login"]，Logto 的标识符表单才出现。两步式登录（标识符
// 提交后密码字段才渲染）保持原样；提交优先用 Enter，不依赖按钮文案（五语言下
// 文案会变，testid/name 不会）。
async function fillLogtoForm(page, timeoutMs = 60_000) {
  // SPA 落定再判断：domcontentloaded 时 React 还没画出 SSO 入口，直接 count()
  // 会得到 0（2026-11-11 实测：脚本因此干等 identifier 到超时）。这里等
  // 「SSO 入口或 Logto 表单」任一出现，再决定走哪条。
  await page.waitForFunction(
    () =>
      document.querySelector('[data-testid="sso-login"]') ||
      document.querySelector('input[name="identifier"]'),
    null,
    { timeout: timeoutMs },
  );
  const sso = page.locator('[data-testid="sso-login"]');
  if ((await sso.count()) > 0) {
    await sso.first().click();
  }
  const identifier = page.locator('input[name="identifier"]');
  await identifier.waitFor({ state: "visible", timeout: timeoutMs });
  await identifier.fill(EMAIL);
  await identifier.press("Enter");
  const password = page.locator('input[name="password"]');
  await password.waitFor({ state: "visible", timeout: timeoutMs });
  await password.fill(PASSWORD);
  await password.press("Enter");
}

const browser = await chromium.launch();
const page = await browser.newPage();
try {
  await page.goto(`${PLATFORM}/login`, { waitUntil: "domcontentloaded", timeout: 90_000 });
  await fillLogtoForm(page);
  await page.waitForURL(/\/chat|\/settings/, { timeout: 60_000 });
  console.log("[smoke] logged in →", page.url());

  await page.goto(`${PLATFORM}/chat`, { waitUntil: "domcontentloaded", timeout: 90_000 });
  await page.getByTestId("composer-input").waitFor({ state: "visible", timeout: 30_000 });
  await page.getByTestId("new-session").click().catch(() => {});
  await page.waitForTimeout(2_000);

  await page.getByTestId("composer-input").fill(
    "调用 request_input 工具，用一张 form 卡问我一个问题：标题「冒烟测试」，" +
      "只有一个必填文本字段 key=nickname、label=昵称。除此之外什么都不要做。",
  );
  await page.getByTestId("composer-send").click();
  console.log("[smoke] prompt sent; waiting for the input-request card…");

  const card = page.getByTestId("input-request-card");
  try {
    await card.waitFor({ state: "visible", timeout: 90_000 });
  } catch {
    // 明确的失败口径：不是「超时」，而是工具面里根本没有这个工具（未配置 owner
    // 或该 harness 未挂 http 端点），或模型没按指令调用。
    const body = (await page.locator("body").textContent()) || "";
    if (/request_input is not configured/i.test(body)) {
      throw new Error(
        "request_input 未配置：该 agent 没有拿到 owner 身份（INPUT_REQUEST_OWNER_EMAIL 缺失）",
      );
    }
    throw new Error("卡片未出现——检查工具面是否含 request_input（MCP 序册 / ACP http 端点）");
  }
  if ((await card.getAttribute("data-state")) !== "pending") {
    throw new Error("卡片出现时不是 pending 态");
  }
  console.log("[smoke] card is pending ✓");

  // 填字段并提交。必填校验在本地先拦一次，所以先点一次空提交，确认它不会过。
  await card.locator('[data-testid="input-request-submit"]').click();
  await page.waitForTimeout(500);
  const alertText = (await card.locator('[role="alert"]').textContent().catch(() => "")) || "";
  if (!alertText) throw new Error("空提交没有被必填校验拦住");
  console.log("[smoke] empty submit blocked by validation ✓");

  await card.locator('[data-testid="input-request-input"]').first().fill(ANSWER);
  await card.locator('[data-testid="input-request-submit"]').click();
  console.log("[smoke] submitted", ANSWER);

  // 收敛：卡片变成只读摘要（data-state 不再是 pending）或被折叠卸载。
  await page.waitForFunction(
    () => {
      const el = document.querySelector('[data-testid="input-request-card"]');
      return el === null || el.getAttribute("data-state") !== "pending";
    },
    null,
    { timeout: 90_000 },
  );
  console.log("[smoke] request settled ✓");

  // 回合结束：发送键回来。
  await page.getByTestId("composer-send").waitFor({ state: "visible", timeout: 120_000 });

  // 摘要里要看得到答案（折叠的话先展开活动组）。
  await page.getByTestId("activity-group").first().click().catch(() => {});
  const summaryText = (await card.textContent().catch(() => "")) || "";
  if (!summaryText.includes(ANSWER)) {
    throw new Error(`摘要里没有我填的答案：${summaryText.slice(0, 200)}`);
  }
  console.log("[smoke] summary shows the answer ✓");

  const bodyText = (await page.locator("body").textContent()) || "";
  if (/no user-questions provider/i.test(bodyText)) {
    throw new Error("出现 NO_PROVIDER —— 说明这张卡仍被当成问询 seam 在用");
  }
  console.log("[smoke] 不依赖 userQuestions seam ✓");
  console.log("[smoke] PASS — fd-prod input-request round verified end to end");
} catch (err) {
  console.error("[smoke] FAIL:", err.message);
  await page
    .screenshot({ path: path.join(ROOT, "test-results", "verify-live-input-request.png"), fullPage: true })
    .catch(() => {});
  process.exitCode = 1;
} finally {
  await browser.close();
}
