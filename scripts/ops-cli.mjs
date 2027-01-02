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
  } else if (cmd === "acks") {
    const out = await service.listChainAcks({ nodeId: opts.node ?? null });
    if (json) console.log(JSON.stringify(out, null, 2));
    else if (!out.data?.length) console.log("还没有结案的链断点");
    else
      for (const a of out.data) {
        const when = a.acknowledgedAt ? new Date(a.acknowledgedAt).toISOString().slice(0, 19).replace("T", " ") : "-";
        console.log(`${a.nodeId}\t${a.at}\t${a.code}\t${when}\t${a.note ?? ""}`);
      }
  } else if (cmd === "ack-chain") {
    // 对已取证的历史断点下结论（不删记录，只记"这件事有人看过并定性"）。
    if (!opts.node || !opts.at) {
      console.error("用法: node scripts/ops-cli.mjs ack-chain --node <nodeId> --at <毫秒时间戳> [--code CHAIN_FORK] [--note 结论]");
      process.exitCode = 1;
    } else {
      // 结案会写表：先确保表在（CLI 可能先于 broker 的 ensureSchema 跑，幂等 DDL）
      await service.ensureSchema();
      const out = await service.ackChain({
        nodeId: String(opts.node),
        at: Number(opts.at),
        code: opts.code ? String(opts.code) : "CHAIN_FORK",
        forkOf: opts["fork-of"] ? String(opts["fork-of"]) : null,
        note: opts.note ? String(opts.note) : null,
      });
      console.log(json ? JSON.stringify(out, null, 2) : out.ok ? `已结案：${out.nodeId}@${out.at} ${out.code}` : `结案失败：${out.reason}`);
      if (out.ok === false) process.exitCode = 1;
    }
  } else if (cmd === "revoke") {
    // 撤销一台机器的身份（换机、重装、误注册）。撤销后它的上报会被拒——这是"让机器停下来"的正规动作，
    // 不能用改 nodeId 或删本地状态文件代替（那会让同一台机器在账本里变成两个节点）。
    if (!opts.node) {
      console.error("用法: node scripts/ops-cli.mjs revoke --node <nodeId> [--reason 说明]");
      process.exitCode = 1;
    } else {
      await service.ensureSchema();
      const out = await service.revoke({ nodeId: String(opts.node), reason: opts.reason ? String(opts.reason) : null });
      console.log(json ? JSON.stringify(out, null, 2) : out.ok ? `已撤销：${out.nodeId}` : `撤销失败：${out.code ?? ""} ${out.reason ?? ""}`);
      if (out.ok === false) process.exitCode = 1;
    }
  } else if (cmd === "retire") {
    // 退役：机器撤了身份、账本里还留着历史。退役是给判定层的结案（不是删账本，账本 append-only）。
    if (!opts.node) {
      console.error("用法: node scripts/ops-cli.mjs retire --node <nodeId> [--note 说明]");
      process.exitCode = 1;
    } else {
      await service.ensureSchema();
      const out = await service.retireNode({ nodeId: String(opts.node), note: opts.note ? String(opts.note) : null });
      console.log(json ? JSON.stringify(out, null, 2) : out.ok ? `已退役：${out.nodeId}` : `退役失败：${out.reason ?? ""}`);
      if (out.ok === false) process.exitCode = 1;
    }
  } else if (cmd === "reinstate") {
    // 复员：退役的机器回来了（或退错了），把退役记录撤掉；身份若已撤销仍需重新 enroll。
    if (!opts.node) {
      console.error("用法: node scripts/ops-cli.mjs reinstate --node <nodeId>");
      process.exitCode = 1;
    } else {
      await service.ensureSchema();
      const out = await service.reinstateNode({ nodeId: String(opts.node) });
      console.log(json ? JSON.stringify(out, null, 2) : out.ok ? `已复员：${out.nodeId}` : `复员失败：${out.reason ?? ""}`);
      if (out.ok === false) process.exitCode = 1;
    }
  } else if (cmd === "retired") {
    const out = await service.listRetiredNodes({});
    if (json) console.log(JSON.stringify(out, null, 2));
    else if (!out.data?.length) console.log("还没有退役的机器");
    else
      for (const r of out.data) {
        const when = r.retiredAt ? new Date(r.retiredAt).toISOString().slice(0, 19).replace("T", " ") : "-";
        console.log(`${r.nodeId}\t${when}\t${r.note ?? ""}`);
      }
  } else {
    console.error(`未知命令: ${cmd}（可用 nodes / verdict / events / identities / actions / requests / acks / ack-chain / revoke / retire / retired / reinstate）`);
    process.exitCode = 1;
  }
} finally {
  await pool.end();
}
