#!/usr/bin/env node
// 场景判据（product-blueprints/marketing.yaml us-mkt-egress-failure-visible）：
//   acc-mkt-eg-1 —— 出口层超时 → 明确失败态（含失败跳与重试时机），区别于「查询成功但无结果」
//   acc-mkt-eg-2 —— 出口失败后出口层恢复、重跑同一查询 → 拿到信号；失败期间不产生半截线索
//
// 真跑路径：本地 loopback 假 marketing-signals MCP 服务（真实 HTTP）+ 已挂载营销只读路由
// （registerMarketConceptReadRoutes → /api/solution/marketing/signals）+ 真实 fetch 请求。
//
// Usage: node scripts/test-marketing-egress-failure-visible.mjs \
//          --story us-mkt-egress-failure-visible --scenario acc-mkt-eg-1|acc-mkt-eg-2
//        node scripts/test-marketing-egress-failure-visible.mjs --all
// Exit: 0=pass | 1=fail | 2=unknown scenario / usage
import http from "node:http";
import express from "express";
import {
  HOP_EGRESS,
  SIGNALS_SCHEMA,
  createMarketingSignalsClient,
} from "../lib/marketing-signals.js";
import { MARKETING_SIGNALS_PATH, registerMarketingSignalsRoutes } from "../server/routes/marketing-signals.js";
import { registerMarketConceptReadRoutes } from "../server/routes/market-concept-read.js";

const STORY = "us-mkt-egress-failure-visible";
const FIXED_NOW = Date.UTC(2026, 11, 28, 1, 0, 0);

const SAMPLE_SIGNALS = Object.freeze([
  {
    source: "worldbank-procnotices",
    entity: "Kenya·Kenya Digital Economy Acceleration Project",
    event: "采购公告：Framework Agreement for Broadband Internet Capacity",
    date: "2026-12-16",
    line: "wire",
    capability: "世行采购：柏讯·开放数据 / 行业数据",
    signal: "采购公告：Framework Agreement for Provision of Broadband Internet Capa|2026-12-16|worldbank-procnotices",
  },
  {
    source: "ted",
    entity: "Germany·Federal Ministry of Transport",
    event: "Tender: Digital rail signalling upgrade",
    date: "2026-12-15",
    line: "wire",
    capability: "欧盟招标：柏讯·公开采购",
    signal: "Tender: Digital rail signalling upgrade|2026-12-15|ted",
  },
]);

const argOf = (name) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] ?? null : null;
};

function must(cond, msg) {
  if (!cond) throw new Error(msg);
}

function writeSse(res, msg, headers = {}) {
  res.writeHead(200, { "content-type": "text/event-stream", ...headers });
  res.end(`event: message\ndata: ${JSON.stringify(msg)}\n\n`);
}

function toolText(id, payload) {
  return {
    jsonrpc: "2.0",
    id,
    result: { content: [{ type: "text", text: JSON.stringify(payload) }] },
  };
}

