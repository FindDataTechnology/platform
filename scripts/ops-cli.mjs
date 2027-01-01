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
import { renderNodes, renderVerdict, renderEvents, renderIdentities } from "../lib/ops-render.js";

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
      for (const line of renderNodes(out)) console.log(line);
    }
  } else if (cmd === "verdict") {
    const out = await service.opsVerdict({});
    if (json) console.log(JSON.stringify(out, null, 2));
    else {
      for (const line of renderVerdict(out)) console.log(line);
    }
  } else if (cmd === "events") {
    const out = await service.opsNodeEvents({ nodeId: opts.node, since: parseSince(opts.since), limit: Number(opts.limit ?? 100) });
    if (json) console.log(JSON.stringify(out, null, 2));
    else for (const line of renderEvents(out)) console.log(line);
  } else if (cmd === "identities") {
    const out = await service.opsIdentities({});
    if (json) console.log(JSON.stringify(out, null, 2));
    else for (const line of renderIdentities(out)) console.log(line);
  } else if (cmd === "actions") {
    const out = await service.opsActions({});
    if (json) console.log(JSON.stringify(out, null, 2));
    else if (out.ok === false) console.log(`不可读：${out.reason}`);
    else if (!out.data?.length) console.log(`受控动作白名单为空`);
    else
      for (const a of out.data) {
        console.log(`${a.id}\t${a.mutating ? "改机器" : "只读"}\t${a.scope}\t${a.title}`);
      }
    if (!json && out.recent?.length) {
      console.log(`\n最近下发 ${out.recent.length} 条：`);
      for (const r of out.recent) console.log(`  ${r.actionId}\t${r.nodeId}\t${r.action}\t${r.state}`);
    }
  } else if (cmd === "requests") {
    const out = await service.actionRows({ nodeId: opts.node ?? null, limit: Number(opts.limit ?? 20) });
    if (json) console.log(JSON.stringify(out, null, 2));
    else if (!out.length) console.log("动作账本为空（还没有下发过）");
    else
      for (const r of out) {
        const when = r.createdAt ? new Date(r.createdAt).toISOString().slice(11, 19) : "-";
        console.log(`${when}\t${r.nodeId}\t${r.action}\t${r.state}\t${r.actionId}`);
      }
  } else {
    console.error(`未知命令: ${cmd}（可用 nodes / verdict / events / identities / actions / requests）`);
    process.exitCode = 1;
  }
} finally {
  await pool.end();
}
