// ── Run-readout machine door (facet-fleet-run-readout) ──────────────────────
//
// Pins the three rules that make the gateway door safe:
//   * an unauthenticated caller naming an owner (would be escalation);
//   * a fallback to a default cell (would answer A's fleet with B's console);
//   * reading the owner query before the token passes (same escalation, sooner).
// A non-running cell is 503 (the facet maps 5xx to "run_domain_unreachable");
// the channel never starts a cell because it is strictly read-only.
//
// The ordering assertion (door BEFORE the cell-proxy catch-all) lives in
// scripts/test-gateway-assembly.mjs, because only the assembled app can see it.
//
// Run: node --test scripts/test-run-readout-door.mjs

import { test } from "node:test";
import assert from "node:assert/strict";

const { decideRunReadoutDoor } = await import("../gateway/run-readout-door.js");

const TOKEN = "facet-internal-token-abc";
const CELLS = [
  { user: "owner-a@example.com", state: "running", port: 4101 },
  { user: "owner-b@example.com", state: "running", port: 4102 },
  { user: "idle@example.com", state: "starting", port: 4103 },
];

const decide = (over = {}) =>
  decideRunReadoutDoor({ configuredToken: TOKEN, token: TOKEN, owner: "owner-a@example.com", runningCells: CELLS, ...over });

test("未配置部署回 503——拒绝，不是放行", () => {
  const r = decide({ configuredToken: "" });
  assert.equal(r.status, 503);
  assert.equal(r.cell, undefined);
});

test("缺 token / 错 token → 401，且不读 owner", () => {
  assert.equal(decide({ token: "" }).status, 401);
  assert.equal(decide({ token: "wrong" }).status, 401);
  // owner 指向别人也一样拒绝：token 先于 owner
  assert.equal(decide({ token: "wrong", owner: "owner-b@example.com" }).status, 401);
});

test("token 对了才读 owner；缺 owner → 400", () => {
  assert.equal(decide({ owner: "" }).status, 400);
  assert.equal(decide({ owner: "   " }).status, 400);
});

test("owner 必须是 RUNNING cell，没有默认 cell", () => {
  const r = decide();
  assert.equal(r.status, 200);
  assert.equal(r.owner, "owner-a@example.com");
  assert.equal(r.cell.port, 4101);
  // 不是 running 的 owner → 503（不是回落到 owner-a）
  assert.equal(decide({ owner: "idle@example.com" }).status, 503);
  // 不存在的 owner → 503，绝不回落
  assert.equal(decide({ owner: "nobody@example.com" }).status, 503);
});

test("owner 大小写不敏感（邮箱归一）", () => {
  const r = decide({ owner: "Owner-A@Example.COM" });
  assert.equal(r.status, 200);
  assert.equal(r.owner, "owner-a@example.com");
});
