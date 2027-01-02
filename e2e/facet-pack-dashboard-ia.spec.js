// 我的功能集 — the facet shell's discovery face for pack-owned dashboards
// (openspec: add-facet-pack-dashboard-ia, task 1.4).
//
// Runs against the REAL service booted by e2e/facet-shell-server.mjs on the
// local posture (loopback, no Logto ⇒ whoami answers owner@local), with two
// installs seeded straight into the platform DB's `installed_packs` ledger:
//   · facet-shell-dash   — declares manifest.dashboard; its bytes were
//     materialized through lib/pack-dashboard-spec.js (the installer's own
//     planner/writer), so the open action is proven against the served tree.
//   · facet-shell-nodash — installed, no dashboard: the row must exist and
//     must NOT carry an action (no dead button).
// `facet-shell-smoke` is a catalog pack and deliberately never installed, so
// "not installed ⇒ not listed" is provable against a real neighboring row.
//
// What this file deliberately does NOT assert: literal wording. The titles and
// hints this change adds are owned by task 1.3 (`scripts/test-facet-shell-labels.mjs`
// + `node scripts/check-locales.js` are that gate); copying a Chinese sentence
// into an assertion here would make this file a second, weaker copy gate that
// fails whenever a font of wording moves.
//
// The naming claim ("两种看板 MUST NOT 共用同一个「我的看板」标题") is nevertheless
// judged here, in two layers, because a file that only asserts interlinks stays
// green while the UI renders `facetMine.mypacks.title` as its literal key — the
// blind spot review (2.1) named as must-fix 3:
//   · distinctness — always on: the mine face's headings and the chart face's
//     heading are non-empty and differ once whitespace is normalised. That IS
//     the requirement's MUST NOT, and it fires on the shape that motivated it
//     (zh「我的看板」 on both faces).
//   · binding — per key, live for every key the shipped bundle already holds
//     (`facetMine.dashboards.title` today; the mypacks keys the moment 1.3
//     lands): the rendered heading equals the value the SOURCE bundle holds for
//     that key, so a rendered RAW KEY or a hard-coded title that drifted from
//     the bundle cannot pass. Reading SOURCE also means the harness's locale
//     fixture (which injects only the two interpolation keys) can never supply
//     a title: papering over 1.3 in the fixture would red this test, not hide it.
// One binding MUST be live in every run (asserted), so the layer cannot decay
// into an inert comment while 1.3 is still open.
import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";

const base = `http://127.0.0.1:${process.env.E2E_FACET_SHELL_PORT || 3209}`;
const DASHBOARD_PACK = "facet-shell-dash";
const PLAIN_PACK = "facet-shell-nodash";
const NOT_INSTALLED_PACK = "facet-shell-smoke";

/** The zh-CN bundle the shell is pinned to (pinLocale). Read from SOURCE, not
 *  from the built dist: the build's locale fixture may legitimately inject
 *  `facetMine.mypacks.sources/sampledAt`, and a title taken from injected copy
 *  would be the spec grading its own fixture. */
const repoRoot = path.resolve(import.meta.dirname, "..");
const zhBundle = JSON.parse(
  fs.readFileSync(path.join(repoRoot, "web/src/locales/zh-CN/common.json"), "utf8"),
);

/** Headings carry layout whitespace differences that no reader perceives. */
function normalizeTitle(s) {
  return (s ?? "").replace(/[\s\u3000]+/g, "").toLowerCase();
}

/** Pin the shell's locale before any page script runs (the shell reads
 *  localStorage at i18n init); the e2e lane's other facet specs do the same. */
async function pinLocale(page) {
  await page.addInitScript(() => localStorage.setItem("platform.locale", "zh-CN"));
}

/** The mine sub-view is a deep link — entering it by address is the contract,
 *  not a convenience. */
async function gotoMine(page) {
  await page.goto(`${base}/#/packs?view=mine`);
  await expect(page.getByTestId("facet-mypacks-panel")).toBeVisible();
}

