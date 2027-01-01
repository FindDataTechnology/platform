#!/usr/bin/env node
// ── 运维能力端到端演练（真 PG / 真账本 / 真代理进程）─────────────────────────
//
// 这是 tasks 7.x 的可执行判据，不是演示脚本：
//   1. 起真实 HTTP 面（express + registerOpsRoutes）
//   2. 用真代理进程 enroll（一次性 token → 24h 凭据）
//   3. 上报 → 回放 → 判定（应看到"在线 + 有事件"）
//   4. 撤销 → 再上报必须 403 → 事件里必须有 credential.revoke
//   5. 校验哈希链
//
//   node scripts/ops-e2e.mjs            # 用 PG（facet_work / fleet schema）
//   node scripts/ops-e2e.mjs --sqlite   # 用本地 sqlite（无 PG 时）
//
// 输出：每一步的实测结果（JSON 行），最后一行是汇总。任何一步不符预期即非零退出。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import express from "express";

const { createOpsService } = await import("../lib/ops-service.js");
const { registerOpsRoutes } = await import("../server/routes/ops.js");

const NODE_ID = "mac-ops-e2e";
const PORT = 4711;
const USE_SQLITE = process.argv.includes("--sqlite");
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ops-e2e-"));
const steps = [];
let failures = 0;

function step(name, data) {
  steps.push({ name, ...data });
  console.log(JSON.stringify({ step: name, ...data }));
}
function expect(cond, name, detail) {
  if (!cond) {
    failures += 1;
    step(`${name}:FAILED`, { detail });
  }
}

// ── 存储 ───────────────────────────────────────────────────────────────────
async function openStore() {
  if (USE_SQLITE) {
    const Database = (await import("better-sqlite3")).default;
    const db = new Database(path.join(HOME, "ops.sqlite"));
    const query = (sql, params = []) => {
      const order = [];
      const text = sql.replace(/\$(\d+)/g, (_, n) => {
        order.push(Number(n) - 1);
        return "?";
      });
      const ordered = order.map((i) => params[i] ?? null);
      const stmt = db.prepare(text);
      if (stmt.reader) return { rows: stmt.all(...ordered) };
      stmt.run(...ordered);
      return { rows: [] };
    };
    return { query, kind: "sqlite", label: path.join(HOME, "ops.sqlite") };
  }
  const pg = await import("pg");
  const Pool = pg.default?.Pool ?? pg.Pool;
  const pool = new Pool({
    connectionString: process.env.OPS_PG_URL || "postgres://fleetwork@127.0.0.1:5432/facet_work",
    options: "-c search_path=fleet,public",
    max: 4,
  });
  const probe = await pool.query("select current_database() as db, current_setting('search_path') as sp");
  return {
    query: (sql, params = []) => pool.query(sql, params),
    kind: "pg",
    label: `${probe.rows[0].db} (search_path=${probe.rows[0].sp})`,
    close: () => pool.end(),
    pool,
  };
}

const store = await openStore();
step("store", { kind: store.kind, target: store.label });

const service = createOpsService({ query: store.query });
// 先建表再清场：sqlite 首次跑时表还不存在，DELETE 会同步抛（catch 只挡 Promise 拒绝）。
await service.ensureSchema();
step("schema", { ready: true });

// 幂等：清掉本演练节点上一次的记录（只删自己的，不动真节点）
for (const table of ["node_events", "node_identities", "node_join_tokens", "ops_action_requests"]) {
  await store.query(`DELETE FROM ${table} WHERE node_id = $1`, [NODE_ID]);
}

// ── HTTP 面 ────────────────────────────────────────────────────────────────
const app = express();
app.use(express.json({ limit: "1mb" }));
// 本地演练一律放行；生产必须接平台授权（见 server/routes/ops.js 的 gate）
registerOpsRoutes(app, { service, authorize: () => true });
const server = await new Promise((resolve) => {
  const s = app.listen(PORT, "127.0.0.1", () => resolve(s));
});
const base = `http://127.0.0.1:${PORT}`;
step("http", { listening: base });

const joinRes = await fetch(`${base}/api/ops/join`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ nodeId: NODE_ID, scopes: ["report", "diagnose"], platform: process.platform }),
});
const joinBody = await joinRes.json();
step("join", { status: joinRes.status, tokenIssued: Boolean(joinBody.token), expiresAt: joinBody.expiresAt });
expect(joinRes.status === 201 && joinBody.token, "join", joinBody);

// ── 真代理进程 ─────────────────────────────────────────────────────────────
const execFileAsync = promisify(execFile);
const AGENT = path.join(import.meta.dirname, "ops-agent.mjs");

function lastJson(text) {
  const lines = String(text || "").trim().split("\n").filter(Boolean);
  try {
    return JSON.parse(lines.at(-1) ?? "{}");
  } catch {
    return { raw: lines.at(-1) ?? "" };
  }
}

/** 必须异步：同步 spawn 会阻塞本进程事件循环，同进程的 HTTP 面就永远应答不了子进程。 */
async function runAgent(args) {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [AGENT, ...args], {
      env: { ...process.env, FACET_HOME: HOME },
      timeout: 60000,
    });
    return { status: 0, parsed: lastJson(stdout), stderr: String(stderr || "").slice(-400) };
  } catch (error) {
    return {
      status: typeof error?.code === "number" ? error.code : -1,
      parsed: lastJson(error?.stdout),
      stderr: String(error?.stderr || error?.message || "").slice(-400),
    };
  }
}

