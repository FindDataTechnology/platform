#!/usr/bin/env node
// ── RBAC 规则层离线重放（P2 水准）────────────────────────────────────────────
//
// 与 Tide 评测 P2 同一套路：冻结一份代表语料，之后每次改动规则层都能重放
// 并对比期望，避免「改一条策略语义，别处悄悄退化」。纯函数、不碰 DB、不需要
// 起服务。
//
//   node scripts/rbac-replay.mjs build   # 重建语料 ~/.facet/rbac/replay-corpus.json
//   node scripts/rbac-replay.mjs run     # 跑一遍并写 replay-latest/history
//   node scripts/rbac-replay.mjs status  # 看最近一次结果
//
// 覆盖：默认档 / deny 优先 / shadow / 岗位收窄 / 四层交集 / 保存面校验 /
// 条件 allow/deny 与 fail-closed / 双视图与 MCP 条件投影 / 短期身份凭证。

import { mkdirSync, readFileSync, writeFileSync, appendFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { evaluate, validatePolicy } from "../lib/rbac-decision.js";
import { compileTeamRbac, evaluateTeamMemberCall, revokeTeamPermission } from "../lib/team-rbac.js";
import { mcpToolsForPrincipal, projectAgent } from "../lib/rbac-projection.js";
import { signIdentity, verifyIdentityToken } from "../lib/rbac-identity.js";

const SCHEMA = "rbac-replay/v1";
const SECRET = "rbac-replay-fixture-secret-0123456789";

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1] != null && !process.argv[i + 1].startsWith("--")) return process.argv[i + 1];
  return fallback;
}

const AGENT = { kind: "agent", id: "replay-bot", teamId: "team-r", roleId: "role-r" };
const policy = (over = {}) => ({
  id: "p",
  principal: { kind: "agent", id: "replay-bot" },
  resource: "api:packs/publish",
  actions: ["create"],
  effect: "allow",
  mode: "enforce",
  ...over,
});

