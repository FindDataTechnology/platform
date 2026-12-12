// ── 订阅日期单位：毫秒不是秒 ─────────────────────────────────────────────
//
//   node --test scripts/test-facet-subscription-date.mjs
//
// fix-subscription-date-unit：后端 `subscribed_at` 由 `now()`（Date.now()，
// 毫秒）写入并原样返回；「我的订阅」曾按秒换算（`* 1000`），把 2026 年渲染
// 成公元 5 万年。facet/web 没有组件测试环境，所以这里钉两件事：
//   1) 真实取值的换算给出 2026 年（正例），按秒换算给出约 5 万年（负例）；
//   2) MineView 不再对毫秒值做 `* 1000`。

import fs from "node:fs";
import path from "node:path";

import { test } from "node:test";
import assert from "node:assert/strict";

const ROOT = path.resolve(import.meta.dirname, "..");
const MINE_VIEW = path.join(ROOT, "facet", "web", "src", "MineView.tsx");

test("subscribedAt is epoch milliseconds: the real value renders a 2026 date", () => {
  const subscribedAt = 1796303521038; // 2026-12-03, the shape now() writes
  assert.equal(new Date(subscribedAt).getFullYear(), 2026);
});

test("negative self-proof: multiplying the millisecond value by 1000 lands ~58k AD", () => {
  const subscribedAt = 1796303521038;
  assert.ok(new Date(subscribedAt * 1000).getFullYear() > 50000, "the old *1000 makes a 5万年 date");
});

test("MineView renders subscribedAt as milliseconds", () => {
  const src = fs.readFileSync(MINE_VIEW, "utf8");
  assert.doesNotMatch(src, /subscribedAt\s*\*\s*1000/, "subscribedAt must not be scaled as seconds");
  assert.match(src, /new Date\(s\.subscribedAt\)/, "subscribedAt feeds Date directly");
});
