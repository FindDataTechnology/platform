#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario; needs local PostgreSQL (FACET_PG_URI)
// us-rbac-live-revocation-audit 故事场景判据（openspec: agent-rbac-live-revocation-audit-evidence）。
//
// 真跑：真 PostgreSQL（独立临时 schema，跑完 DROP）+ 真 Express + loopback HTTP 请求。
// 不 mock store、不 mock 鉴权：注册的是 facet 线上同一套 registerRbacRoutes + rbacMiddleware +
// createRbacStore，只是库落在临时 schema 里，不碰 facet 正式表。
//
//   A1  已授权的 agent S 用同一张签名凭证（x-rbac-identity）成功调一次 POST /api/packs
//       → 撤销策略（DELETE /api/rbac/policies/:id）→ 同一张凭证、不重新登录，再调一次
//       → 下一请求即 403 RBAC_DENIED（default-deny）；
//       按主体过滤读决策记录，能看到 revoke 前后两条相反判定（allow → default-deny），按时间倒序。
//   A2  决策记录面按主体 S 过滤 → 只返回 S 的 allow/deny 条目（资源/动作/时间/reason 齐全），
//       不混入别的主体；`agent:S` 前缀写法同样命中；since/until 时间窗可检索（非法时间 400）；
//       无记录的主体 / 空表 → 空数组（不伪造条目）。
//
// 用法：node scripts/test-rbac-live-revocation-audit.mjs --story us-rbac-live-revocation-audit --scenario A1|A2
//       node scripts/test-rbac-live-revocation-audit.mjs --all
// 退出码：0=pass｜1=fail（具名）｜2=用法/未知场景

import { randomBytes, randomUUID } from "node:crypto";
import express from "express";
import pg from "pg";
import { createRbacStore, registerRbacRoutes, rbacMiddleware } from "../facet/rbac-routes.js";
import { signIdentity } from "../lib/rbac-identity.js";

const STORY = "us-rbac-live-revocation-audit";
const SCENARIOS = ["A1", "A2"];

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : null;
}

const ALL = process.argv.includes("--all");
const STORY_ARG = argValue("--story");
const SCENARIO_ARG = argValue("--scenario");

if (!ALL) {
  if (STORY_ARG !== STORY || !SCENARIOS.includes(SCENARIO_ARG)) {
    console.error(
      `usage: node scripts/test-rbac-live-revocation-audit.mjs --story ${STORY} --scenario ${SCENARIOS.join("|")} | --all`,
    );
    process.exit(2);
  }
} else if (STORY_ARG && STORY_ARG !== STORY) {
  console.error(`unknown story: ${STORY_ARG}`);
  process.exit(2);
}

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}

/** 决定真 PG 连接串：显式 URI 优先，否则用本机 TIDE_PG_* 组装（与仓库其他本地探针一致）。 */
function resolvePgUrl() {
  const explicit = process.env.FACET_PG_URI || process.env.RBAC_AUDIT_PG_URI || "";
  if (explicit) return explicit;
  const host = process.env.TIDE_PG_HOST || "";
  const user = process.env.TIDE_PG_USER || "";
  const database = process.env.TIDE_PG_DATABASE || "";
  if (!host || !user || !database) return "";
  const port = process.env.TIDE_PG_PORT || "5432";
  return `postgresql://${encodeURIComponent(user)}@${host}:${port}/${encodeURIComponent(database)}`;
}

/**
 * 起一套「真 PG + 真 HTTP」的 facet RBAC 栈：
 *   schema `<临时>` → createRbacStore → registerRbacRoutes → rbacMiddleware → 一个真业务处理器：
 *   POST /api/packs（规范资源 api:packs/publish，动作 create）。
 * 用完必清：关服务、DROP SCHEMA、断开连接。
 */
