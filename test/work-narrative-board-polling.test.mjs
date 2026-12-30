// Static contract for the /work-narratives board auto-refresh + projection status bar.
// (The board is a single static HTML; this locks the polling/status wiring in place.)
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "facet/web/public/work-narratives.html"), "utf8");

test("work-narratives board polls projection status and refreshes automatically", () => {
  assert.match(html, /id="proj-status"/, "projection status bar exists in header");
  assert.match(html, /\/api\/work-narratives\/projection/, "board calls the projection status endpoint");
  assert.match(html, /refreshMs:\s*10000/, "default poll interval is 10s");
  assert.match(html, /refreshMs/, "poll interval is configurable via ?refreshMs / window override");
  assert.match(html, /setInterval\(\(\)\s*=>\s*\{\s*void autoRefresh\(\);\s*\},\s*state\.refreshMs\)/, "auto refresh runs on a timer");
  assert.match(html, /visibilitychange/, "hidden tab pauses polling and visible tab refreshes immediately");
  assert.match(html, /document\.hidden/, "autoRefresh skips hidden pages");
  assert.match(html, /上次成功/, "status bar shows last success time / freshness");
  assert.match(html, /投影延迟/, "status bar shows projection lag");
  assert.match(html, /上次运行/, "status bar shows last run timing");
  assert.match(html, /上次错误/, "status bar renders lastError");
  assert.match(html, /重试/, "status bar renders retry count / next retry");
  assert.match(html, /stale/, "status bar highlights stale projection");
  assert.match(html, /loadProjection\(\)/, "loadProjection wired into init/syncAll/autoRefresh");
});

test("work-narratives board exposes profile freshness and links to the collaboration metrics panel", () => {
  assert.match(html, /id="profile-freshness"/, "profile freshness slo badge exists");
  assert.match(html, /id="profile-pending-count"/, "pending attention count wired in header");
  assert.match(html, /新鲜度 SLO 5 分钟/, "freshness SLO 300s shown in plain language");
  assert.match(html, /id="link-metrics"[\s\S]{0,120}\/#\/dashboards\/builtin:observability/, "drill-down link to observability metrics panel");
});
