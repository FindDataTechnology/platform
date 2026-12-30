import { test, expect } from "@playwright/test";
import { gotoChat } from "./helpers.js";

// 决策卡按声明形状渲染（openspec: render-room-decisions-by-shape）。
//
// 打桩姿态与 zhiyu-room-attachment.spec.js 相同：网关在**网络层**被替身，
// 页面与卡片是真实的。被守的是渲染契约——形状由 schema 决定，不是猜的。
//
// 为什么不靠真 agent 产生决策：`approval_pending` 只能由 agent 产出，
// 没有注入入口（这是设计如此，防止任意客户端伪造审批卡）。所以这里直接把
// 三条 `kind:"event"` 行喂给消息接口，渲染层据此渲染。

const ROOM_ID = "zy_e2e_decision";

const ROOM = {
  room: {
    id: ROOM_ID, title: "决策卡房", ownerEmail: "owner@x", status: "active",
    replyCap: null, dailyBudgetTurns: null, billingMode: "billed",
    lastActivityAt: Date.now(), createdAt: Date.now(),
  },
  members: [{ id: "mem_owner", kind: "user", ref: "owner@x", display: "owner@x", presence: "active", state: "active", onBehalfOf: null }],
  myMemberId: "mem_owner",
};

/** 三条决策行：approve / choice / text。 */
function decisionRows() {
  return [
    {
      seq: 1, kind: "event", senderMemberId: null, fromAgent: false, visibility: "shared",
      content: "APPROVE：是否接受这份报价？", provenance: null, createdAt: Date.now(),
      meta: { event: "approval_pending", memberId: "seat1", display: "测试席", interruptId: "i-approve", reason: "是否接受这份报价？", decision: { schema: { kind: "approve", approve: ["批准", "拒绝"] } } },
    },
    {
      seq: 2, kind: "event", senderMemberId: null, fromAgent: false, visibility: "shared",
      content: "CHOICE：选哪个方案？", meta: {
        event: "approval_pending", memberId: "seat1", display: "测试席", interruptId: "i-choice", reason: "选哪个方案？",
        decision: { schema: { kind: "choice", options: ["方案A", "方案B", "方案C"], multiple: false, min: 1, max: 1 } },
      }, provenance: null, createdAt: Date.now(),
    },
    {
      seq: 3, kind: "event", senderMemberId: null, fromAgent: false, visibility: "shared",
      content: "TEXT：请说明理由", meta: {
        event: "approval_pending", memberId: "seat1", display: "测试席", interruptId: "i-text", reason: "请说明理由",
        decision: { schema: { kind: "text", minLength: 2, maxLength: 10 } },
      }, provenance: null, createdAt: Date.now(),
    },
  ];
}

async function mountRoom(page, { rows = decisionRows(), answerDelay = 0 } = {}) {
  await page.route(`**/api/zhiyu/rooms/${ROOM_ID}`, (r) => r.fulfill({ json: ROOM }));
  await page.route(`**/api/zhiyu/rooms/${ROOM_ID}/messages**`, (r) => r.fulfill({ json: { messages: rows } }));
  await page.route(`**/api/zhiyu/rooms/${ROOM_ID}/attachments/status`, (r) =>
    r.fulfill({ json: { enabled: true, voice: false, limits: { file: 1, audio: 1, roomBytes: 1, roomBytesUsed: 0 } } }));
  await page.route(`**/api/zhiyu/rooms/${ROOM_ID}/events**`, (route) =>
    route.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: "retry: 1000\n\n" }));
  await page.route(`**/api/zhiyu/rooms/${ROOM_ID}/decisions/**`, async (route) => {
    if (answerDelay) await new Promise((r) => setTimeout(r, answerDelay));
    await route.fulfill({ json: { ok: true, text: "" } });
  });

  await gotoChat(page);
  await page.goto(`/zhiyu/${ROOM_ID}`);
  await expect(page.getByTestId("zhiyu-room")).toBeVisible({ timeout: 15_000 });
}

