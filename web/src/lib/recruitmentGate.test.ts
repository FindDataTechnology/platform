import test from "node:test";
import assert from "node:assert/strict";
import {
  canShowApplyButton,
  applyButtonDisabledReason,
  applyButtonSnapshot,
  assertRiskCopy,
  RISK_DISCLOSURE,
  FORBIDDEN_COPY,
  maskAnswerValue,
  resultView,
  deviceOnlineAt,
  verifyMarkedLabel,
} from "./recruitmentGate.ts";

test("canShowApplyButton requires all three gates", () => {
  assert.equal(canShowApplyButton({ deviceOnline: true, writeEnabled: true, sourceEnabled: true }), true);
  assert.equal(canShowApplyButton({ deviceOnline: true, writeEnabled: true, sourceEnabled: false }), false);
  assert.equal(canShowApplyButton({ deviceOnline: true, writeEnabled: false, sourceEnabled: true }), false);
  assert.equal(canShowApplyButton({ deviceOnline: false, writeEnabled: true, sourceEnabled: true }), false);
  assert.equal(canShowApplyButton({ deviceOnline: false, writeEnabled: false, sourceEnabled: false }), false);
});

test("applyButtonSnapshot is a stable four-state discriminator (7.1)", () => {
  assert.equal(applyButtonSnapshot({ deviceOnline: true, writeEnabled: true, sourceEnabled: true }), "show");
  assert.equal(applyButtonSnapshot({ deviceOnline: false, writeEnabled: true, sourceEnabled: true }), "offline");
  assert.equal(applyButtonSnapshot({ deviceOnline: true, writeEnabled: false, sourceEnabled: true }), "write_disabled");
  assert.equal(applyButtonSnapshot({ deviceOnline: true, writeEnabled: true, sourceEnabled: false }), "source_disabled");
});

test("offline surfaces the startup command, other hidden states do not (7.1)", () => {
  assert.deepEqual(applyButtonDisabledReason({ deviceOnline: false, writeEnabled: true, sourceEnabled: true }), {
    reason: "offline",
    showStartupCommand: true,
  });
  assert.deepEqual(applyButtonDisabledReason({ deviceOnline: true, writeEnabled: false, sourceEnabled: true }), {
    reason: "write_disabled",
    showStartupCommand: false,
  });
  assert.deepEqual(applyButtonDisabledReason({ deviceOnline: true, writeEnabled: true, sourceEnabled: false }), {
    reason: "source_disabled",
    showStartupCommand: false,
  });
});

test("risk disclosure is present exactly once and forbids official/bulk copy (7.4)", () => {
  const html = `<div>${RISK_DISCLOSURE}</div>`;
  assert.equal(assertRiskCopy(html), null);
  assert.equal(assertRiskCopy("<div>已投递</div>"), "missing-risk-disclosure");
  for (const w of FORBIDDEN_COPY) {
    assert.ok(assertRiskCopy(`<div>${RISK_DISCLOSURE}${w}</div>`)?.startsWith("forbidden-copy:"));
  }
});

test("maskAnswerValue redacts phone and email but keeps Chinese labels", () => {
  assert.equal(maskAnswerValue("13812345678"), "138****5678");
  assert.equal(maskAnswerValue("alice@example.com"), "al***@example.com");
  assert.equal(maskAnswerValue("本科"), "本科");
  assert.equal(maskAnswerValue("3"), "3");
});

test("resultView maps five outcomes, only unknown carries a verify command (7.3)", () => {
  assert.deepEqual(resultView("submitted"), { label: "已投递", tone: "success" });
  assert.deepEqual(resultView("already_applied"), { label: "已投过", tone: "muted" });
  const unknown = resultView("unknown");
  assert.equal(unknown.label, "结果未知，请到 BOSS/领英核对");
  assert.match(unknown.verifyCommand ?? "", /boss me --section deliver/);
  assert.deepEqual(resultView("blocked"), { label: "被平台阻断", tone: "danger" });
  assert.deepEqual(resultView("failed"), { label: "失败", tone: "danger" });
  assert.deepEqual(resultView("whatever"), { label: "失败", tone: "danger" });
});

test("deviceOnlineAt treats heartbeat older than 10 minutes as offline (7.5)", () => {
  const now = Date.now();
  assert.equal(deviceOnlineAt(now - 60_000, now), true);
  assert.equal(deviceOnlineAt(now - 10 * 60 * 1000 - 1, now), false);
  assert.equal(deviceOnlineAt(null, now), false);
});

// §6.6 unknown 核对标记文案
test("verifyMarkedLabel returns null for unmarked, exact copy for both branches", () => {
  assert.equal(verifyMarkedLabel(null), null);
  assert.equal(verifyMarkedLabel(true), "已核对：已投递");
  assert.equal(verifyMarkedLabel(false), "已核对：未投递");
});