test("the read face and 我的功能集 agree row for row", async ({ page }) => {
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String(e)));
  await pinLocale(page);

  // ── The read face itself (real HTTP, real DB) ───────────────────────────────
  // The panel below is only as honest as this payload; assert the payload at
  // the wire so a UI that "looks right" over a fake-empty body cannot pass.
  const res = await page.request.get(`${base}/api/mypacks`);
  expect(res.status()).toBe(200);
  const payload = await res.json();
  expect(payload.ok).toBe(true);
  // Name the one boot shape that makes every assertion below unreachable. The
  // harness opens the platform DB with the product's own db.initDb() before the
  // entry (the scenario's precondition), so a `store` here means the run used
  // E2E_FACET_PLATFORM_DB_BOOTSTRAP=0 (the deployed boot shape: `facet/index.js`
  // has no db.initDb() caller and no platform-DB mount — a reported deployment
  // gap) or the bootstrap failed after boot. Fail HERE, with the cause attached,
  // instead of on an empty `packs` array a reader would blame on the seeding.
  expect(
    payload.store,
    "the facet service answered store_not_ready: this run booted the deployed shape " +
      "(E2E_FACET_PLATFORM_DB_BOOTSTRAP=0) or its DB bootstrap failed, so GET /api/mypacks " +
      "cannot list rows and /api/pack-dashboard/* 404s. The acceptance command carries no env " +
      "and must use the default bootstrap (db.initDb() before facet/index.js, as " +
      "server.js:2162 does). Deployment wiring for `node facet/index.js` is a separate, " +
      "reported gap (docs/pack-marketplace.md §2.1 sets no DB_PATH/PLATFORM_DATA_DIR).",
  ).toBeUndefined();
  expect(payload.sources).toEqual(["installed_packs"]);
  // The spec delta pins the FACT ("sampledAt 为采样时刻"), not an encoding. The
  // read face stamps epoch milliseconds (`Date.now()` in facet/mypacks-routes.js;
  // facet/mypacks-routes.test.mjs asserts `typeof sampledAt === "number"`), while
  // an ISO string is an equally legitimate sampling instant. Accept either, then
  // prove it is an instant NEAR NOW: a constant, a 1970 default or a mis-wired
  // clock would still be "parseable" while telling the reader nothing.
  const sampledMs =
    typeof payload.sampledAt === "number" ? payload.sampledAt : Date.parse(String(payload.sampledAt));
  expect(
    Number.isFinite(sampledMs),
    `sampledAt is not a sampling instant: ${JSON.stringify(payload.sampledAt)}`,
  ).toBe(true);
  expect(Math.abs(Date.now() - sampledMs)).toBeLessThan(10 * 60_000);
  const byId = Object.fromEntries(payload.packs.map((p) => [p.packId, p]));
  const seededPackIds = [DASHBOARD_PACK, PLAIN_PACK].sort();
  expect(Object.keys(byId)).toEqual(expect.arrayContaining(seededPackIds));
  // Boot-time builtin packs share this ledger with the two fixtures. They are
  // legitimate product state (source=builtin), while any other row would be a
  // leaked catalog/test install and must fail here.
  for (const pack of payload.packs) {
    if (!seededPackIds.includes(pack.packId)) {
      expect(pack.source, `unexpected non-builtin ledger row ${pack.packId}`).toBe("builtin");
    }
  }
  expect(byId[DASHBOARD_PACK].manifest.dashboard).toBeTruthy();
  expect(byId[PLAIN_PACK].manifest.dashboard).toBeUndefined();
  // The write face stays closed: install is a 壹座 surface, not this one.
  const post = await page.request.post(`${base}/api/mypacks`, { data: {} });
  expect(post.status()).toBe(501);
  expect((await post.json()).code).toBe("INSTALL_IS_A_BASE_SURFACE");
  // The scenario also covers /api/mypacks/<id> and ANY write method: a future
  // per-pack write route must not turn this read-only mirror into an installer.
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const reply = await page.request.fetch(`${base}/api/mypacks/${DASHBOARD_PACK}`, { method });
    expect(reply.status(), `${method} /api/mypacks/${DASHBOARD_PACK}`).toBe(501);
    expect((await reply.json()).code).toBe("INSTALL_IS_A_BASE_SURFACE");
  }
  const reread = await page.request.get(`${base}/api/mypacks`);
  expect(reread.status()).toBe(200);
  expect((await reread.json()).packs.map((p) => p.packId).sort()).toEqual(
    Object.keys(byId).sort(),
  );

  // ── The sub-view derived from it ───────────────────────────────────────────
  // sampledAt is stamped per request, so pin the response the PANEL consumed —
  // the earlier wire read has a different, equally legitimate instant.
  const [panelReply] = await Promise.all([
    page.waitForResponse(
      (r) => r.url().endsWith("/api/mypacks") && r.request().method() === "GET",
    ),
    gotoMine(page),
  ]);
  const shownSampledAt = (await panelReply.json()).sampledAt;

  // The switcher names the sub-view it is on, so a deep link cannot render the
  // mine rows while claiming the market is selected.
  await expect(page.getByTestId("facet-packs-view-mine")).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("facet-packs-view-market")).not.toHaveAttribute("aria-current", "page");
  // Deep link means the market list is not what the first screen shows.
  await expect(page.locator('[data-testid^="pack-card-"]')).toHaveCount(0);

  // The list container exists and renders the ledger row for row — the two
  // seeded fixtures plus the bootstrapped builtin packs, never zero (a broken
  // render would leave the panel with no list element) and never a catalog pack
  // that was not installed.
  await expect(page.getByTestId("facet-mypacks-list")).toHaveCount(1);
  await expect(page.getByTestId("facet-mypacks-list").locator("li")).toHaveCount(payload.packs.length);

  // Rows: name / version / source, rendered from the ledger — not from copy.
  const dashRow = page.getByTestId(`facet-mypacks-row-${DASHBOARD_PACK}`);
  const plainRow = page.getByTestId(`facet-mypacks-row-${PLAIN_PACK}`);
  await expect(dashRow).toContainText("看板哨兵包");
  await expect(dashRow).toContainText("v1");
  await expect(dashRow).toContainText("builtin");
  await expect(plainRow).toContainText("无看板哨兵包");
  await expect(plainRow).toContainText("v2");
  await expect(plainRow).toContainText("market");

  // Provenance is BOUND TO THE PAYLOAD, not merely non-empty: both the ledger
  // name and the sampled instant the read face reported ride in the line
  // verbatim. A length check alone would pass on a raw i18n key, which is the
  // degenerate shape this assertion exists to catch.
  const provenance = page.getByTestId("facet-mypacks-provenance");
  await expect(provenance).toBeVisible();
  await expect(provenance).toContainText(payload.sources[0]);
  // String(): the wire value may be epoch-ms (a number); toContainText takes a
  // string, and the panel interpolates the value verbatim either way.
  await expect(provenance).toContainText(String(shownSampledAt));

  expect(pageErrors).toEqual([]);
});