// 防覆盖闸（2026-12-01）：并行会话曾基于旧版改同一文件，把 DecisionCard 接线整段回退，
// 导致"后端支持三形状、前端仍硬编码两按钮"且无人察觉。这条断言只看**页面是否真的
// 按形状渲染**——一旦被覆盖成旧的 zy-approval-{seq}，它先红。
test("页面必须按形状渲染决策卡（防接线被静默回退）", async ({ page }) => {
  await mountRoom(page);
  // 旧实现只有 zy-approval-{seq}；新实现必须有 zy-decision-{seq} 与形状专属控件。
  await expect(page.getByTestId("zy-decision-1")).toBeVisible();
  await expect(page.getByTestId("zy-choice-submit-2")).toBeVisible();
  await expect(page.getByTestId("zy-text-3")).toBeVisible();
  await expect(page.getByTestId("zy-approval-1")).toHaveCount(0);
});

test("approve 形状：只给声明的两个标签，点一个就提交", async ({ page }) => {
  const posted = [];
  await mountRoom(page);
  page.on("request", (r) => {
    if (r.url().includes("/decisions/")) posted.push(r.postDataJSON());
  });

  await expect(page.getByTestId("zy-approve-1")).toHaveText("批准");
  await expect(page.getByTestId("zy-reject-1")).toHaveText("拒绝");

  await page.getByTestId("zy-approve-1").click();
  await expect.poll(() => posted.length).toBeGreaterThan(0);
  expect(posted[0]).toEqual({ answer: "批准" });
});

test("choice 形状：只列声明选项，未选时不能提交", async ({ page }) => {
  await mountRoom(page);
  await expect(page.getByTestId("zy-choice-2-方案A")).toBeVisible();
  await expect(page.getByTestId("zy-choice-2-方案B")).toBeVisible();
  await expect(page.getByTestId("zy-choice-2-方案C")).toBeVisible();
  // 不存在的选项不渲染
  await expect(page.getByTestId("zy-choice-2-方案D")).toHaveCount(0);
  // 未选时提交禁用
  await expect(page.getByTestId("zy-choice-submit-2")).toBeDisabled();

  await page.getByTestId("zy-choice-2-方案B").click();
  await expect(page.getByTestId("zy-choice-submit-2")).toBeEnabled();
});

test("choice 提交带的是所选值（不是布尔）", async ({ page }) => {
  const posted = [];
  await mountRoom(page);
  page.on("request", (r) => {
    if (r.url().includes("/decisions/")) posted.push(r.postDataJSON());
  });
  await page.getByTestId("zy-choice-2-方案B").click();
  await page.getByTestId("zy-choice-submit-2").click();
  await expect.poll(() => posted.length).toBeGreaterThan(0);
  expect(posted[0]).toEqual({ answer: { kind: "choice", values: ["方案B"] } });
});

test("text 形状：有计数与长度约束", async ({ page }) => {
  await mountRoom(page);
  const box = page.getByTestId("zy-text-3");
  await expect(box).toBeVisible();
  // 太短不能提交（minLength 2）
  await expect(page.getByTestId("zy-text-submit-3")).toBeDisabled();
  await box.fill("ok");
  await expect(page.getByTestId("zy-text-submit-3")).toBeEnabled();
  // 计数显示上界
  await expect(page.getByTestId("zy-text-count-3")).toContainText("/ 10");
});

test("已决卡显示真实答案，而不是只有已批准/已拒绝", async ({ page }) => {
  const rows = decisionRows();
  rows.push({
    seq: 4, kind: "event", senderMemberId: null, fromAgent: false, visibility: "shared",
    content: "已选", meta: {
      event: "approval_resolved", interruptId: "i-choice", approved: true, display: "测试席",
      answer: { kind: "choice", values: ["方案C"] }, shape: "choice",
    }, provenance: null, createdAt: Date.now(),
  });
  await mountRoom(page, { rows });
  // choice 决策卡应显示「方案C」而不是「已批准」
  await expect(page.getByTestId("zy-decision-answer-2")).toHaveText("方案C");
});

test("无 schema 的老决策退化为 approve（不白屏）", async ({ page }) => {
  const rows = [{
    seq: 5, kind: "event", senderMemberId: null, fromAgent: false, visibility: "shared",
    content: "老决策", meta: {
      event: "approval_pending", memberId: "seat1", display: "测试席", interruptId: "i-legacy", reason: "老决策",
    }, provenance: null, createdAt: Date.now(),
  }];
  await mountRoom(page, { rows });
  // mountRoom goes through gotoChat(), which pins the en locale; a schema-less
  // card falls back to zhiyuDecision.approve/reject ("Approve"/"Reject").
  await expect(page.getByTestId("zy-approve-5")).toHaveText("Approve");
  await expect(page.getByTestId("zy-reject-5")).toHaveText("Reject");
});