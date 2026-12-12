import { test, expect } from "@playwright/test";
import { gotoDashboard } from "./helpers.js";

// React Dashboard view (/dashboard): renders server rows + model, and the
// /api/supervisor/status response must never contain secrets.

const SECRET_KEYS = [
  "LLM_API_KEY",
];

test.describe("React dashboard view", () => {
  test("renders server rows + current model", async ({ page }) => {
    await gotoDashboard(page);
    // At least the server-js row renders.
    await expect(page.getByTestId("server-row").filter({ hasText: "Platform backend" })).toBeVisible();
    // Current model is displayed. The sidebar chip is gone, so assert it on
    // the Active Configuration row of the page under test rather than on a
    // shell element this spec does not own.
    await expect(page.getByTestId("config-row-value").first()).not.toBeEmpty();
  });

  test("supervisor status response contains no secrets", async ({ page }) => {
    // Navigate first so the request context has the right origin, then fetch
    // via Playwright's request API (baseURL-aware).
    await gotoDashboard(page);
    const r = await page.request.get("/api/supervisor/status");
    expect(r.ok()).toBeTruthy();
    const body = await r.json();
    for (const key of SECRET_KEYS) {
      expect(body, `response must not contain ${key}`).not.toHaveProperty(key);
    }
  });

  test("status counts match the stores they claim to summarize", async ({ page }) => {
    // The dashboard's Resources/MCP/agent blocks are only trustworthy if the
    // endpoint actually carries them (they used to be absent → panel always
    // empty). Assert against the same stores, not just presence.
    await gotoDashboard(page);
    const [statusR, docsR, colsR] = await Promise.all([
      page.request.get("/api/supervisor/status"),
      page.request.get("/api/documents"),
      page.request.get("/api/collections"),
    ]);
    expect(statusR.ok()).toBeTruthy();
    const status = await statusR.json();
    const docs = (await docsR.json()).documents ?? [];
    const cols = (await colsR.json()).collections ?? [];

    expect(status.documentCount, "document count must be the real store size").toBe(docs.length);
    expect(status.collectionCount, "collection count must be the real store size").toBe(cols.length);
    const perStatus = Object.values(status.documentByStatus ?? {}).reduce((a, b) => a + b, 0);
    expect(perStatus, "per-status counts must sum to the total").toBe(status.documentCount);

    // An unreadable source answers "unknown", never a missing field or a fake 0.
    expect(typeof status.mcpToolCount === "number" || status.mcpToolCount === "unknown").toBe(true);
    expect(typeof status.currentAgent).toBe("string");

    // The rendered blocks are not blank.
    await expect(page.getByTestId("doc-count")).not.toBeEmpty();
    await expect(page.getByTestId("mcp-count")).not.toBeEmpty();
  });

  test("manual refresh works", async ({ page }) => {
    await gotoDashboard(page);
    await page.getByTestId("system-status-refresh").click();
    // Refresh button toggles back from "Refreshing…" - row still visible.
    await expect(page.getByTestId("server-row").first()).toBeVisible();
  });
});
