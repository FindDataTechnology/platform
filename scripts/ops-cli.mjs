#!/usr/bin/env node
// ── 运维读面 CLI（agent / 人直接问机器的实际状态）─────────────────────────────
//
// 这是"AI 看得到"的最小闭环：不经过任何网页，直接读真账本（fleet work_nodes + node_events）。
// 会话里问"哪台机器掉线了 / 最近装了什么"，就是跑这个。
//
//   node scripts/ops-cli.mjs verdict
//   node scripts/ops-cli.mjs nodes
//   node scripts/ops-cli.mjs events --node win-xinru3 --since 24h
//   node scripts/ops-cli.mjs identities
//   加 --json 输出原始 JSON（给 agent 消费）

import { createOpsService } from "../lib/ops-service.js";

function parseArgs(argv) {
  const [cmd = "verdict", ...rest] = argv;
  const opts = {};
  for (let i = 0; i < rest.length; i += 1) {
    if (!rest[i].startsWith("--")) continue;
    const key = rest[i].slice(2);
    const value = rest[i + 1] && !rest[i + 1].startsWith("--") ? rest[++i] : true;
    opts[key] = value;
  }
  return { cmd, opts };
}

function parseSince(text) {
  if (!text || text === true) return null;
  const m = String(text).match(/^(\d+)([mhd])$/);
  if (!m) return Number(text) || null;
  const n = Number(m[1]);
  const unit = { m: 60_000, h: 3_600_000, d: 86_400_000 }[m[2]];
  return Date.now() - n * unit;
}

function ago(ms) {
  if (ms === null || ms === undefined) return "—";
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m`;
  if (ms < 86_400_000) return `${(ms / 3_600_000).toFixed(1)}h`;
  return `${(ms / 86_400_000).toFixed(1)}d`;
}

const { cmd, opts } = parseArgs(process.argv.slice(2));
const pg = await import("pg");
const Pool = pg.default?.Pool ?? pg.Pool;
const pool = new Pool({
  connectionString: process.env.OPS_LEDGER_PG_URL || process.env.FACET_WORK_STORE_URL || "postgres://fleetwork@127.0.0.1:5432/facet_work",
  options: `-c search_path=${process.env.OPS_LEDGER_SCHEMA || "fleet"},public`,
  max: 2,
});
const service = createOpsService({ query: (sql, params) => pool.query(sql, params) });
const json = Boolean(opts.json);

try {
  if (cmd === "nodes") {
    const out = await service.opsNodes({});
    if (json) console.log(JSON.stringify(out, null, 2));
    else if (out.ok === false) console.log(`不可读：${out.reason}`);
    else if (out.empty) console.log(`空：${out.reason}`);
    else {
      console.log(["NODE", "STATE", "SINCE", "LAST EVENT", "GAP"].join("\t"));
      for (const n of out.data) {
        console.log(
          [
            n.nodeId,
            n.state,
            ago(n.lastHeartbeatAgoMs),
            n.lastEvent ? `${n.lastEvent.kind}@${ago(Date.now() - n.lastEvent.at)}` : "—",
            n.evidenceGap ?? "",
          ].join("\t"),
        );
      }
    }
  } else if (cmd === "verdict") {
    const out = await service.opsVerdict({});
    if (json) console.log(JSON.stringify(out, null, 2));
    else {
      console.log(`LEVEL: ${out.data.level}${out.reason ? `  (${out.reason})` : ""}`);
      for (const i of out.data.items ?? []) console.log(`  [${i.level}] ${i.id}: ${i.evidence}${i.action ? ` → ${i.action}` : ""}`);
    }
  } else if (cmd === "events") {
    const out = await service.opsNodeEvents({ nodeId: opts.node, since: parseSince(opts.since), limit: Number(opts.limit ?? 100) });
    if (json) console.log(JSON.stringify(out, null, 2));
    else if (out.ok === false) console.log(`不可读：${out.reason}`);
    else if (out.empty) console.log(`空：${out.reason}`);
    else {
      for (const e of out.data) {
        console.log(`${new Date(e.at).toISOString()}  ${e.kind.padEnd(20)} ${e.subject ?? ""}  ${e.payload ? JSON.stringify(e.payload) : ""}`);
      }
    }
  } else if (cmd === "identities") {
    const out = await service.opsIdentities({});
    if (json) console.log(JSON.stringify(out, null, 2));
    else if (out.empty) console.log(`空：${out.reason}`);
    else {
      console.log(["NODE", "STATUS", "SCOPES", "FP", "EXPIRES IN"].join("\t"));
      for (const i of out.data) {
        console.log([i.nodeId, i.status, (i.scopes || []).join(","), i.holderFingerprint, i.credentialExpiresAt ? ago(i.credentialExpiresAt - Date.now()) : "—"].join("\t"));
      }
    }
  } else {
    console.error(`未知命令: ${cmd}（可用 nodes / verdict / events / identities）`);
    process.exitCode = 1;
  }
} finally {
  await pool.end();
}
