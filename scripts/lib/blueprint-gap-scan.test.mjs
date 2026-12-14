// blueprintGapScan 判据（「持续优化」链的核心：缺口必须既不是恒绿也不是恒红）。
// 正例：有域无蓝图、无人认领 → 计为缺口；
// 负例：蓝图 covers 与 in-flight plan claimed 两条豁免路径都要放行。
import test from "node:test";
import assert from "node:assert/strict";
import { blueprintGapScan } from "./blueprint-gap-scan.mjs";

const domains = ["alpha", "beta", "gamma"];

test("正例：无蓝图且无人认领的域计为缺口（保持 domains 顺序）", () => {
  const r = blueprintGapScan({ domains, blueprints: [{ uses: { domains: ["alpha"] } }], claimedDomains: [] });
  assert.deepEqual(r.gaps, ["beta", "gamma"]);
  assert.deepEqual(r.covered, ["alpha"]);
});

test("负例：蓝图覆盖的域不算缺口", () => {
  const r = blueprintGapScan({ domains, blueprints: [{ uses: { domains: ["alpha", "beta", "gamma"] } }], claimedDomains: [] });
  assert.deepEqual(r.gaps, []);
});

test("负例：在途 plan 认领的域不算缺口（提案已立未落地）", () => {
  const r = blueprintGapScan({ domains, blueprints: [], claimedDomains: ["beta"] });
  assert.deepEqual(r.gaps, ["alpha", "gamma"]);
  assert.deepEqual(r.claimed, ["beta"]);
});

test("判据有区分度：真实仓当前全绿（回归哨兵——新增域没配蓝图时这里会变红）", async () => {
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const { runGapScan } = await import("./blueprint-gap-scan.mjs");
  const r = await runGapScan({ repoRoot });
  assert.deepEqual(r.gaps, [], `存在无蓝图缺口域: ${r.gaps.join(", ")}（补 product-blueprints/<domain>.yaml 或在途 plan 认领）`);
});
