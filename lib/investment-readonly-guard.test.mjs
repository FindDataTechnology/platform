// product-blueprints/investment-research.yaml us-inv-readonly-write-guard
// lib/investment-readonly-guard —— 只读查询/告警读取放行、写入被挡下并要求单独授权。
import test from "node:test";
import assert from "node:assert/strict";
import {
  DAAS_READ_ONLY_TOOLS,
  DENIAL_SCHEMA,
  SCHEMA,
  WRITE_REQUIRES_AUTHORIZATION,
  WRITE_REQUIRES_AUTHORIZATION_MESSAGE,
  classifyTool,
  createReadOnlyGuard,
  normalizeGrant,
  sameSubscriptionState,
  snapshotSubscriptionState,
} from "./investment-readonly-guard.js";
import { createReadonlySubscriptionService } from "./investment-readonly-subscriptions.js";

const T0 = Date.parse("2026-12-29T12:00:00.000Z");
const SERIES = { indicator: "000001_close", source: "astock" };
const READ_GRANT = { scope: "read" };
const WRITE_GRANT = { scope: "write", write_authorized: true, authorization_id: "authz-test-1" };

function makeService() {
  const ledger = [];
  const deliveries = [];
  let n = 0;
  const service = createReadonlySubscriptionService({
    now: () => T0,
    newId: (prefix) => `${prefix}_${++n}`,
    recordAlert: async (message) => {
      ledger.push(message);
      return { ok: true, messageId: `msg-${message.id}`, created: true, occurrences: 1 };
    },
    deliver: async (message, channels) => {
      deliveries.push({ message, channels });
      return {
        overallSuccess: true,
        results: channels.map((channelId) => ({ success: true, channelId, messageId: message.id, persisted: true })),
      };
    },
  });
  return { service, ledger, deliveries };
}

test("classifyTool：annotations readOnlyHint 优先；已知只读工具兜底；写/未知/destructive fail-closed", () => {
  assert.equal(DAAS_READ_ONLY_TOOLS.includes("alerts_list_series"), true);
  assert.deepEqual(classifyTool("alerts_list_series"), {
    tool: "alerts_list_series",
    risk: "read",
    read_only: true,
    reason: "known_read_only_tool",
  });
  assert.equal(classifyTool("some_read_tool", { annotations: { readOnlyHint: true, destructiveHint: false } }).risk, "read");
  assert.equal(classifyTool("alerts_create_alert_rule").risk, "write");
  assert.equal(classifyTool("alerts_subscribe").risk, "write");
  assert.equal(classifyTool("alerts_delete_alert_rule").risk, "write");
  assert.equal(classifyTool("dashboard_query_table", { annotations: { readOnlyHint: false } }).risk, "write");
  assert.equal(classifyTool("some_destructive", { annotations: { readOnlyHint: true, destructiveHint: true } }).risk, "write");
  const unknown = classifyTool("daas_mystery_tool");
  assert.equal(unknown.risk, "write");
  assert.equal(unknown.reason, "unknown_tool_fail_closed");
  assert.equal(classifyTool("").risk, "write");
});

test("normalizeGrant：缺省只读；只有显式写授权才放写", () => {
  assert.deepEqual(normalizeGrant(undefined), {
    scope: "read",
    write_authorized: false,
    default: true,
    authorization_id: null,
  });
  assert.equal(normalizeGrant({ scope: "read" }).write_authorized, false);
  assert.equal(normalizeGrant({ scope: "wat" }).scope, "read");
  assert.equal(normalizeGrant("write").scope, "read");
  assert.equal(normalizeGrant(WRITE_GRANT).write_authorized, true);
  assert.equal(normalizeGrant(WRITE_GRANT).authorization_id, "authz-test-1");
  assert.equal(normalizeGrant({ write_authorized: true }).write_authorized, true);
});