test("声明 dashboard 的 pack 有徽标与打开入口，且落到沙箱托管", async ({ page, context }) => {
  await pinLocale(page);
  await gotoMine(page);

  const dashRow = page.getByTestId(`facet-mypacks-row-${DASHBOARD_PACK}`);
  await expect(page.getByTestId(`facet-mypacks-badge-${DASHBOARD_PACK}`)).toBeVisible();
  const open = page.getByTestId(`facet-mypacks-open-${DASHBOARD_PACK}`);
  await expect(open).toBeVisible();
  await expect(open).toHaveAttribute("href", `/api/pack-dashboard/${DASHBOARD_PACK}/`);
  await expect(open).toHaveAttribute("target", "_blank");
  expect((await open.getAttribute("rel")) ?? "").toContain("noreferrer");
  // The badge is the DOM consequence of `manifest.dashboard`, and it must sit on
  // THIS row (the sibling test asserts the undeclared row has none). Deliberately
  // NOT asserted: the declared title "看板哨兵" — it is a substring of the seeded
  // NAME 看板哨兵包, so that assertion would pass on a row that never rendered a
  // declaration at all.
  await expect(dashRow.getByTestId(`facet-mypacks-badge-${DASHBOARD_PACK}`)).toHaveCount(1);

  // The hosted bytes: 200 + the one CSP this host ever sends for pack code.
  const hosted = await page.request.get(`${base}/api/pack-dashboard/${DASHBOARD_PACK}/`);
  expect(hosted.status()).toBe(200);
  const csp = hosted.headers()["content-security-policy"];
  expect(csp).toBe("sandbox allow-scripts");
  expect(csp).not.toContain("allow-same-origin");
  // No credential injection: pack code must never be handed a session.
  expect(hosted.headers()["set-cookie"]).toBeUndefined();
  expect(await hosted.text()).toContain(`data-dashboard-sentinel="${DASHBOARD_PACK}"`);

  // …and following the action really opens it: the document renders AND its
  // script runs (allow-scripts is part of the contract, not decoration).
  const [popup] = await Promise.all([context.waitForEvent("page"), open.click()]);
  await popup.waitForLoadState("load");
  expect(popup.url()).toBe(`${base}/api/pack-dashboard/${DASHBOARD_PACK}/`);
  await expect(popup.locator(`[data-dashboard-sentinel="${DASHBOARD_PACK}"]`)).toBeVisible();
  expect(await popup.evaluate(() => document.body.dataset.booted)).toBe("1");
});

