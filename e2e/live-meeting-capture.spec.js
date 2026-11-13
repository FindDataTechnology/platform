// @live meeting-capture — the meeting lane against production (add-meeting-capture 6.2 的软件侧).
//
// What this proves that the pod-level greps cannot: a REAL logged-in user
// opens a meeting in a real room, joins it (which claims their one stream),
// reads a face that says the ordering is arrival-based, ends it, and is then
// refused at the door. What it deliberately does NOT prove is the audio half —
// two phones, two microphones, two people — which stays manual.
//
// Credentials come from the environment: PAAS_TEST_IDENTIFIER,
// PAAS_TEST_PASSWORD. The test creates ONE room and ends it in teardown.

import { test, expect } from "@playwright/test";
import { LIVE_SERVICE_URL, pinLocaleEn } from "./live-helpers.js";

const IDENTIFIER = process.env.PAAS_TEST_IDENTIFIER || "";
const PASSWORD = process.env.PAAS_TEST_PASSWORD || "";

async function logtoSignIn(page) {
  await page.goto(`${LIVE_SERVICE_URL}/`, { waitUntil: "domcontentloaded" });
  const appOrigin = new URL(page.url()).origin;
  const sso = page.getByTestId("sso-login");
  await sso.waitFor({ state: "visible", timeout: 30_000 });
  await sso.click();
  for (const [field, value] of [["identifier", IDENTIFIER], ["password", PASSWORD]]) {
    const input = page.locator(`input[name="${field}"]`).first();
    await input.waitFor({ state: "visible", timeout: 30_000 });
    await input.fill(value);
    await page.locator('button[name="submit"]').first().click();
  }
  // Consent screen races the app shell: only one of them appears.
  const status = page.getByTestId("status-text");
  const consent = page.locator('button[name="submit"]').first();
  await Promise.race([
    status.waitFor({ state: "visible", timeout: 60_000 }),
    consent.waitFor({ state: "visible", timeout: 60_000 }),
  ]).catch(() => {});
  if (new URL(page.url()).origin !== appOrigin) {
    await consent.click({ timeout: 30_000 }).catch(() => {});
  }
  await expect(status).toHaveText("Connected", { timeout: 60_000 });
}

test("a real meeting: open → join twice → honest face → ended shuts the door @live", async ({ browser }) => {
  test.skip(!IDENTIFIER || !PASSWORD, "PAAS_TEST_IDENTIFIER/PAAS_TEST_PASSWORD required");
  test.setTimeout(180_000);

  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await pinLocaleEn(page);
  await logtoSignIn(page);
  await page.goto(`${LIVE_SERVICE_URL}/zhiyu`, { waitUntil: "domcontentloaded" });

  let roomId = null;
  try {
    const out = await page.evaluate(async () => {
      const call = async (method, p, body) => {
        const r = await fetch(p, {
          method,
          headers: body === undefined ? {} : { "Content-Type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: r.status, body: await r.json().catch(() => null) };
      };
      const room = await call("POST", "/api/zhiyu/rooms", { title: "E2E 会议录音（自动清理）" });
      const roomId = room.body?.room?.id ?? null;
      if (!roomId) return { room, failedAt: "room" };
      const opened = await call("POST", `/api/zhiyu/rooms/${roomId}/meetings`, { title: "E2E 双人会议" });
      const meetingId = opened.body?.meeting?.id ?? null;
      if (!meetingId) return { room, roomId, opened, failedAt: "meeting" };
      const join1 = await call("POST", `/api/zhiyu/meetings/${meetingId}/join`, {});
      const join2 = await call("POST", `/api/zhiyu/meetings/${meetingId}/join`, {});
      const view = await call("GET", `/api/zhiyu/meetings/${meetingId}`);
      const ended = await call("POST", `/api/zhiyu/meetings/${meetingId}/end`, {});
      const lateJoin = await call("POST", `/api/zhiyu/meetings/${meetingId}/join`, {});
      return { room, roomId, opened, meetingId, join1, join2, view, ended, lateJoin };
    });

    roomId = out.roomId ?? null;

    // ① 开会：会议是 open 的，且带上发起人与房间
    expect(out.failedAt, `failed at ${out.failedAt}: ${JSON.stringify(out).slice(0, 300)}`).toBeUndefined();
    expect(out.opened.status).toBe(201);
    expect(out.opened.body.meeting.status).toBe("open");
    expect(out.opened.body.meeting.roomId).toBe(out.roomId);

    // ② 加入是幂等的：同一个人连加两次只有一路（一人一路是这个能力的核心）
    expect(out.join1.status).toBe(200);
    expect(out.join1.body.created).toBe(true);
    expect(out.join2.status).toBe(200);
    expect(out.join2.body.created).toBe(false);
    expect(out.join2.body.participant.memberRef).toBe(out.join1.body.participant.memberRef);

    // ③ 读面如实：顺序口径必须自报 arrival，四个计数位齐全
    expect(out.view.status).toBe(200);
    expect(out.view.body.orderBasis).toBe("arrival");
    expect(out.view.body.participants.length).toBeGreaterThanOrEqual(1);
    expect(typeof out.view.body.delivered).toBe("number");
    expect(typeof out.view.body.awaitingConfirmation).toBe("number");

    // ④ 结束后门是关的（硬门，不是提示）
    expect(out.ended.status).toBe(200);
    expect(out.ended.body.meeting.status).toBe("ended");
    expect(out.lateJoin.status).toBe(409);
    expect(out.lateJoin.body.code).toBe("meeting_not_open");
  } finally {
    // Teardown ALWAYS: a failed run must not leave a live room behind.
    if (roomId) {
      await page
        .evaluate((id) => fetch(`/api/zhiyu/rooms/${id}/end`, { method: "POST" }), roomId)
        .catch(() => {});
    }
    await ctx.close();
  }
});