async function withRbacStack(fn) {
  const pgUrl = resolvePgUrl();
  if (!pgUrl) {
    throw new Error("未配置 FACET_PG_URI（或 TIDE_PG_HOST/USER/DATABASE）：A1/A2 需要真 PostgreSQL（临时 schema）");
  }

  const schema = `rbac_live_audit_${process.pid}_${randomUUID().slice(0, 8)}`;
  const client = new pg.Client({ connectionString: pgUrl });
  await client.connect();
  await client.query(`CREATE SCHEMA ${schema}`);
  await client.query(`SET search_path TO ${schema}`);

  const store = createRbacStore({
    query: (sql, params) => client.query(sql, params),
    defaultEffect: "deny",
  });
  const human = { email: "owner@local" };
  const app = express();
  app.use(express.json());
  registerRbacRoutes(app, { resolveUser: () => human, store });
  app.use(rbacMiddleware({ resolveUser: () => human, store, channel: "facet-api" }));
  // 真业务处理器：只有过了闸才可能到达；body 里的 reached 就是「摸到 handler」的证据。
  app.post("/api/packs", (_req, res) => res.json({ ok: true, reached: "packs-handler" }));

  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  const call = async (method, path, { headers = {}, body } = {}) => {
    const h = { ...headers };
    if (body !== undefined) h["content-type"] = "application/json";
    const r = await fetch(base + path, {
      method,
      headers: h,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await r.text();
    let json = {};
    try {
      json = text ? JSON.parse(text) : {};
    } catch {
      json = { raw: text.slice(0, 300) };
    }
    return { status: r.status, body: json, text, headers: r.headers };
  };

  try {
    return await fn({ base, call, store, client, schema });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => {});
    await client.end().catch(() => {});
  }
}

/** 决策记录是旁路落库（中间件不 await），轮询等它写进 PG，最多等 3s。 */
async function waitDecisions(call, query, wantCount, timeoutMs = 3000) {
  const started = Date.now();
  let last = null;
  while (Date.now() - started < timeoutMs) {
    const r = await call("GET", `/api/rbac/decisions?${query}&limit=200`);
    if (r.status === 200 && Array.isArray(r.body.decisions)) {
      last = r.body.decisions;
      if (last.length >= wantCount) return last;
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  return last ?? [];
}

const signAgent = (id) =>
  signIdentity({ kind: "agent", id }, { secret: process.env.RBAC_IDENTITY_SECRET, ttlSec: 600 });

const decisionShapeOk = (row) =>
  typeof row.at === "string" &&
  !Number.isNaN(Date.parse(row.at)) &&
  typeof row.action === "string" &&
  row.action.length > 0 &&
  typeof row.resource === "string" &&
  row.resource.length > 0 &&
  typeof row.reason === "string" &&
  row.reason.length > 0 &&
  typeof row.verdict === "string" &&
  typeof row.decision === "boolean" &&
  "requestId" in row;

// ── A1：撤销后下一请求即被拒（同一张凭证，不重新登录）+ 决策出现相反两条 ────────
async function scenarioA1() {
  return withRbacStack(async ({ call }) => {
    const seed = randomUUID().slice(0, 8);
    const S = `agent-audit-${seed}`;
    const policyId = `pol-audit-${seed}`;
    const token = signAgent(S); // 签一次，全程用同一张票 —— 撤销不换票、不重登
    const agentHeaders = { "x-rbac-identity": token };

    // 0) 起点：空表 → 决策面是空态（没有任何伪造条目）
    const empty = await call("GET", `/api/rbac/decisions?principal=${encodeURIComponent(S)}`);
    assert(empty.status === 200, `空态读取 status=${empty.status}`);
    assert(
      empty.body.count === 0 && Array.isArray(empty.body.decisions) && empty.body.decisions.length === 0,
      `空表不是空数组：${empty.text.slice(0, 200)}`,
    );

    // 1) 授权：owner 会话给 S 建一条 enforce allow（资源 api:packs/publish，动作 create）
    const created = await call("POST", "/api/rbac/policies", {
      body: {
        id: policyId,
        principal: { kind: "agent", id: S },
        resource: "api:packs/publish",
        actions: ["create"],
        effect: "allow",
        mode: "enforce",
      },
    });
    assert(created.status === 201, `建策略 status=${created.status} ${created.text.slice(0, 200)}`);

    // 2) 授权后第一次调用：同一张签名票 → 200 摸到业务处理器
    const before = await call("POST", "/api/packs", { headers: agentHeaders, body: {} });
    assert(before.status === 200, `授权后调用应放行，实得 status=${before.status} ${before.text.slice(0, 200)}`);
    assert(before.body.reached === "packs-handler", `没摸到 handler：${before.text.slice(0, 200)}`);
    assert(before.headers.get("x-rbac-verdict") === "allow", `x-rbac-verdict=${before.headers.get("x-rbac-verdict")}`);

    // 3) 撤销：软撤销，策略行仍在（revokedAt 有值）
    const revoked = await call("DELETE", `/api/rbac/policies/${encodeURIComponent(policyId)}`);
    assert(revoked.status === 200, `撤销 status=${revoked.status} ${revoked.text.slice(0, 200)}`);
    assert(
      typeof revoked.body.policy?.revokedAt === "string" && revoked.body.policy.revokedAt.length > 0,
      "撤销响应缺 revokedAt",
    );

    // 4) 同一张票再调一次（没重签、没重登）→ 下一请求即被拒：403 RBAC_DENIED / default-deny
    const after = await call("POST", "/api/packs", { headers: agentHeaders, body: {} });
    assert(after.status === 403, `撤销后下一请求应 403，实得 ${after.status} ${after.text.slice(0, 200)}`);
    assert(after.body.code === "RBAC_DENIED", `code=${after.body.code}`);
    assert(after.body.verdict === "default-deny", `verdict=${after.body.verdict}`);
    assert(after.body.policyId === null, `policyId=${after.body.policyId}`);
    assert(after.body.reached === undefined, "被拒请求仍摸到了 handler");

    // 5) 按主体过滤读决策：revoke 前后两条相反判定都在，按时间倒序（新的 deny 在前）
    const rows = await waitDecisions(call, `principal=${encodeURIComponent(S)}`, 2);
    assert(rows.length >= 2, `决策记录应有 >=2 条，实得 ${rows.length}：${JSON.stringify(rows).slice(0, 300)}`);
    const [latest, prev] = rows;
    assert(latest.decision === false && latest.verdict === "default-deny", `newest=${latest.decision}/${latest.verdict}`);
    assert(prev.decision === true && prev.verdict === "allow", `previous=${prev.decision}/${prev.verdict}`);
    assert(prev.policyId === policyId, `allow 记录的 policyId=${prev.policyId} 应为 ${policyId}`);
    assert(!(Date.parse(latest.at) < Date.parse(prev.at)), `未按时间倒序：${latest.at} < ${prev.at}`);
    for (const row of rows.slice(0, 2)) {
      assert(decisionShapeOk(row), `决策条目缺字段：${JSON.stringify(row)}`);
      assert(row.principalKind === "agent" && row.principalId === S, `主体串了：${row.principalKind}/${row.principalId}`);
      assert(row.action === "create" && row.resource === "api:packs/publish", `动作/资源不对：${row.action} ${row.resource}`);
      assert(row.channel === "facet-api", `channel=${row.channel}`);
    }
    return `allow(prior) → 撤销 → deny(next)：${prev.at} ${prev.verdict} → ${latest.at} ${latest.verdict}`;
  });
}

// ── A2：决策记录面按主体过滤，字段齐、不串主体、空态不伪造 ──────────────────────
async function scenarioA2() {
  return withRbacStack(async ({ call }) => {
    const seed = randomUUID().slice(0, 8);
    const S = `agent-audit-${seed}`;
    const OTHER = `agent-other-${seed}`;
    const policyId = `pol-audit-${seed}`;
    const token = signAgent(S);
    const agentHeaders = { "x-rbac-identity": token };
    const otherHeaders = { "x-rbac-identity": signAgent(OTHER) };

    // 0) 空表：不带过滤 → 空数组（不是 null、不塞演示行）
    const emptyAll = await call("GET", "/api/rbac/decisions");
    assert(emptyAll.status === 200 && emptyAll.body.ok === true, `空表读取 status=${emptyAll.status}`);
    assert(emptyAll.body.count === 0 && emptyAll.body.decisions.length === 0, `空表应返回空数组：${emptyAll.text.slice(0, 200)}`);

    // 1) 造两条 S 的相反判定 + 一条别的主体记录 + 一条人类记录
    const created = await call("POST", "/api/rbac/policies", {
      body: {
        id: policyId,
        principal: { kind: "agent", id: S },
        resource: "api:packs/publish",
        actions: ["create"],
        effect: "allow",
        mode: "enforce",
      },
    });
    assert(created.status === 201, `建策略 status=${created.status}`);
    const allowCall = await call("POST", "/api/packs", { headers: agentHeaders, body: {} });
    assert(allowCall.status === 200, `S allow 调用 status=${allowCall.status}`);
    const revoked = await call("DELETE", `/api/rbac/policies/${encodeURIComponent(policyId)}`);
    assert(revoked.status === 200, `撤销 status=${revoked.status}`);
    const denyCall = await call("POST", "/api/packs", { headers: agentHeaders, body: {} });
    assert(denyCall.status === 403, `S deny 调用 status=${denyCall.status}`);
    const otherCall = await call("POST", "/api/packs", { headers: otherHeaders, body: {} });
    assert(otherCall.status === 403, `别的 agent 应 default-deny，status=${otherCall.status}`);
    const humanCall = await call("POST", "/api/packs", { body: {} });
    assert(humanCall.status === 200, `人类会话应默认放行，status=${humanCall.status}`);

    // 2) 按主体 S 过滤 → 只有 S 的 allow/deny 两条，字段齐全，按时间倒序
    const mine = await waitDecisions(call, `principal=${encodeURIComponent(S)}`, 2);
    assert(
      mine.length === 2,
      `S 的决策条数应为 2，实得 ${mine.length}：${JSON.stringify(mine.map((d) => `${d.principalId}:${d.verdict}`))}`,
    );
    assert(mine.every((d) => d.principalId === S && d.principalKind === "agent"), "过滤结果混入了别的主体");
    assert(mine.every(decisionShapeOk), `字段不齐：${JSON.stringify(mine)}`);
    assert(mine[0].decision === false && mine[0].verdict === "default-deny", `最新一条应为 deny：${mine[0].verdict}`);
    assert(mine[1].decision === true && mine[1].verdict === "allow", `次新一条应为 allow：${mine[1].verdict}`);
    assert(Date.parse(mine[0].at) >= Date.parse(mine[1].at), "未按时间倒序");

    // 3) 带 kind 前缀写法（读面统一约定 agent:S）→ 同一结果；不把 user 行算进来
    const prefixed = await call("GET", `/api/rbac/decisions?principal=${encodeURIComponent(`agent:${S}`)}&limit=200`);
    assert(prefixed.status === 200, `kind 前缀过滤 status=${prefixed.status}`);
    assert(prefixed.body.count === mine.length, `agent:S 应命中 ${mine.length} 条，实得 ${prefixed.body.count}`);
    assert(
      prefixed.body.decisions.every((d) => d.principalId === S && d.principalKind === "agent"),
      "kind 前缀过滤串了主体",
    );

    // 4) 别的主体只看到自己的（OTHER 1 条）；人类按裸 email 过滤也能命中，且只有 user 行
    const other = await call("GET", `/api/rbac/decisions?principal=${encodeURIComponent(OTHER)}`);
    assert(other.status === 200 && other.body.count === 1, `OTHER 应 1 条，实得 ${other.body.count}`);
    assert(other.body.decisions[0].principalId === OTHER && other.body.decisions[0].decision === false, "OTHER 记录不对");
    const human = await call("GET", "/api/rbac/decisions?principal=owner%40local");
    assert(human.status === 200 && human.body.count >= 1, `裸 email 过滤应命中人类记录，实得 ${human.body.count}`);
    assert(
      human.body.decisions.every((d) => d.principalKind === "user" && d.principalId === "owner@local"),
      "email 过滤混入 agent 行",
    );
    const humanPrefixed = await call("GET", "/api/rbac/decisions?principal=user%3Aowner%40local");
    assert(humanPrefixed.status === 200 && humanPrefixed.body.count === human.body.count, "user:email 前缀过滤结果不一致");

    // 5) 时间窗：since 取过去 → 命中；until 取过去 → 0；非法时间串 → 400（不静默吞掉）
    const past = encodeURIComponent(new Date(Date.now() - 60_000).toISOString());
    const withSince = await call("GET", `/api/rbac/decisions?principal=${encodeURIComponent(S)}&since=${past}`);
    assert(withSince.status === 200 && withSince.body.count === 2, `since=过去 应命中 2 条，实得 ${withSince.body.count}`);
    const withUntil = await call("GET", `/api/rbac/decisions?principal=${encodeURIComponent(S)}&until=${past}`);
    assert(withUntil.status === 200 && withUntil.body.count === 0, `until=过去 应 0 条，实得 ${withUntil.body.count}`);
    const badTime = await call("GET", "/api/rbac/decisions?since=not-a-time");
    assert(badTime.status === 400, `非法时间应 400，实得 ${badTime.status}`);

    // 6) 空态：无记录的主体 → 空数组、count=0（不伪造）
    const nobody = await call("GET", `/api/rbac/decisions?principal=${encodeURIComponent(`nobody-${seed}`)}`);
    assert(nobody.status === 200 && nobody.body.ok === true, `无记录读取 status=${nobody.status}`);
    assert(nobody.body.count === 0 && nobody.body.decisions.length === 0, `无记录主体应返回空数组：${nobody.text.slice(0, 200)}`);

    return `S=${mine.length} 条(allow+deny) · 前缀/时间窗/空态/别的主体隔离均符合`;
  });
}

const runners = { A1: scenarioA1, A2: scenarioA2 };
const toRun = ALL ? SCENARIOS : [SCENARIO_ARG];

// 本探针自己造签名密钥：不依赖外部 env，也不碰正式环境的 secret。
process.env.RBAC_IDENTITY_SECRET = randomBytes(24).toString("hex");
process.env.RBAC_IDENTITY_REQUIRE = "0";
delete process.env.RBAC_IDENTITY_AUDIENCE;

let failed = 0;
for (const name of toRun) {
  try {
    const detail = await runners[name]();
    console.log(`PASS ${STORY} ${name} — ${detail}`);
  } catch (e) {
    failed++;
    console.log(`FAIL ${STORY} ${name} — ${e.message}`);
  }
}
console.log(`RBAC_LIVE_REVOCATION_AUDIT ${failed === 0 ? "pass" : "fail"} (${toRun.length - failed}/${toRun.length})`);
process.exitCode = failed === 0 ? 0 : 1;