test("未声明 dashboard 的 pack 没有入口也没有死按钮；未装的不出现", async ({ page }) => {
  await pinLocale(page);
  await gotoMine(page);

  const plainRow = page.getByTestId(`facet-mypacks-row-${PLAIN_PACK}`);
  await expect(plainRow).toBeVisible();
  await expect(page.getByTestId(`facet-mypacks-badge-${PLAIN_PACK}`)).toHaveCount(0);
  await expect(page.getByTestId(`facet-mypacks-open-${PLAIN_PACK}`)).toHaveCount(0);
  // Not merely "no link with the same test id": NO action element at all —
  // a disabled placeholder is the dead button the requirement forbids.
  await expect(plainRow.locator("a, button")).toHaveCount(0);

  // The catalog pack exists (the market lists it) but is not installed here.
  await expect(page.getByTestId(`facet-mypacks-row-${NOT_INSTALLED_PACK}`)).toHaveCount(0);
  await expect(page.getByTestId("facet-mypacks-panel")).not.toContainText("FACET 壳冒烟包");
});

test("账号入口直达，刷新停在同一个子视图", async ({ page }) => {
  await pinLocale(page);
  await page.goto(`${base}/#/packs`);

  await page.getByTestId("facet-user-chip").click();
  const entry = page.getByTestId("facet-account-mypacks");
  await expect(entry).toBeVisible();
  await entry.click();

  await expect(page).toHaveURL(/#\/packs\?view=mine$/);
  await expect(page.getByTestId("facet-mypacks-panel")).toBeVisible();
  await expect(page.getByTestId("facet-packs-view-mine")).toHaveAttribute("aria-current", "page");

  // A refresh is a fresh page: the address alone must keep the sub-view.
  await page.reload();
  await expect(page.getByTestId("facet-mypacks-panel")).toBeVisible();
  await expect(page.getByTestId("facet-packs-view-mine")).toHaveAttribute("aria-current", "page");
  await expect(page.locator('[data-testid^="pack-card-"]')).toHaveCount(0);
});

test("未知 view 回落市场且不改写地址", async ({ page }) => {
  await pinLocale(page);
  await page.goto(`${base}/#/packs?view=does-not-exist`);

  await expect(page.getByTestId("facet-packs-view-market")).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("facet-mypacks-panel")).toHaveCount(0);
  await expect(page.locator('[data-testid^="pack-card-"]').first()).toBeVisible();
  // The address is not rewritten: the reader keeps the link they arrived with.
  expect(page.url()).toContain("#/packs?view=does-not-exist");
});

test("匿名深链渲染登录引导，不空白", async ({ page }) => {
  await pinLocale(page);
  // The harness runs the local posture (a signed-in owner), so the anonymous
  // face is injected the way the sibling facet-shell identity tests do it.
  await page.route("**/api/whoami", (route) => route.fulfill({ json: { email: null, groups: [] } }));

  await page.goto(`${base}/#/packs?view=mine`);
  await expect(page.getByTestId("facet-mypacks-login")).toBeVisible();
  // A login entry is offered, and the shell around it is intact.
  await expect(page.getByTestId("facet-mypacks-login").locator("button, a").first()).toBeVisible();
  await expect(page.getByTestId("facet-tabs")).toBeVisible();
  await expect(page.getByTestId("facet-user-chip")).toHaveCount(0);
  // No panel and no market list: the guidance replaces the rows, it does not
  // stack on top of a fake empty ledger.
  await expect(page.getByTestId("facet-mypacks-panel")).toHaveCount(0);
  await expect(page.locator('[data-testid^="pack-card-"]')).toHaveCount(0);
});

