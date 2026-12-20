import { test, expect } from "@playwright/test";

// Zhiyu visitor embed on web (openspec: unify-conversation-surface, task 5.2).
//
// The guest page used to own its own EventSource + setRows loop. It now drives
// the SAME shared `ZhiyuRoomClient` the in-app room drives, over the shared SSE
// transport, and renders rows through the shared MessageBubble + Markdown. This
// spec guards the three behaviours that made the old hand-rolled loop risky:
//
//   1. reconnect catch-up — a dropped stream reconnects and NEW rows arrive;
//   2. dedupe — the reconnect replays a row already on screen; it renders once;
//   3. same message, same shape — a guest row carries the in-app room's
//      `zy-msg-<seq>` test id and the shared MessageBubble contract, and its
//      body is Markdown (not pre-wrap plain text).
//
// The widget gateway is stubbed at the network layer: what this guards is the
// page's contract with the shared machine, not the gateway's storage (covered
// by scripts/test-zhiyu-three-client-parity.mjs / test-zhiyu-web-transport.mjs).

const TOKEN = "zy_e2e_embed";
const VISIT = {
  ref: "ref-e2e",
  display: "访客",
  memberId: "mem_guest",
  roomId: "zy_e2e_room",
  title: "访客嵌入房",
  tty: "tty-e2e",
};

const row = (seq, content, kind = "agent") => ({
  seq,
  kind,
  content,
  visibility: "all",
  meta: null,
  createdAt: 1_790_000_000_000 + seq,
});

test("the visitor embed catches up after a reconnect, dedupes the replay, and renders in the room's shape", async ({ page }) => {
  const tail = [row(1, "第一行"), row(2, "第二行"), row(3, "第三行")];
  let eventsCalls = 0;

  await page.route("**/zhiyu/widget/**/visit**", (route) => route.fulfill({ json: VISIT }));
  await page.route("**/zhiyu/widget/meta**", (route) => route.fulfill({ json: { banner: "测试横幅", agents: [] } }));
  await page.route("**/api/zhiyu/widget/**/messages**", async (route) => {
    const url = new URL(route.request().url());
    const tailCount = url.searchParams.get("tail");
    if (tailCount !== null) {
      await route.fulfill({ json: { messages: tail.slice(-Number(tailCount)) } });
      return;
    }
    await route.fulfill({ json: { messages: [] } });
  });
  // First connection: rows 4 and 5, then the stream closes (browser reconnects).
  // Second connection: replays row 4 and adds row 6.
  await page.route("**/api/zhiyu/widget/**/events**", async (route) => {
    eventsCalls += 1;
    const rows =
      eventsCalls === 1
        ? [row(4, "第四行"), row(5, "**加粗** 与 [文档](https://example.com)")]
        : [row(4, "第四行"), row(6, "第六行")];
    const body = rows.map((r) => `id: ${r.seq}\ndata: ${JSON.stringify(r)}\n\n`).join("") + "retry: 300\n\n";
    await route.fulfill({ status: 200, headers: { "content-type": "text/event-stream", "cache-control": "no-cache" }, body });
  });

  await page.goto(`/zhiyu/embed/${TOKEN}`);

  // Tail window renders.
  await expect(page.getByTestId("zy-msg-1")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("zy-msg-3")).toBeVisible();

  // Reconnect catch-up: rows that only arrived on the live stream show up.
  await expect(page.getByTestId("zy-msg-5")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("zy-msg-6")).toBeVisible({ timeout: 15_000 });
  expect(eventsCalls).toBeGreaterThanOrEqual(2);

  // Dedupe: the replayed row 4 is rendered exactly once.
  await expect(page.getByTestId("zy-msg-4")).toHaveCount(1);

  // Markdown, not plain text: the shared renderer produced real elements.
  const five = page.getByTestId("zy-msg-5");
  await expect(five.locator("strong")).toHaveText("加粗");
  await expect(five.locator('a[href="https://example.com"]')).toBeVisible();

  // Same message / same shape as the in-app room: the wrapper carries the room's
  // test id and the bubble carries the shared MessageBubble contract classes.
  const bubble = page.getByTestId("zy-msg-4").locator("div").first();
  await expect(bubble).toHaveClass(/rounded-2xl/);
  await expect(bubble).toHaveClass(/px-3.5/);
  await expect(bubble).toHaveClass(/bg-muted/);
});
