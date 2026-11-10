// Report contract (enforce-report-contract).
//
// The fleet's own template says it in words: 34 of 35 posts carry 「收尾必
// report_status」. Production, 24h: 516 turns, 129 reports (0.25/turn) — and
// settlement recorded `ok` for rounds that delivered nothing. `ok` meant "the
// loop ended", not "the post did its job".
//
// Three-state judgement: only a SUCCESSFUL round can break a delivery contract,
// only a post that DECLARED it can break it, and a report that never completed
// (e.g. rejected by the flood gate) counts as not delivered.
//
// Run: node --test scripts/test-report-contract.mjs

import { test } from "node:test";
import assert from "node:assert/strict";

const { declaresReportContract, isMissingReport } = await import("../server/report-contract.js");

test("人设声明识别：模板里的两种措辞都命中", () => {
  // 真实模板原文片段（policy scout / ob scout）
  assert.equal(declaresReportContract("【输出契约】收尾必 report_status（槽位 items_found/top_story）"), true);
  assert.equal(declaresReportContract("每轮结束必须调用 report_status 交结论"), true);
  // 未声明的那一个（柏讯内容：只在被委派时起回合）
  assert.equal(declaresReportContract("你是柏讯内容舰队的内容岗。只在被巡线岗委派时起回合。"), false);
  assert.equal(declaresReportContract(""), false);
  assert.equal(declaresReportContract(null), false);
});

test("三态判据：只有成功回合才可能违约", () => {
  const req = "required";
  assert.equal(isMissingReport({ status: "ok", reportContract: req, reported: false }), true, "声明必交、跑完了、没交 → 违约");
  assert.equal(isMissingReport({ status: "ok", reportContract: req, reported: true }), false, "交了就不违约");
  assert.equal(isMissingReport({ status: "failed", reportContract: req, reported: false }), false, "失败回合没机会交");
  assert.equal(isMissingReport({ status: "interrupted", reportContract: req, reported: false }), false, "中断同理");
  assert.equal(isMissingReport({ status: "skipped", reportContract: req, reported: false }), false, "未执行同理");
  assert.equal(isMissingReport({ status: "ok", reportContract: null, reported: false }), false, "没声明契约的岗位不判（如柏讯内容）");
});

test("结算：声明必交而未交 → ok + detail.missingReport（status 不动）", async () => {
  const { shapeTurnOutcome } = await import("../server/fleet-events.js");
  const shaped = shapeTurnOutcome(
    { ok: true, usage: { input: 5000, output: 900 }, text: "扫完了，无命中", toolBlocks: [{ kind: "tool", name: "search_info", result: "0" }], reported: false },
    { reportContract: "required" },
  );
  assert.equal(shaped.status, "ok", "回合确实跑完了：status 不动，通过率不变");
  assert.equal(shaped.detail?.missingReport, true);
  assert.equal(shaped.detail?.reportContract, "required");

  const delivered = shapeTurnOutcome(
    { ok: true, usage: { input: 5000, output: 900 }, text: "结论", toolBlocks: [{ kind: "tool", name: "mcp__fleet__report_status", result: "ok" }], reported: true },
    { reportContract: "required" },
  );
  assert.equal(delivered.detail?.missingReport, undefined, "交了就不标");

  const noContract = shapeTurnOutcome(
    { ok: true, usage: { input: 5000, output: 900 }, text: "产物已建", toolBlocks: [{ kind: "tool", name: "wire_artifact_doc_create", result: "ok" }] },
    {},
  );
  assert.equal(noContract.detail?.missingReport, undefined, "没声明契约的岗位不判（柏讯内容）");

  const failed = shapeTurnOutcome({ ok: false, error: "503" }, { reportContract: "required" });
  assert.equal(failed.detail?.missingReport, undefined, "失败回合没机会交");
});

test("契约解析：只读一次人设，按 preset 记忆化；读不到 = 不判", async () => {
  const { reportContractFor, clearReportContractCache } = await import("../server/report-contract.js");
  clearReportContractCache();
  let calls = 0;
  const resolver = async (id) => {
    calls++;
    if (id === "boom") throw new Error("catalog down");
    return id === "must" ? { agent: { persona: "【输出契约】收尾必 report_status" } } : { agent: { persona: "只在被委派时起回合" } };
  };
  assert.equal(await reportContractFor("must", resolver), "required");
  assert.equal(await reportContractFor("must", resolver), "required", "第二次走缓存");
  assert.equal(calls, 1, "同 preset 不重复读人设");
  assert.equal(await reportContractFor("free", resolver), null, "没声明的岗位 = 无契约");
  assert.equal(await reportContractFor("boom", resolver), null, "人设读不到 → degrade open，不判违约");
  assert.equal(await reportContractFor(null, resolver), null);
});