test("两种看板互不相混，各有对方的路", async ({ page }) => {
  await pinLocale(page);
  await gotoMine(page);

  // This face is pack-owned boards only: the 壹座 chart section is not here.
  await expect(page.getByTestId("facet-dashboard-section")).toHaveCount(0);
  const toCharts = page.getByTestId("facet-mypacks-goto-mine");
  await expect(toCharts).toHaveAttribute("href", "#/mine");

  // The chart face states its own scope and links back.
  await page.goto(`${base}/#/mine`);
  const charts = page.getByTestId("facet-dashboard-section");
  await expect(charts).toBeVisible();
  const toPacks = page.getByTestId("facet-dashboards-goto-mypacks");
  await expect(toPacks).toBeVisible();
  await expect(toPacks.locator("a")).toHaveAttribute("href", "#/packs?view=mine");
  // The pack-owned panel is not duplicated on the chart face.
  await expect(page.getByTestId("facet-mypacks-panel")).toHaveCount(0);

  await toPacks.locator("a").click();
  await expect(page).toHaveURL(/#\/packs\?view=mine$/);
  await expect(page.getByTestId("facet-mypacks-panel")).toBeVisible();
});

test("两种看板不同名：各自渲染自己的标题，且标题就是语言包里那个值", async ({ page }) => {
  await pinLocale(page);

  // Each face carries exactly one <h2> — the heading that NAMES the face. The
  // chart face first: `#/mine` renders it regardless of whether any chart
  // exists (the heading is chrome, the list is data).
  await page.goto(`${base}/#/mine`);
  const charts = page.getByTestId("facet-dashboard-section");
  await expect(charts).toBeVisible();
  const chartsHeading = normalizeTitle(await charts.locator("h2").first().innerText());

  await gotoMine(page);
  const packsHeading = normalizeTitle(
    await page.getByTestId("facet-mypacks-panel").locator("h2").first().innerText(),
  );

  // ── distinctness: the requirement's MUST NOT ────────────────────────────────
  // Both headings name a real face, and they are not the same name. This is the
  // clause that reds on the shape which motivated the requirement — zh
  // 「我的看板」 rendered on both faces — without pinning either wording.
  //
  // Proven to fire, not assumed: while 1.3 is open the mine face renders its raw
  // key, which is trivially ≠ any title, so this green says nothing on its own.
  // The harness carries an env-gated collision probe that makes BOTH faces render
  // the chart title (the forbidden shape); this test must then red right here:
  //   E2E_FACET_DASHBOARD_TITLE_COLLISION=1 npx playwright test \
  //     e2e/facet-pack-dashboard-ia.spec.js --project=fast -g 不同名   → exit 1
  //
  // Mutation verification (measured 2026-12-16 on this worktree): with the probe
  // set, this file reds at the distinctness line below — 1 failed, received ==
  // expected "我的看板". No scheduled lane runs the probe today; the harness flag
  // plus this command are the whole record, not a CI claim.
  expect(chartsHeading, "壹座图表面没有可读的标题").not.toBe("");
  expect(packsHeading, "我的功能集面没有可读的标题").not.toBe("");
  expect(
    packsHeading,
    "两个面共用同一个标题（zh「我的看板」双向同名是本需求点名的形状）",
  ).not.toBe(chartsHeading);

  // ── binding: the heading IS the bundle's value, per key the bundle holds ────
  // A heading equal to the SOURCE bundle's string cannot be a raw i18n key, nor
  // a title hard-coded in the component that drifted from the copy 1.3 ships.
  // Keys the bundle does not hold yet are skipped and counted: task 1.3 owns
  // their copy, and while it is open the packs heading legitimately renders the
  // raw key (`facetMine.mypacks.title`) — that shape is 1.3's gate
  // (`check-locales` fails on a key referenced by code and absent from every
  // locale), not this file's. The moment 1.3 lands, the second binding comes
  // live by itself and this test starts judging it too.
  const bindings = [
    {
      key: "facetMine.dashboards.title",
      value: zhBundle?.facetMine?.dashboards?.title,
      rendered: chartsHeading,
    },
    {
      key: "facetMine.mypacks.title",
      value: zhBundle?.facetMine?.mypacks?.title,
      rendered: packsHeading,
    },
  ];
  let liveBindings = 0;
  for (const { key, value, rendered } of bindings) {
    if (typeof value !== "string" || value.trim() === "") continue;
    liveBindings += 1;
    expect(rendered, `${key} 渲染成了原始 key 或与语言包漂移的标题`).toBe(normalizeTitle(value));
  }
  // The layer must never decay into an inert comment: at least one key is
  // bound in every run (today `facetMine.dashboards.title`), so this test can
  // always red on a UI that stops reading the bundle.
  expect(liveBindings, "没有任何一条标题绑定生效——断言层已失效").toBeGreaterThanOrEqual(1);
});

test("空态与错误态是两个面，不是一个假 0", async ({ page }) => {
  await pinLocale(page);

  // Zero rows: an empty face that names its provenance, no error chrome.
  await page.route("**/api/mypacks", (route) =>
    route.fulfill({
      json: {
        ok: true,
        sources: ["installed_packs"],
        sampledAt: "2026-12-13T00:00:00.000Z",
        packs: [],
      },
    }),
  );
  await gotoMine(page);
  await expect(page.getByTestId("facet-mypacks-empty")).toBeVisible();
  await expect(page.getByTestId("facet-mypacks-error")).toHaveCount(0);
  await expect(page.getByTestId("facet-mypacks-list")).toHaveCount(0);
  // …and the empty face NAMES the store it read (spec delta: 「空态说明同样引用
  // 该来源」). An empty face that drops the ledger it sampled is an unqualified
  // "0": the reader cannot tell "this deployment has no installs" from "someone
  // pointed the panel at the wrong store". Bound to the mocked payload's value,
  // so a raw i18n key (which never carries "installed_packs") cannot pass.
  const emptyProvenance = page.getByTestId("facet-mypacks-provenance");
  await expect(emptyProvenance).toBeVisible();
  await expect(emptyProvenance).toContainText("installed_packs");
  page.unroute("**/api/mypacks");

  // Unreadable: an error face with a retry, never an empty ledger wearing 0.
  await page.route("**/api/mypacks", (route) =>
    route.fulfill({
      json: {
        ok: false,
        error: { reason: "installed_packs_unreadable" },
        sources: ["installed_packs"],
        sampledAt: "2026-12-13T00:00:00.000Z",
      },
    }),
  );
  // A fresh document, not a hash hop: the panel fetches on mount, so reloading
  // at `#/packs?view=mine` proves exactly what a reader arriving at the deep
  // link sees. A hash-only excursion through `#/packs` and back is not a
  // reliable unmount (the two hashchange renders can coalesce, leaving the
  // previous mount's empty state on screen — measured flaky in the full-file
  // run while passing solo), and the requirement being judged is the error
  // FACE, not the tab switch's internal render timing.
  await page.reload();
  await expect(page.getByTestId("facet-mypacks-error")).toBeVisible();
  await expect(page.getByTestId("facet-mypacks-retry")).toBeVisible();
  await expect(page.getByTestId("facet-mypacks-empty")).toHaveCount(0);
});

test("未就绪的台账不是空台账", async ({ page }) => {
  // The spec scenario「未就绪的台账与空台账可区分」is about the SHELL telling the
  // two apart: both answer ok:true with packs:[], only `store.ready` separates
  // them. The zero-row face above is proven in the previous test; here the same
  // payload plus store.reason must land on its own face — an empty ledger would
  // say 「暂无已装 pack」 and send the reader off to install, on a deployment
  // whose real problem is that the ledger is not open at all (the deployed
  // `node facet/index.js` boot shape; see facet-shell-server.mjs).
  await pinLocale(page);
  await page.route("**/api/mypacks", (route) =>
    route.fulfill({
      json: {
        ok: true,
        sources: ["installed_packs"],
        sampledAt: "2026-12-13T00:00:00.000Z",
        packs: [],
        store: { ready: false, reason: "store_not_ready" },
      },
    }),
  );
  await gotoMine(page);
  await expect(page.getByTestId("facet-mypacks-not-ready")).toBeVisible();
  await expect(page.getByTestId("facet-mypacks-empty")).toHaveCount(0);
  await expect(page.getByTestId("facet-mypacks-error")).toHaveCount(0);
  // Provenance still rides the not-ready face: the reader can tell WHICH store
  // is missing without a second request.
  await expect(page.getByTestId("facet-mypacks-provenance")).toBeVisible();
});