export function buildCorpus() {
  const cases = [];
  const add = (id, kind, input, expected) => cases.push({ id, kind, input, expected });

  // ── 裁决基础 ──
  add("default-deny-agent", "evaluate", { principal: AGENT, action: "create", resource: "api:packs/publish", policies: [], defaultEffect: "deny" }, { decision: false, verdict: "default-deny" });
  add("default-allow-human", "evaluate", { principal: { kind: "user", id: "u@local" }, action: "create", resource: "api:packs/publish", policies: [], defaultEffect: "allow" }, { decision: true, verdict: "default-allow" });
  add("explicit-allow", "evaluate", { principal: AGENT, action: "create", resource: "api:packs/publish", policies: [policy()] }, { decision: true, verdict: "allow", policyId: "p" });
  add("deny-overrides-allow", "evaluate", { principal: AGENT, action: "create", resource: "api:packs/publish", policies: [policy(), policy({ id: "deny-1", effect: "deny" })] }, { decision: false, verdict: "deny", policyId: "deny-1" });
  add("shadow-deny-records-not-blocks", "evaluate", { principal: AGENT, action: "create", resource: "api:packs/publish", policies: [policy({ id: "shadow-1", effect: "deny", mode: "shadow" })] }, { decision: true, verdict: "deny", enforced: false, policyId: "shadow-1" });
  add("unknown-action-fail-closed", "evaluate", { principal: AGENT, action: "drop", resource: "api:packs/publish", policies: [policy()], defaultEffect: "allow" }, { decision: false, verdict: "deny", enforced: true });
  add("prefix-wildcard-resource", "evaluate", { principal: AGENT, action: "create", resource: "api:acp-chat/turn", policies: [policy({ id: "chat", resource: "api:acp-chat/*" })] }, { decision: true, verdict: "allow", policyId: "chat" });
  add("team-scope-requires-match", "evaluate", { principal: AGENT, action: "create", resource: "api:packs/publish", policies: [policy({ principal: { kind: "team", id: "other-team" } })] }, { decision: false, verdict: "default-deny" });
  add("role-scope-narrows-away", "evaluate", { principal: AGENT, action: "create", resource: "api:packs/publish", policies: [policy({ id: "team-allow", principal: { kind: "team", id: "team-r" } }), policy({ id: "role-r:role-r", principal: { kind: "role", id: "role-r", teamId: "team-r" }, resource: "api:packs/*", actions: ["read"] })] }, { decision: false, verdict: "deny", policyId: "role-r:role-r" });
  add("role-scope-allows-covered", "evaluate", { principal: AGENT, action: "read", resource: "api:packs/publish", policies: [policy({ id: "team-allow", principal: { kind: "team", id: "team-r" }, actions: ["read", "create"] }), policy({ id: "role-r:role-r", principal: { kind: "role", id: "role-r", teamId: "team-r" }, resource: "api:packs/*", actions: ["read"] })] }, { decision: true, verdict: "allow", policyId: "team-allow" });

  // ── 条件 ──
  const condAllow = policy({
    id: "small-invoice",
    resource: "tool:fd-erp-ledger-mcp.post_event",
    actions: ["call"],
    conditions: { all: [{ field: "args.amount", op: "lte", value: 1000 }, { field: "env.tenant", op: "eq", value: "acme" }] },
  });
  const condCtx = (amount, tenant = "acme") => ({ args: { amount }, env: { tenant }, principal: AGENT, resource: {}, meta: {} });
  add("condition-allow-satisfied", "evaluate", { principal: AGENT, action: "call", resource: "tool:fd-erp-ledger-mcp.post_event", policies: [condAllow], defaultEffect: "deny", context: condCtx(999) }, { decision: true, verdict: "allow", policyId: "small-invoice" });
  add("condition-allow-too-large", "evaluate", { principal: AGENT, action: "call", resource: "tool:fd-erp-ledger-mcp.post_event", policies: [condAllow], defaultEffect: "deny", context: condCtx(1001) }, { decision: false, verdict: "default-deny" });
  add("condition-allow-wrong-tenant", "evaluate", { principal: AGENT, action: "call", resource: "tool:fd-erp-ledger-mcp.post_event", policies: [condAllow], defaultEffect: "deny", context: condCtx(10, "beta") }, { decision: false, verdict: "default-deny" });
  add("condition-allow-missing-context", "evaluate", { principal: AGENT, action: "call", resource: "tool:fd-erp-ledger-mcp.post_event", policies: [condAllow], defaultEffect: "deny", context: null }, { decision: false, verdict: "default-deny" });
  add("condition-deny-invalid-fail-closed", "evaluate", { principal: AGENT, action: "create", resource: "api:packs/publish", policies: [policy({ id: "bad-deny", effect: "deny", conditions: { field: "__proto__.x", op: "eq", value: 1 } })], defaultEffect: "allow" }, { decision: false, verdict: "deny", enforced: true, policyId: "bad-deny" });
  add("condition-any-not", "evaluate", { principal: AGENT, action: "create", resource: "api:packs/publish", policies: [policy({ id: "cond-boolean", conditions: { any: [{ field: "args.env", op: "eq", value: "prod" }, { not: { field: "args.dryRun", op: "eq", value: true } }] } })], context: { args: { env: "dev", dryRun: false }, env: {}, resource: {}, principal: AGENT, meta: {} } }, { decision: true, verdict: "allow" });
  add("condition-array-implicit-all", "evaluate", { principal: AGENT, action: "create", resource: "api:packs/publish", policies: [policy({ id: "cond-array", conditions: [{ field: "args.a", op: "gte", value: 1 }, { field: "args.b", op: "in", value: ["x", "y"] }] })], context: { args: { a: 1, b: "z" }, env: {}, resource: {}, principal: AGENT, meta: {} } }, { decision: false, verdict: "default-deny" });

  // ── 保存面 ──
  add("validate-valid-policy", "validate", { policy: condAllow }, { ok: true });
  add("validate-invalid-condition", "validate", { policy: policy({ conditions: { field: "args.x", op: "regex", value: ".*" } }) }, { ok: false, errorIncludes: "conditions 非法" });
  add("validate-unknown-action", "validate", { policy: policy({ actions: ["drop"] }) }, { ok: false, errorIncludes: "未知 action" });
  add("validate-bad-kind", "validate", { policy: policy({ principal: { kind: "anonymous", id: "x" } }) }, { ok: false, errorIncludes: "principal.kind 非法" });

  // ── 建队四层交集 ──
  add("team-intersection-narrows", "team", { params: { userPreferences: [{ action: "create", resource: "api:packs/publish" }], teamGrants: [{ action: "create", resource: "api:packs/*" }], roleDeclaration: [{ action: "create", resource: "api:packs/publish" }] } }, { ok: true, permissions: [{ action: "create", resource: "api:packs/publish" }] });
  add("team-unknown-fail-closed", "team", { params: { teamGrants: [{ action: "create", resource: "api:packs/publish", extra: true }] } }, { ok: false, errorIncludes: "待 agent-rbac 裁决" });
  add("team-condition-intersection", "team", { params: { teamGrants: [{ action: "call", resource: "tool:fd-erp-ledger-mcp.post_event", conditions: { field: "args.amount", op: "lte", value: 1000 } }], roleDeclaration: [{ action: "call", resource: "tool:fd-erp-ledger-mcp.post_event", conditions: { field: "env.tenant", op: "eq", value: "acme" } }] } }, { ok: true, permissions: [{ action: "call", resource: "tool:fd-erp-ledger-mcp.post_event", conditions: { all: [{ field: "args.amount", op: "lte", value: 1000 }, { field: "env.tenant", op: "eq", value: "acme" }] } }] });
  add("team-revoke-next-call-denied", "team-revoke", {}, { allowedBefore: true, allowedAfter: false });

  // ── 投影 / MCP ──
  add("projection-conditional-allow-visible", "project", { principal: AGENT, policies: [policy({ id: "cond-proj", resource: "tool:fd-erp-ledger-mcp.post_event", actions: ["call"], conditions: { field: "args.amount", op: "lte", value: 1000 } })], resource: "tool:fd-erp-ledger-mcp.post_event", action: "call" }, { visible: true, conditional: true, verdict: "conditional-allow" });
  add("projection-unconditional-deny-hidden", "project", { principal: AGENT, policies: [policy({ id: "deny-proj", resource: "tool:fd-erp-ledger-mcp.post_event", actions: ["call"], effect: "deny" })], resource: "tool:fd-erp-ledger-mcp.post_event", action: "call" }, { visible: false });
  add("mcp-tool-conditional-metadata", "mcp", { principal: AGENT, policies: [policy({ id: "cond-mcp", resource: "tool:fd-erp-ledger-mcp.post_event", actions: ["call"], conditions: { field: "args.amount", op: "lte", value: 1000 } })], resource: "tool:fd-erp-ledger-mcp.post_event" }, { visible: true, conditional: true, hasConditions: true });

  // ── 短期身份凭证 ──
  const now = 1_800_000_000_000;
  const token = signIdentity(AGENT, { secret: SECRET, ttlSec: 300, now, audience: "facet" });
  add("identity-roundtrip", "identity", { token, now: now + 1000, expectedAudience: "facet" }, { ok: true, principal: AGENT });
  add("identity-expired-rejected", "identity", { token, now: now + 301_000, expectedAudience: "facet" }, { ok: false, code: "EXPIRED" });
  add("identity-bad-audience-rejected", "identity", { token, now: now + 1000, expectedAudience: "other" }, { ok: false, code: "BAD_AUDIENCE" });

  return { schema: SCHEMA, builtAt: new Date().toISOString(), cases };
}

