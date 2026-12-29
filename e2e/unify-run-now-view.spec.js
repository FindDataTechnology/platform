import { test, expect } from "@playwright/test";
import { pinLocaleEn } from "./helpers.js";

// "此刻" aggregate on the inbox (openspec: unify-run-now-view 4.2).
//
// Three buckets over existing reads: running (inbox inflight), waiting (inbox
// waiting + fleet open decisions), blocked (unreadable lanes). Each source
// degrades independently, the timestamp says the value is polled not live, and
// an all-empty aggregate still renders its explanatory empty state.

const inbox = (waiting, inflight, lanes = []) => ({
  v: 1,
  sampledAt: Date.now(),
  lanes,
  counts: { waiting, inflight },
});

const ERROR_LANE = { id: "fleet-decisions", label: "Fleet decisions", status: "error", error: "boom", items: [] };
const OK_LANE = { id: "fleet-decisions", label: "Fleet decisions", status: "ok", items: [] };

async function boot(page, { inboxBody, fleetsBody, fleetsStatus = 200 }) {
  // `fetchInbox` requests `/api/inbox?lanes=...`; the glob must cover the query
  // string or the mock never intercepts and the envelope falls back to 0/0.
  await page.route("**/api/inbox*", (route) => route.fulfill({ json: inboxBody }));
  await page.route("**/api/fleets/**", (route) => route.fulfill({ json: {} }));
  await page.route(/\/api\/fleets(\?.*)?$/, (route) =>
    route.fulfill({ status: fleetsStatus, json: fleetsBody }),
  );
  await page.goto("/inbox");
  await expect(page.getByTestId("inbox-page")).toBeVisible({ timeout: 15000 });
}

test.describe("run-now aggregate", () => {
  test.beforeEach(async ({ page }) => {
    await pinLocaleEn(page);
  });

  test("renders the three buckets with counts and an as-of timestamp", async ({ page }) => {
    await boot(page, {
      inboxBody: inbox(2, 3, [OK_LANE]),
      fleetsBody: { fleets: [{ id: "f1", openDecisions: 2 }] },
    });

    await expect(page.getByTestId("inbox-now-running")).toContainText("3");
    // Inbox envelope only: fleet openDecisions are already owner-routed into
    // the envelope, so adding /api/fleets' openDecisions would double-count
    // (InboxPage.tsx:42-44). Product renders 2.
    await expect(page.getByTestId("inbox-now-waiting")).toContainText("2");
    await expect(page.getByTestId("inbox-now-blocked")).toContainText("0");
    await expect(page.getByTestId("inbox-now-asof")).toContainText(/as of/i);

    // The blocked bucket is a door into the fleets surface.
    await page.getByTestId("inbox-now-blocked").click();
    await expect(page).toHaveURL(/\/fleets$/);
  });

  test("a failed fleet source degrades to inbox-only, the rest keeps rendering", async ({ page }) => {
    await boot(page, {
      inboxBody: inbox(2, 1, [OK_LANE]),
      fleetsBody: { error: "down" },
      fleetsStatus: 500,
    });

    await expect(page.getByTestId("inbox-now-running")).toContainText("1");
    await expect(page.getByTestId("inbox-now-waiting")).toContainText("2");
    await expect(page.getByTestId("inbox-now-blocked")).toContainText("0");
    // Not the load-error face: the inbox lane itself still rendered.
    await expect(page.getByTestId("inbox-segments")).toBeVisible();
  });

  test("an unreadable lane counts as blocked and is named", async ({ page }) => {
    await boot(page, {
      inboxBody: inbox(0, 0, [ERROR_LANE]),
      fleetsBody: { fleets: [] },
    });

    await expect(page.getByTestId("inbox-now-blocked")).toContainText("1");
    await expect(page.getByTestId("inbox-lane-errors")).toContainText("Fleet decisions");
  });

  test("all sources empty shows the explanatory empty state", async ({ page }) => {
    await boot(page, {
      inboxBody: inbox(0, 0, [OK_LANE]),
      fleetsBody: { fleets: [] },
    });

    await expect(page.getByTestId("inbox-now-running")).toContainText("0");
    await expect(page.getByTestId("inbox-now-waiting")).toContainText("0");
    await expect(page.getByTestId("inbox-now-blocked")).toContainText("0");
    await expect(page.getByText("Nothing is waiting on you")).toBeVisible();
  });
});
