import { test, expect } from "@playwright/test";
import { gotoChat } from "./helpers.js";

// Loading states (openspec: loading-state-sweep).
//
// Two claims that a screenshot cannot prove and a happy-path spec cannot reach:
//   1. the first screen of /zhiyu is a SKELETON, not the "no rooms yet" empty
//      state — the false-empty that flashed while the read was still in flight;
//   2. a lazy route shows the same-shape RouteSkeleton, not a bare text line.
//
// The API and the chunk are gated at the network layer so the in-flight frame is
// observable instead of relying on a race.

const ROOM = {
  room: {
    id: "r1",
    title: "窗口房",
    ownerEmail: "owner@x",
    status: "active",
    replyCap: null,
    dailyBudgetTurns: null,
    billingMode: "billed",
    lastActivityAt: Date.now(),
    createdAt: Date.now(),
  },
  members: [
    { id: "mem_owner", kind: "user", ref: "owner@x", display: "owner@x", presence: "active", state: "active", onBehalfOf: null },
  ],
  myMemberId: "mem_owner",
};

test("zhiyu first frame is a skeleton, then the (empty) answer, and the empty state opens the copilot", async ({ page }) => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });

  await page.route("**/api/zhiyu/rooms", async (route) => {
    await gate;
    await route.fulfill({ json: { rooms: [] } });
  });
  await page.route("**/api/zhiyu/invites", async (route) => {
    await gate;
    await route.fulfill({ json: { invites: [] } });
  });
  await page.route("**/api/zhiyu/notifications", async (route) => {
    await gate;
    await route.fulfill({ json: { notifications: [], unread: 0 } });
  });
  await page.route("**/api/zhiyu/notifications/read-all", (route) => route.fulfill({ json: { unread: 0 } }));

  await gotoChat(page);
  const nav = page.goto("/zhiyu");

  // In flight: the skeleton owns the body, the rooms card does not exist yet.
  await expect(page.getByTestId("zhiyu-loading")).toBeVisible();
  await expect(page.getByTestId("zhiyu-rooms")).toHaveCount(0);
  await expect(page.getByTestId("zhiyu-empty-ai-draft")).toHaveCount(0);

  release();
  await nav.catch(() => {});

  // Answer landed: empty state + its primary action.
  await expect(page.getByTestId("zhiyu-rooms")).toBeVisible({ timeout: 15_000 });
  const draft = page.getByTestId("zhiyu-empty-ai-draft");
  await expect(draft).toBeVisible();

  await draft.click();
  await expect(page.getByTestId("copilot-frame")).toHaveAttribute("src", /board=zhiyu/, { timeout: 15_000 });
});

test("a lazy route paints the same-shape RouteSkeleton, never a bare text line", async ({ page }) => {
  await page.route("**/api/zhiyu/**", (route) => route.fulfill({ json: {} }));

  await gotoChat(page);

  // Install the gate right before an IN-APP navigation: the first .js request
  // from here is the /zhiyu page chunk. A full page.goto would reload the shell
  // and hold the entry bundle instead, which is not the frame we are asserting.
  let releaseChunk;
  const chunkGate = new Promise((resolve) => {
    releaseChunk = resolve;
  });
  let held = false;
  await page.route("**/*.js", async (route) => {
    if (!held) {
      held = true;
      await chunkGate;
    }
    await route.continue();
  });

  await page.getByTestId("nav-zhiyu").click();

  await expect(page.getByTestId("route-skeleton")).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("text=Loading…")).toHaveCount(0);
  expect(held).toBe(true);

  releaseChunk();
  await expect(page.getByTestId("route-skeleton")).toHaveCount(0, { timeout: 20_000 });
  await expect(page).toHaveURL(/\/zhiyu$/);
});

test("a room page keeps exactly one conversation entry (no copilot fab)", async ({ page }) => {
  await page.route("**/api/zhiyu/**", (route) => route.fulfill({ json: {} }));
  await page.route("**/api/zhiyu/rooms/r1", (route) => route.fulfill({ json: ROOM }));
  await page.route("**/api/zhiyu/rooms/r1/messages**", (route) => route.fulfill({ json: { messages: [] } }));
  await page.route("**/api/zhiyu/rooms/r1/events**", (route) =>
    route.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: "retry: 1000\n\n" }),
  );

  await gotoChat(page);
  await page.goto("/zhiyu/r1");
  await expect(page.getByTestId("zhiyu-stream")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("copilot-fab")).toHaveCount(0);
});