function evaluateCase(c) {
  const i = c.input ?? {};
  switch (c.kind) {
    case "evaluate": {
      const r = evaluate({
        principal: i.principal,
        action: i.action,
        resource: i.resource,
        policies: i.policies,
        defaultEffect: i.defaultEffect ?? "deny",
        context: i.context ?? null,
      });
      return { decision: r.decision, verdict: r.verdict, enforced: r.enforced, policyId: r.policyId, mode: r.mode };
    }
    case "validate": {
      const r = validatePolicy(i.policy);
      return { ok: r.ok, errorIncludes: (r.errors ?? []).join(" | ") };
    }
    case "team": {
      const r = compileTeamRbac(i.params ?? {});
      if (!r.ok) return { ok: false, errorIncludes: r.error ?? "" };
      return { ok: true, permissions: r.permissions };
    }
    case "team-revoke": {
      const memberRbac = {
        restricted: true,
        permissions: [{ action: "create", resource: "api:packs/publish" }],
      };
      const principal = { kind: "agent", id: "m1", teamId: "t1", roleId: "r1" };
      const before = evaluateTeamMemberCall({ principal, memberRbac, action: "create", resource: "api:packs/publish", channel: "team-rbac-api" });
      const revoked = revokeTeamPermission(memberRbac, { action: "create", resource: "api:packs/publish" });
      const after = evaluateTeamMemberCall({ principal, memberRbac: revoked, action: "create", resource: "api:packs/publish", channel: "team-rbac-api" });
      return { allowedBefore: before.decision === true || before.allowed === true, allowedAfter: after.decision === true || after.allowed === true };
    }
    case "project": {
      const agent = projectAgent({ principal: i.principal, policies: i.policies });
      const res = agent.resources.find((r) => r.resource === i.resource);
      const act = res?.actions.find((a) => a.action === i.action);
      return { visible: Boolean(act), conditional: Boolean(act?.conditional), verdict: act?.verdict ?? null };
    }
    case "mcp": {
      const tools = mcpToolsForPrincipal({ principal: i.principal, policies: i.policies, serverName: "erp" });
      const hit = tools.find((t) => t["x-rbac-resource"] === i.resource);
      return { visible: Boolean(hit), conditional: hit?.["x-rbac-conditional"] === true, hasConditions: Boolean(hit?.["x-rbac-conditions"]) };
    }
    case "identity": {
      const r = verifyIdentityToken(i.token, { secret: SECRET, now: i.now, expectedAudience: i.expectedAudience ?? null });
      return r.ok ? { ok: true, principal: r.principal } : { ok: false, code: r.code };
    }
    default:
      throw new Error(`未知 case.kind: ${c.kind}`);
  }
}

