// The facet dashboard entry reads 壹座 chart resources (notification-and-
// dashboard-mechanism 5.1). Its URL selection is the fix for the standalone
// 404: embedded stays same-origin, standalone either uses the configured
// platform base or makes no request at all.
import test from "node:test";
import assert from "node:assert/strict";
import { FACET_STANDALONE_ORIGIN, resolveDashboardResourcesUrl } from "../facet/web/src/dashboard-resources.ts";

const CHART_PATH = "/api/resources?type=chart&limit=50";

test("embedded (platform origin, incl. the /external proxy) reads same-origin", () => {
  assert.equal(resolveDashboardResourcesUrl({}, "https://platform.finddatatech.cloud"), CHART_PATH);
});

test("standalone facet host without a configured base makes no request", () => {
  assert.equal(resolveDashboardResourcesUrl({}, FACET_STANDALONE_ORIGIN), null);
});

test("standalone facet host uses the configured platform base", () => {
  assert.equal(
    resolveDashboardResourcesUrl(
      { VITE_PLATFORM_BASE_URL: "https://platform.finddatatech.cloud/" },
      FACET_STANDALONE_ORIGIN,
    ),
    `https://platform.finddatatech.cloud${CHART_PATH}`,
  );
});

test("a configured base wins on every origin", () => {
  assert.equal(
    resolveDashboardResourcesUrl({ VITE_PLATFORM_BASE_URL: "https://platform.example" }, "https://facet.example"),
    `https://platform.example${CHART_PATH}`,
  );
});
