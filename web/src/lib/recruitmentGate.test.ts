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
  failureRecovery,
  FAILURE_RECOVERY,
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

// spec「失败必须给出可执行的恢复动作」（design D10 十种）
test("failureRecovery covers all ten D10 failures with copy and a next step", () => {
  const codes = [
    "bridge_offline",
    "device_revoked",
    "tool_not_installed",
    "auth_required",
    "blocked_risk",
    "rate_limited",
    "lease_expired",
    "unknown",
    "needs_manual_review",
    "external_apply_not_supported",
  ];
  assert.deepEqual(Object.keys(FAILURE_RECOVERY).sort(), [...codes].sort());
  for (const code of codes) {
    const r = failureRecovery(code);
    assert.ok(r, `${code} must map to copy`);
    assert.equal(r.autoRetry, false, `${code} must not auto-retry`);
    assert.ok(r.label.trim().length > 0, `${code} label`);
    assert.ok(r.action.trim().length > 0, `${code} action`);
    // 十种失败都不是成功：文案不得冒充「已投递」。
    assert.ok(!r.label.includes("已投递"), `${code} must not claim submitted`);
  }
  // 恢复动作必须是可照做的具体命令/入口，不是空话。
  assert.match(failureRecovery("bridge_offline")?.action ?? "", /fd-recruitment-bridge run/);
  assert.match(failureRecovery("device_revoked")?.action ?? "", /fd-recruitment-bridge pair/);
  assert.match(failureRecovery("auth_required")?.action ?? "", /boss login/);
  assert.match(failureRecovery("blocked_risk")?.action ?? "", /boss clean --risk-lock/);
  assert.match(failureRecovery("unknown")?.action ?? "", /boss me --section deliver/);
  assert.match(failureRecovery("unknown")?.action ?? "", /get_saved_jobs\(stage="applied"\)/);
  // 未知码不编造恢复动作，交由页面显示原始错误码。
  assert.equal(failureRecovery("something_else"), null);
  assert.equal(failureRecovery(""), null);
  assert.equal(failureRecovery(null), null);
  assert.equal(failureRecovery(undefined), null);
});

test("failureRecovery states the no-bypass / no-resend guarantee (D10)", () => {
  assert.match(FAILURE_RECOVERY.blocked_risk?.label ?? "", /不会绕过/);
  assert.match(FAILURE_RECOVERY.unknown?.label ?? "", /不会自动重发/);
  for (const [code, { label, action }] of Object.entries(FAILURE_RECOVERY)) {
    assert.ok(!label.includes("已投递"), `${code} must not claim submitted`);
    assert.ok(!/自动通过|自动清锁|自动重试/.test(label + action), `${code} must not promise automation`);
  }
});

// §6.6 unknown 核对标记文案
test("verifyMarkedLabel returns null for unmarked, exact copy for both branches", () => {
  assert.equal(verifyMarkedLabel(null), null);
  assert.equal(verifyMarkedLabel(true), "已核对：已投递");
  assert.equal(verifyMarkedLabel(false), "已核对：未投递");
});