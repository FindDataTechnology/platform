import { test, expect } from "@playwright/test";
import { pinLocaleEn } from "./helpers.js";

// Pack-declared surfaces (openspec: pack-declared-builtin-surfaces 4.1).
//
// `knowledge` graduated out of RESERVED_SURFACES and is now declared by
// `packs/knowledge`. Two things must therefore be driven by the declaration
// the server sends, not by the reserved registry: the nav entry and the
// /knowledge route. Both are asserted here at the wire contract the server
// owns (`resolvedLayout.nav` + `resolvedLayout.declared`), because the install
// side is a DB row that this hermetic server does not have.
//
// The declaration is the same shape server/layout.js emits (see the
// `layout.declared = declared.filter(...)` line): container/slug/i18nKey/testId.

const KNOWLEDGE = {
  container: "nav",
  slug: "knowledge",
  i18nKey: "nav.knowledge",
  testId: "nav-knowledge",
};

const NAV_WITH = ["chat", "inbox", "knowledge"];
const NAV_WITHOUT = ["chat", "inbox"];

function config({ nav, declared }) {
  return {
    documentsEnabled: true,
    resolvedLayout: { nav, settings: [], agentsTabs: [], landing: "/chat", declared },
  };
}

async function boot(page, layout) {
  await page.route("**/api/config", (route) => route.fulfill({ json: config(layout) }));
  await page.route("**/api/documents", (route) =>
    route.fulfill({ json: { documents: [], collections: [] } }),
  );
  await page.route("**/api/zhiyu/**", (route) => route.fulfill({ json: {} }));
  await page.route(/\/api\/fleets(\?.*)?$/, (route) => route.fulfill({ json: { fleets: [] } }));
}

test.beforeEach(async ({ page }) => {
  await pinLocaleEn(page);
});

test("a declared knowledge pack adds the nav entry and mounts /knowledge", async ({ page }) => {
  await boot(page, { nav: NAV_WITH, declared: [KNOWLEDGE] });
  await page.goto("/chat");
  await expect(page.getByTestId("composer-input")).toBeVisible({ timeout: 15000 });

  await expect(page.getByTestId("nav-knowledge")).toBeVisible();

  await page.getByTestId("nav-knowledge").click();
  await expect(page.getByTestId("documents-page")).toBeVisible({ timeout: 15000 });
});

test("backend live without the declaration: nav falls back to the built-in knowledge entry", async ({ page }) => {
  await boot(page, { nav: NAV_WITHOUT, declared: [] });
  await page.goto("/chat");
  await expect(page.getByTestId("composer-input")).toBeVisible({ timeout: 15000 });

  // Backend-live fallback is design, not a bug (reach-documents-when-backend-live):
  // documentsEnabled:true reveals the face with no pack declaring it, so
  // nav-knowledge renders and /knowledge mounts the documents page.
  await expect(page.getByTestId("nav-knowledge")).toBeVisible({ timeout: 15000 });

  await page.getByTestId("nav-knowledge").click();
  await expect(page.getByTestId("documents-page")).toBeVisible({ timeout: 15000 });
});