test("callTool：只读工具放行并透传结果，标记无写入副作用", async () => {
  const guard = createReadOnlyGuard({ now: () => T0 });
  const calls = [];
  const res = await guard.callTool({
    tool: "alerts_list_series",
    arguments: {},
    grant: READ_GRANT,
    invoke: async (tool, args) => {
      calls.push({ tool, args });
      return { series: [{ indicator: "000001_close", source: "astock", latest_date: "2026-11-18" }] };
    },
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { tool: "alerts_list_series", args: {} });
  assert.equal(res.ok, true);
  assert.equal(res.schema, SCHEMA);
  assert.equal(res.scope, "read");
  assert.equal(res.read_only, true);
  assert.equal(res.write_side_effects, false);
  assert.equal(res.executed, true);
  assert.equal(res.upstream_called, true);
  assert.equal(res.result.series.length, 1);
  assert.equal(guard.denialCount(), 0);
});

test("callTool：只读凭证调写工具被挡下，不调用 invoke，拒绝回执带错误码/响应文本/日期", async () => {
  const guard = createReadOnlyGuard({ now: () => T0 });
  let invoked = 0;
  const res = await guard.callTool({
    tool: "alerts_create_alert_rule",
    arguments: { name: "demo-rule" },
    grant: READ_GRANT,
    invoke: async () => {
      invoked += 1;
      return { ok: true };
    },
  });
  assert.equal(invoked, 0, "写工具不得触达上游");
  assert.equal(res.ok, false);
  assert.equal(res.status, 403);
  assert.equal(res.error.code, WRITE_REQUIRES_AUTHORIZATION);
  assert.match(res.error.message, /写入需要单独授权/);
  assert.equal(res.executed, false);
  assert.equal(res.upstream_called, false);
  assert.equal(res.write_side_effects, false);

  const denial = res.denial;
  assert.equal(denial.schema, DENIAL_SCHEMA);
  assert.equal(denial.receipt_date, "2026-12-29");
  assert.equal(denial.denied_at, new Date(T0).toISOString());
  assert.equal(denial.kind, "tool");
  assert.equal(denial.tool, "alerts_create_alert_rule");
  assert.equal(denial.credential_scope, "read");
  assert.equal(denial.error.code, WRITE_REQUIRES_AUTHORIZATION);
  assert.match(denial.error.message, /写入需要单独授权/);
  assert.equal(denial.response_text, JSON.stringify({ ok: false, schema: SCHEMA, error: res.error }));
  assert.match(denial.response_text, /WRITE_REQUIRES_AUTHORIZATION/);
  assert.match(denial.response_text, /写入需要单独授权/);
  assert.equal(denial.executed, false);
  assert.equal(denial.upstream_called, false);
  assert.equal(denial.side_effects.wrote, false);

  // 未知工具同样 fail-closed，不放行。
  const unknown = await guard.callTool({ tool: "daas_mystery_tool", grant: READ_GRANT, invoke: async () => ({}) });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error.code, WRITE_REQUIRES_AUTHORIZATION);
  assert.equal(guard.denialCount(), 2);
});