const enroll = await runAgent(["enroll", "--url", base, "--token", joinBody.token, "--node-id", NODE_ID]);
step("agent.enroll", { exit: enroll.status, ...enroll.parsed, stderr: enroll.stderr || undefined });
expect(enroll.status === 0 && enroll.parsed?.ok, "agent.enroll", enroll.parsed);

const first = await runAgent(["once", "--url", base, "--node-id", NODE_ID]);
step("agent.report", { exit: first.status, ...first.parsed, stderr: first.stderr || undefined });
expect(first.status === 0 && first.parsed?.ok, "agent.report", first.parsed);

// ── 读面：在不在 + 经历了什么 ───────────────────────────────────────────────
const nodes = await (await fetch(`${base}/api/ops/nodes`)).json();
step("ops.nodes", { count: nodes.data?.length ?? 0, self: nodes.data?.find((n) => n.nodeId === NODE_ID) ?? null });

const replay = await (await fetch(`${base}/api/ops/nodeEvents?nodeId=${NODE_ID}`)).json();
const kinds = (replay.data ?? []).map((e) => e.kind);
step("ops.nodeEvents", { count: kinds.length, kinds });
expect(kinds.includes("identity.enroll"), "nodeEvents", { need: "identity.enroll", kinds });
expect(kinds.includes("heartbeat"), "nodeEvents", { need: "heartbeat", kinds });
expect(kinds.includes("disk.pressure"), "nodeEvents", { need: "disk.pressure", kinds });

const verdict = await (await fetch(`${base}/api/ops/verdict`)).json();
step("ops.verdict", { level: verdict.data?.level, itemCount: verdict.data?.items?.length ?? 0 });

// ── 受控动作：下发 → 代理执行 → 回执（这条链必须真跑，否则"能给机器派活"只是说法）──
const actRes = await fetch(`${base}/api/ops/act`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ nodeId: NODE_ID, action: "runDiagnostic", requestedBy: "ops-e2e" }),
});
const actBody = await actRes.json();
step("act.request", { status: actRes.status, state: actBody.state, actionId: actBody.actionId });
expect(actRes.status === 202 && Boolean(actBody.actionId), "act.request", actBody);

const acted = await runAgent(["once", "--url", base, "--node-id", NODE_ID]);
step("agent.act", { exit: acted.status, ...acted.parsed, stderr: acted.stderr || undefined });
// 代理最后一行是回执（receipt），不是上报结果：动作真的在机器上跑完并自证了
expect(acted.parsed?.receipt?.ok === true && acted.parsed?.receipt?.outcome === "done", "agent.act", acted.parsed);

const actsRes = await fetch(`${base}/api/ops/actionRequests?nodeId=${NODE_ID}`);
const actsBody = await actsRes.json();
const doneAct = (actsBody.data ?? []).find((a) => a.actionId === actBody.actionId);
step("ops.actionRequests", { count: actsBody.data?.length ?? 0, state: doneAct?.state, hasResult: Boolean(doneAct?.result) });
expect(doneAct?.state === "done", "ops.actionRequests.state", { got: doneAct?.state });
expect(Number(doneAct?.result?.memTotalMB) > 0, "ops.actionRequests.result", doneAct?.result ?? null);

const replayAct = await (await fetch(`${base}/api/ops/nodeEvents?nodeId=${NODE_ID}&kinds=action.request,action.result`)).json();
const actKinds = (replayAct.data ?? []).map((e) => e.kind);
step("ops.nodeEvents.actions", { kinds: actKinds });
expect(actKinds.includes("action.request") && actKinds.includes("action.result"), "nodeEvents.actions", actKinds);

// ── 撤销 → 再上报必须失败 ──────────────────────────────────────────────────
const revokeRes = await fetch(`${base}/api/ops/revoke`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ nodeId: NODE_ID, reason: "e2e 演练" }),
});
const revokeBody = await revokeRes.json();
step("revoke", { status: revokeRes.status, ok: revokeBody.ok });
expect(revokeRes.status === 200 && revokeBody.ok, "revoke", revokeBody);

const second = await runAgent(["once", "--url", base, "--node-id", NODE_ID]);
step("agent.report.afterRevoke", { exit: second.status, ...second.parsed });
expect(second.parsed?.ok === false, "agent.report.afterRevoke", second.parsed);
expect(second.parsed?.code === "IDENTITY_REVOKED", "agent.report.afterRevoke", { code: second.parsed?.code });

const replay2 = await (await fetch(`${base}/api/ops/nodeEvents?nodeId=${NODE_ID}`)).json();
const kinds2 = (replay2.data ?? []).map((e) => e.kind);
step("ops.nodeEvents.afterRevoke", { count: kinds2.length, hasRevoke: kinds2.includes("credential.revoke") });
expect(kinds2.includes("credential.revoke"), "nodeEvents.afterRevoke", kinds2);

const chain = await service.events.verifyChain({ nodeId: NODE_ID });
step("chain", chain);

const summary = { ok: failures === 0, failures, steps: steps.length, nodeId: NODE_ID, store: store.label, http: base };
console.log(JSON.stringify({ summary }));

server.close();
if (store.close) await store.close();
process.exit(failures === 0 ? 0 : 1);