/** 本地 loopback 假 marketing-signals MCP：mode 可切换 timeout/empty/ok。 */
async function startFakeSignalsMcp({ mode = "ok" } = {}) {
  const state = { mode, calls: [], sockets: new Set() };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let body = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      } catch {
        res.writeHead(400).end();
        return;
      }
      state.calls.push({ method: body.method, params: body.params });
      if (body.method === "initialize") {
        writeSse(
          res,
          {
            jsonrpc: "2.0",
            id: body.id,
            result: {
              protocolVersion: "2024-11-05",
              capabilities: { tools: {} },
              serverInfo: { name: "fake-marketing-signals", version: "1" },
            },
          },
          { "mcp-session-id": "sess-signals-e2e" },
        );
        return;
      }
      if (body.method === "notifications/initialized") {
        res.writeHead(202).end();
        return;
      }
      if (body.method === "tools/list") {
        writeSse(res, {
          jsonrpc: "2.0",
          id: body.id,
          result: { tools: [{ name: "signals_recent" }, { name: "signals_by_entity" }] },
        });
        return;
      }
      if (body.method === "tools/call") {
        if (state.mode === "timeout") return; // 永不响应：由请求方超时判定出口层失败
        const payload =
          state.mode === "empty"
            ? { status: "ok", count: 0, signals: [], source_failures: [], note: "公开事实" }
            : { status: "ok", count: SAMPLE_SIGNALS.length, signals: SAMPLE_SIGNALS, source_failures: [], note: "公开事实" };
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(toolText(body.id, payload)));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: {} }));
    });
  });
  server.on("connection", (socket) => {
    state.sockets.add(socket);
    socket.on("close", () => state.sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    state,
    close: () =>
      new Promise((resolve) => {
        for (const s of state.sockets) s.destroy();
        server.close(() => resolve());
      }),
  };
}

async function listen(app) {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function mountViaExistingSolutionReadFace({ url, timeoutMs = 120, retryAfterSec = 30, leadSink = null, now = () => FIXED_NOW, direct = false }) {
  const app = express();
  const ctx = {
    signalsClient: createMarketingSignalsClient({ url, token: "probe-token", timeoutMs }),
    timeoutMs,
    retryAfterSec,
    leadSink,
    now,
  };
  if (direct) {
    // 直接注册路由模块（单测面）；默认走 server.js 已挂载的营销只读面入口，验证真装配。
    registerMarketingSignalsRoutes(app, ctx);
  } else {
    registerMarketConceptReadRoutes(app, ctx);
  }
  return app;
}

const CHECKS = {
  [`${STORY}.acc-mkt-eg-1`]: async () => {
    const mcp = await startFakeSignalsMcp({ mode: "timeout" });
    const app = mountViaExistingSolutionReadFace({ url: mcp.url, timeoutMs: 120, retryAfterSec: 30 });
    const server = await listen(app);
    try {
      const base = `http://127.0.0.1:${server.address().port}${MARKETING_SIGNALS_PATH}?sources=ted,worldbank-procnotices&limit_per_source=5`;
      const first = await fetch(base);
      must(first.status === 503, `出口层超时应返回 503，实得 ${first.status}`);
      must(first.headers.get("retry-after") === "30", `Retry-After 头应为 30，实得 ${first.headers.get("retry-after")}`);
      const failed = await first.json();
      must(failed.schema === SIGNALS_SCHEMA, `schema 不对：${failed.schema}`);
      must(failed.status === "failed" && failed.ok === false && failed.query_succeeded === false && failed.available === false, `失败态字段不对：${JSON.stringify({ status: failed.status, ok: failed.ok, query_succeeded: failed.query_succeeded, available: failed.available })}`);
      must(failed.failed_hop === HOP_EGRESS, `failed_hop=${failed.failed_hop}（应 ${HOP_EGRESS}）`);
      must(failed.failure?.hop === HOP_EGRESS && failed.failure?.code === "EGRESS_TIMEOUT", `failure 不对：${JSON.stringify(failed.failure)}`);
      must(/出口层/.test(String(failed.failure?.hop_label ?? "")), `failure.hop_label 未点名出口层：${failed.failure?.hop_label}`);
      must(failed.retry?.retryable === true && failed.retry?.retry_after_sec === 30, `缺重试时机：${JSON.stringify(failed.retry)}`);
      must(failed.retry?.retry_after_at === new Date(FIXED_NOW + 30_000).toISOString(), `重试时间点不对：${failed.retry?.retry_after_at}`);
      must((failed.signals ?? []).length === 0 && (failed.leads ?? []).length === 0, "失败态仍带信号/线索");
      must(failed.leads_complete === false && failed.partial_results === false, "失败态 leads_complete/partial_results 标记不对");
      must(/境外信号查询失败/.test(String(failed.answer ?? "")) && /不是「没有信号」/.test(String(failed.answer ?? "")), "失败文案未与「没有信号」区分");
      must(/出口层/.test(String(failed.answer ?? "")) && /重试时机/.test(String(failed.answer ?? "")), "失败文案未点名出口层/重试时机");

      // 出口层恢复但确实没有信号：查询成功但 0 行，与失败态分开
      mcp.state.mode = "empty";
      const second = await fetch(base);
      must(second.status === 200, `零行查询应返回 200，实得 ${second.status}`);
      const empty = await second.json();
      must(empty.status === "empty" && empty.ok === true && empty.query_succeeded === true && empty.available === true, `空结果态不对：${JSON.stringify({ status: empty.status, ok: empty.ok, query_succeeded: empty.query_succeeded, available: empty.available })}`);
      must(empty.failed_hop === null && empty.failure === null && empty.retry === null, `empty 不应带失败跳/重试：failed_hop=${empty.failed_hop}`);
      must(empty.count === 0 && (empty.signals ?? []).length === 0, "empty 应 0 条信号");
      must(/查询成功，但没有信号/.test(String(empty.answer ?? "")) && !/境外信号查询失败/.test(String(empty.answer ?? "")), "空结果文案未说明查询成功但无结果");
      must(failed.status !== empty.status && failed.answer !== empty.answer, "失败态与「查询成功但无结果」没有分开");
      return `出口层超时 → HTTP 503 status=failed failed_hop=${failed.failed_hop}（${failed.failure.code}，${failed.failure.hop_label}），重试 ${failed.retry.retry_after_sec}s 后（${failed.retry.retry_after_at}）；同入口零行 → HTTP 200 status=empty/ok，无失败跳；两种状态与文案可分`;
    } finally {
      server.close();
      await mcp.close();
    }
  },

  [`${STORY}.acc-mkt-eg-2`]: async () => {
    const mcp = await startFakeSignalsMcp({ mode: "timeout" });
    let nowMs = FIXED_NOW;
    const leadStore = [];
    const app = mountViaExistingSolutionReadFace({
      url: mcp.url,
      timeoutMs: 120,
      retryAfterSec: 30,
      now: () => nowMs,
      leadSink: (leads) => leadStore.push(...leads),
    });
    const server = await listen(app);
    try {
      const base = `http://127.0.0.1:${server.address().port}${MARKETING_SIGNALS_PATH}?sources=ted,worldbank-procnotices&limit_per_source=10`;
      const first = await fetch(base);
      must(first.status === 503, `首次出口失败应 503，实得 ${first.status}`);
      const failed = await first.json();
      must(failed.status === "failed" && failed.failed_hop === HOP_EGRESS, `首次应为出口层失败：${failed.status}/${failed.failed_hop}`);
      must((failed.signals ?? []).length === 0 && (failed.leads ?? []).length === 0, "失败期间返回了半截信号/线索");
      must(leadStore.length === 0, `失败期间产生了 ${leadStore.length} 条线索`);

      // 出口层恢复，重跑同一查询（同一 URL / 同一参数）
      mcp.state.mode = "ok";
      nowMs = FIXED_NOW + 60_000;
      const second = await fetch(base);
      must(second.status === 200, `恢复后重跑应 200，实得 ${second.status}`);
      const ok = await second.json();
      must(ok.status === "ok" && ok.ok === true && ok.query_succeeded === true, `恢复后状态不对：${ok.status}/${ok.ok}`);
      must(ok.failed_hop === null && ok.failure === null && ok.retry === null, "成功结果仍带失败信息");
      must(ok.count === 2 && ok.signals?.length === 2, `恢复后应拿到 2 条信号，实得 count=${ok.count} signals=${ok.signals?.length}`);
      must(ok.signals[0].source === "worldbank-procnotices" && ok.signals[1].source === "ted", "恢复后信号来源不对");
      must(ok.leads?.length === 2 && ok.leads_complete === true, `恢复后线索候选不完整：leads=${ok.leads?.length} complete=${ok.leads_complete}`);
      must(leadStore.length === 2, `恢复后线索数=${leadStore.length}（应 2，且不含失败期间残留）`);
      must(leadStore.every((l) => l.source && l.date && l.signal), "线索候选缺来源/日期/完整信号引用");
      const calls = mcp.state.calls.filter((c) => c.method === "tools/call" && c.params?.name === "signals_recent");
      must(calls.length >= 2, `重跑同一查询应再次请求上游（calls=${calls.length}）`);
      must(ok.captured_at === new Date(FIXED_NOW + 60_000).toISOString(), `重跑时间戳不对：${ok.captured_at}`);
      return `失败期 leads=0/sink=0；出口层恢复后重跑同一查询（calls=${calls.length}）→ HTTP 200 status=ok signals=2 leads=2（完整，每条带 source/date/signal）`;
    } finally {
      server.close();
      await mcp.close();
    }
  },
};

async function runOne(story, scenario) {
  const key = `${story}.${scenario}`;
  const check = CHECKS[key];
  if (!check) {
    console.error(`fail: unknown scenario ${key}`);
    process.exit(2);
  }
  try {
    const msg = await check();
    console.log(`pass: ${key} — ${msg}`);
    return true;
  } catch (err) {
    console.error(`fail: ${key} — ${err?.message || err}`);
    return false;
  }
}

// No args is the unit-CI shape (`node --test scripts/test-*.mjs`): run every
// scenario instead of printing usage and exiting 2.
const all = process.argv.includes("--all") || (!argOf("story") && !argOf("scenario"));
if (all) {
  let ok = true;
  for (const key of Object.keys(CHECKS)) {
    const [story, scenario] = key.split(".");
    if (!(await runOne(story, scenario))) ok = false;
  }
  process.exit(ok ? 0 : 1);
}

const story = argOf("story");
const scenario = argOf("scenario");
if (!story || !scenario) {
  console.error(
    "usage: node scripts/test-marketing-egress-failure-visible.mjs --story us-mkt-egress-failure-visible --scenario acc-mkt-eg-1|acc-mkt-eg-2  (or --all)",
  );
  process.exit(2);
}
process.exit((await runOne(story, scenario)) ? 0 : 1);