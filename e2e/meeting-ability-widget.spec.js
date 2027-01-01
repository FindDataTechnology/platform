// Meeting Ability kit visibility on the real meeting page (ADR-0038).
//
// The meeting page is a consumer of abilities/meeting: when the deployment's
// voice lane is available it mounts the composite MeetingWidget with the
// RecordingButton, and it never renders a dead capture entry when capture is
// unavailable. The LiveKit lane is deliberately pointed at a closed local port
// so this hermetic test exercises the real page + widget while staying
// deterministic; the live audio round-trip remains covered by @live specs.
import { expect, test } from "@playwright/test";
import { pinLocaleEn } from "./helpers.js";

const MEETING_ID = "mtg_e2e_ability_widget";

async function mockBoot(page, state) {
  await page.route("**/api/config", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.meeting = { enabled: true, livekitUrl: "ws://127.0.0.1:9" };
    await route.fulfill({ response, json });
  });
  await page.route("**/api/voice/status", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ available: state.voiceAvailable }) }),
  );
  await page.route(`**/api/zhiyu/meetings/${MEETING_ID}/token`, (route) =>
    route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "e2e livekit fixture" }) }),
  );
  await page.route("**/api/chat-history/sessions", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        sessions: [{ id: "sess_e2e_chat", title: "会议对话样例", updatedAt: "2027-01-01T00:00:00Z" }],
        current: "sess_e2e_chat",
      }),
    }),
  );
}

test("会议页在录音能力可用时渲染 meeting Ability widget，不可用时不渲染入口", async ({ page }, testInfo) => {
  await pinLocaleEn(page);

  const state = { voiceAvailable: false };
  await mockBoot(page, state);
  await page.goto(`/meetings/${MEETING_ID}`);
  await expect(page.getByTestId("meeting-room")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("meeting-capture-widget")).toHaveCount(0);

  state.voiceAvailable = true;
  await page.goto(`/meetings/${MEETING_ID}`);
  await expect(page.getByTestId("meeting-room")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("chat-panel")).toBeVisible();
  await expect(page.getByTestId("chat-panel")).toContainText("Recent chats");
  await expect(page.getByTestId("chat-session-sess_e2e_chat")).toContainText("会议对话样例");
  await expect(page.getByTestId("chat-session-open-sess_e2e_chat")).toHaveText("Open");
  await expect(page.getByTestId("meeting-capture-widget")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("meeting-capture-widget")).toContainText("Meeting recording & minutes");
  const button = page.getByTestId("meeting-recording-button");
  await expect(button).toBeVisible();
  await expect(button).toContainText("Start meeting recording");
  await expect(button).toHaveAttribute("data-recording", "false");
  // LiveKit is unreachable in the fixture ⇒ the page is in its error state and
  // the recording button is present but disabled (no dead click).
  await expect(page.getByTestId("meeting-status")).toHaveText("Connection failed", { timeout: 15_000 });
  await expect(button).toBeDisabled();

  const shotPath = testInfo.outputPath("meeting-ability-widget.png");
  await page.screenshot({ path: shotPath, type: "png", fullPage: true });
  await testInfo.attach("meeting-ability-widget.png", { path: shotPath, contentType: "image/png" });
});
