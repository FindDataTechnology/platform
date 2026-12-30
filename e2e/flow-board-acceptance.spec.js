import { test, expect } from "@playwright/test";
import { pinLocaleEn } from "./helpers.js";

// Flow board: criteria have to be visible where the work happens
// (openspec: improve-flow-board-and-projects 7.2).
//
// Two defects the live acceptance walk found on the real board:
//   1. the card dialog showed the transcript, attempts and comments but never
//      the criteria the card will be signed off against — the worker learned
//      the bar only after a refused signature;
//   2. 「新建」 opens "add a card" whenever a flow exists, and criteria are only
//      declarable in the flow dialog — so a user who clicked 新建 could not
//      declare one without first discovering the edit dialog.
//
// Hermetic: every endpoint the page reads is stubbed.

const CRITERIA = [
  { id: "a1", kind: "output-contains", target: null, expect: "cost probe ok", rubric: "" },
  { id: "a2", kind: "post-materialized", target: null, expect: null, rubric: "" },
];

const FLOW = {
  flowId: "cost-probe",
  name: "Cost Probe",
  stations: [{ stationId: "station", label: "Probe", target: { kind: "persona", ref: null }, acceptance: CRITERIA }],
};

const BARE_FLOW = {
  flowId: "plain",
  name: "Plain",
  stations: [{ stationId: "station", label: "Stage", target: { kind: "persona", ref: null }, acceptance: [] }],
};

const card = {
  id: "card-1",
  title: "Run cost probe",
  prompt: "run it",
  state: "done",
  flow: { flowId: "cost-probe", stationId: "station", acceptance: CRITERIA, stakedAt: "2026-12-03T00:00:00.000Z", verdict: null },
};

async function boot(page, { flows = [FLOW], cards = [card] } = {}) {
  await page.route("**/api/config", (route) =>
    route.fulfill({ json: { documentsEnabled: true, resolvedLayout: null } }),
  );
  // `mode` is not optional here: useAuth merges this body over its initial
  // state, whose mode is null, and App renders the auth-error card before any
  // route when mode is still null (an unreachable-server fallback). A stub
  // without it proves nothing about the board — it renders 「failed to load
  // authentication」 and every flow-card assertion times out.
  await page.route("**/api/auth/me", (route) =>
    route.fulfill({
      json: { mode: "none", authenticated: true, email: "aloadtree@example.com", groups: ["admin"] },
    }),
  );
  await page.route("**/api/projects", (route) =>
    route.fulfill({ json: { projects: [], active: null } }),
  );
  await page.route("**/api/flows/assertion-kinds", (route) =>
    route.fulfill({
      json: {
        kinds: [
          { kind: "output-contains", requires: ["expect"] },
          { kind: "post-materialized", requires: [] },
        ],
      },
    }),
  );
  await page.route("**/api/agent/presets", (route) => route.fulfill({ json: { presets: [] } }));
  await page.route("**/api/flows/board**", (route) =>
    route.fulfill({ json: { flows, cards, queueDepth: 0, admissionRefusal: null, unscoped: 0 } }),
  );
  await page.goto("/flows");
  // Assert on the render, not on the response: a held waitForResponse hangs the
  // whole test when the pattern never matches (all four tests burned the 60s
  // timeout in the first CI run that carried this file).
  await expect(page.getByTestId("flow-card").first()).toBeVisible({ timeout: 15000 });
}

test.describe("flow board acceptance criteria", () => {
  test.beforeEach(async ({ page }) => {
    await pinLocaleEn(page);
  });

  test("the card dialog shows the criteria the card is judged against", async ({ page }) => {
    await boot(page);
    // Click the title, not the card's centre: the verb row below stops
    // propagation (a dispatch click must not also open the dialog), and on a
    // short card that row sits at the element's centre — Playwright's default
    // click target — so a centre click never reaches the card's handler.
    await page.getByTestId("flow-card").first().getByText("Run cost probe").click();
    await expect(page.getByTestId("flow-card-dialog")).toBeVisible();
    const items = page.getByTestId("flow-card-acceptance-item");
    await expect(items).toHaveCount(2);
    await expect(items.first()).toContainText("output-contains");
    await expect(items.first()).toContainText("cost probe ok");
    await expect(items.nth(1)).toContainText("post-materialized");
  });

  test("a station without criteria says sign-off is manual instead of showing nothing", async ({ page }) => {
    await boot(page, {
      flows: [BARE_FLOW],
      cards: [{ ...card, flow: { ...card.flow, flowId: "plain", acceptance: [] } }],
    });
    await page.getByTestId("flow-card").first().getByText("Run cost probe").click();
    await expect(page.getByTestId("flow-card-acceptance-empty")).toBeVisible();
    await expect(page.getByTestId("flow-card-acceptance-item")).toHaveCount(0);
  });

  test("adding a card states the criteria it will inherit", async ({ page }) => {
    await boot(page);
    await page.getByTestId("flow-compose-open").click();
    await expect(page.getByTestId("flow-compose-dialog")).toBeVisible();
    const inherited = page.getByTestId("compose-card-acceptance");
    await expect(inherited).toBeVisible();
    await expect(inherited).toContainText("output-contains");
    await expect(inherited).toContainText("cost probe ok");
  });

  test("with flows present 新建 can still reach the flow form that declares criteria", async ({ page }) => {
    await boot(page);
    await page.getByTestId("flow-compose-open").click();
    await expect(page.getByTestId("flow-compose-dialog")).toBeVisible();
    // The card form has no criteria input; this is the way out of it.
    await page.getByTestId("compose-switch-to-flow").click();
    await expect(page.getByTestId("compose-name")).toBeVisible();
    await expect(page.getByTestId("compose-criteria-choice")).toBeVisible();
    await expect(page.getByTestId("compose-criteria-criteria")).toBeVisible();
  });
});