test("callTool：单独写授权才执行写工具；缺执行器回 503", async () => {
  const guard = createReadOnlyGuard({ now: () => T0 });
  const calls = [];
  const ok = await guard.callTool({
    tool: "alerts_create_alert_rule",
    arguments: { name: "rule-1" },
    grant: WRITE_GRANT,
    invoke: async (tool, args) => {
      calls.push({ tool, args });
      return { rule_id: "rule_1" };
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(ok.ok, true);
  assert.equal(ok.scope, "write");
  assert.equal(ok.write_authorized, true);
  assert.equal(ok.authorization_id, "authz-test-1");
  assert.equal(ok.write_side_effects, true);
  assert.equal(ok.result.rule_id, "rule_1");

  const noInvoker = await guard.callTool({ tool: "alerts_list_series", grant: READ_GRANT });
  assert.equal(noInvoker.ok, false);
  assert.equal(noInvoker.status, 503);
  assert.equal(noInvoker.error.code, "TOOL_INVOKER_UNAVAILABLE");
});

test("readSubscriptionStatus：只读读回告警状态，读前后状态一致、无写入副作用", async () => {
  const guard = createReadOnlyGuard({ now: () => T0 });
  const { service, ledger, deliveries } = makeService();
  const created = await guard.writeSubscription({
    service,
    action: "create",
    payload: { series: SERIES, rule: { type: "stale", max_age_days: 7 }, channels: ["inbox"] },
    grant: WRITE_GRANT,
  });
  assert.equal(created.ok, true);
  assert.equal(created.result.subscription_id, "sub_1");

  const before = snapshotSubscriptionState(service);
  const read = guard.readSubscriptionStatus({ service, query: { indicator: "000001_close" }, grant: READ_GRANT });
  assert.equal(read.ok, true);
  assert.equal(read.read_only, true);
  assert.equal(read.scope, "read");
  assert.equal(read.write_side_effects, false);
  assert.equal(read.state_unchanged, true);
  assert.equal(sameSubscriptionState(read.state_before, read.state_after), true);
  assert.deepEqual(read.state_after, before);
  assert.equal(read.result.ok, true);
  assert.equal(read.result.series[0].series_key, "astock:000001_close");
  assert.equal(read.result.series[0].alert_status, "normal");
  assert.deepEqual(read.result.series[0].subscription_ids, ["sub_1"]);
  assert.equal(ledger.length, 0, "读不触发账本写入");
  assert.equal(deliveries.length, 0, "读不触发投递");
  assert.equal(guard.denialCount(), 0);

  // 负例：若读接口偷改状态，write_side_effects 必须如实标 true、state_unchanged=false。
  let count = 0;
  const mutating = {
    status() {
      count += 1;
      return { ok: true };
    },
    list() {
      return { count, subscriptions: count ? [{ id: "sub_new", series_key: "a:b", status: "normal", trigger_count: 0 }] : [] };
    },
    deliveryLog() {
      return { count: 0, entries: [] };
    },
  };
  const detected = guard.readSubscriptionStatus({ service: mutating, grant: READ_GRANT });
  assert.equal(detected.ok, true);
  assert.equal(detected.state_unchanged, false);
  assert.equal(detected.write_side_effects, true);
});

test("writeSubscription：只读凭证发起新建/评估/重试均被拒绝且不调用服务；写授权才执行", async () => {
  const guard = createReadOnlyGuard({ now: () => T0 });
  const calls = [];
  const stub = {
    subscribe: async (p) => {
      calls.push(["subscribe", p]);
      return { ok: true, subscription_id: "sub_1" };
    },
    evaluate: async (p) => {
      calls.push(["evaluate", p]);
      return { ok: true, triggered: 0 };
    },
    retryDelivery: async (p) => {
      calls.push(["retry", p]);
      return { ok: true, retried: false };
    },
  };

  for (const action of ["create", "evaluate", "retry"]) {
    const denied = await guard.writeSubscription({
      service: stub,
      action,
      payload: { series: SERIES },
      grant: READ_GRANT,
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.status, 403);
    assert.equal(denied.error.code, WRITE_REQUIRES_AUTHORIZATION);
    assert.match(denied.error.message, /写入需要单独授权/);
    assert.equal(denied.denial.kind, "action");
    assert.equal(denied.denial.method, "POST");
    assert.equal(denied.denial.receipt_date, "2026-12-29");
    assert.equal(denied.executed, false);
  }
  assert.equal(calls.length, 0, "拒绝必须发生在服务调用之前");

  const allowed = await guard.writeSubscription({
    service: stub,
    action: "create",
    payload: { series: SERIES },
    grant: WRITE_GRANT,
  });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.scope, "write");
  assert.equal(allowed.write_authorized, true);
  assert.equal(allowed.authorization_id, "authz-test-1");
  assert.equal(allowed.result.subscription_id, "sub_1");
  assert.deepEqual(calls, [["subscribe", { series: SERIES }]]);

  const badAction = await guard.writeSubscription({ service: stub, action: "delete", grant: WRITE_GRANT });
  assert.equal(badAction.ok, false);
  assert.equal(badAction.status, 400);
  assert.equal(badAction.error.code, "INVALID_ACTION");

  const listed = guard.listDenials({ receipt_date: "2026-12-29" });
  assert.equal(listed.count, 3);
  assert.equal(listed.denials.every((d) => d.error.code === WRITE_REQUIRES_AUTHORIZATION), true);
  assert.equal(guard.listDenials({ kind: "tool" }).count, 0);
  assert.equal(guard.listDenials({ date: "2026-12-28" }).count, 0);
});

test("policy：默认只读、写入需单独授权、错误码与提示齐全", () => {
  const guard = createReadOnlyGuard({ now: () => T0 });
  const p = guard.policy();
  assert.equal(p.ok, true);
  assert.equal(p.schema, SCHEMA);
  assert.equal(p.default_scope, "read");
  assert.equal(p.write_requires_authorization, true);
  assert.equal(p.error_code, WRITE_REQUIRES_AUTHORIZATION);
  assert.equal(p.error_message, WRITE_REQUIRES_AUTHORIZATION_MESSAGE);
  assert.equal(p.http_status, 403);
  assert.equal(p.default_deny_unknown_tools, true);
  assert.ok(p.read_only_tools.includes("alerts_list_series"));
  assert.ok(p.protected_write_actions.includes("alert_subscription.create"));
});