function mismatch(expected, actual) {
  for (const [k, want] of Object.entries(expected ?? {})) {
    if (k === "errorIncludes") {
      if (!String(actual.errorIncludes ?? "").includes(String(want))) return { key: k, want, got: actual.errorIncludes };
      continue;
    }
    const got = actual[k];
    const ok = JSON.stringify(got) === JSON.stringify(want);
    if (!ok) return { key: k, want, got };
  }
  return null;
}

export function runCorpus(corpus) {
  const results = [];
  for (const c of corpus.cases) {
    let actual;
    try {
      actual = evaluateCase(c);
    } catch (e) {
      results.push({ id: c.id, ok: false, error: `evaluator threw: ${e.message}` });
      continue;
    }
    const diff = mismatch(c.expected, actual);
    results.push(diff ? { id: c.id, ok: false, expected: c.expected, actual, diff } : { id: c.id, ok: true });
  }
  const passed = results.filter((r) => r.ok).length;
  return {
    schema: SCHEMA,
    at: new Date().toISOString(),
    total: results.length,
    passed,
    failed: results.length - passed,
    pass_rate: results.length ? Math.round((passed / results.length) * 1000) / 10 : 0,
    duration_ms: 0,
    results,
  };
}

function dir() {
  return arg("dir") || join(homedir(), ".facet", "rbac");
}

function build() {
  const d = dir();
  mkdirSync(d, { recursive: true });
  const corpus = buildCorpus();
  const file = join(d, "replay-corpus.json");
  writeFileSync(file, JSON.stringify(corpus, null, 2));
  console.log(`RBAC replay corpus: ${corpus.cases.length} cases -> ${file}`);
  return corpus;
}

function run() {
  const d = dir();
  const file = join(d, "replay-corpus.json");
  if (!existsSync(file)) build();
  const corpus = JSON.parse(readFileSync(file, "utf8"));
  const t0 = Date.now();
  const summary = runCorpus(corpus);
  summary.duration_ms = Date.now() - t0;
  summary.corpusBuiltAt = corpus.builtAt;
  mkdirSync(d, { recursive: true });
  writeFileSync(join(d, "replay-latest.json"), JSON.stringify(summary, null, 2));
  appendFileSync(join(d, "replay-history.jsonl"), `${JSON.stringify({ at: Date.now(), corpus_built_at: corpus.builtAt, passed: summary.passed, total: summary.total, pass_rate: summary.pass_rate, duration_ms: summary.duration_ms })}\n`);
  for (const r of summary.results) {
    if (!r.ok) console.error(`FAIL ${r.id}: ${r.error || JSON.stringify(r.diff)}`);
  }
  console.log(`${summary.failed === 0 ? "RBAC_REPLAY_OK" : "RBAC_REPLAY_FAIL"} ${summary.passed}/${summary.total} passed (${summary.pass_rate}%) in ${summary.duration_ms}ms`);
  process.exitCode = summary.failed === 0 ? 0 : 1;
}

function status() {
  const file = join(dir(), "replay-latest.json");
  if (!existsSync(file)) {
    console.log("no replay-latest.json yet; run `node scripts/rbac-replay.mjs run`");
    process.exitCode = 1;
    return;
  }
  const s = JSON.parse(readFileSync(file, "utf8"));
  console.log(JSON.stringify({ at: s.at, total: s.total, passed: s.passed, failed: s.failed, pass_rate: s.pass_rate, failedIds: (s.results ?? []).filter((r) => !r.ok).map((r) => r.id) }, null, 2));
  process.exitCode = s.failed === 0 ? 0 : 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const cmd = process.argv[2] || "run";
  if (cmd === "build") build();
  else if (cmd === "run") run();
  else if (cmd === "status") status();
  else {
    console.error("usage: rbac-replay.mjs <build|run|status> [--dir <dir>]");
    process.exitCode = 2;
  }
}