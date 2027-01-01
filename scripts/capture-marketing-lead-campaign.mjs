#!/usr/bin/env node
// 采集「信号 → 线索 → 战役复盘」端到端带日期真实回执
// （product-blueprints/marketing.yaml us-mkt-signal-to-lead-campaign · acc-mkt-chain-2）。
//
// 真实路径（不伪造）：
//   1. 用本机网关凭据（FACET_MCP_KEY 或 ~/.facet/credentials.json 的 key，绝不写进回执）
//      调 mcp.finddatatech.cloud/marketing-signals/mcp：initialize → tools/list →
//      tools/call signals_recent，取一条真实信号行（同时如实记录 source_failures）；
//   2. 把这条信号喂给真实 CLI 子进程 `node scripts/marketing-lead-campaign.mjs convert`，
//      在临时 SQLite 文件里落成线索并关联战役、生成战役复盘记录；
//   3. 重复 convert 一次验证幂等（同一 lead_id / review_id，不重复建线索）；
//   4. 用另一个真实 CLI 子进程 lookup 按 review_id / lead_id 回查三段；
//   5. 冻结回执到 openspec/changes/marketing-signal-to-lead-campaign-evidence/receipts/
//      （归档后写回归档目录 openspec/changes/archive/<date>-marketing-signal-to-lead-campaign-evidence/receipts/）。
//
// Usage:
//   node scripts/capture-marketing-lead-campaign.mjs [--campaign <名称>] [--signal-index 0]
//                                                   [--out <回执路径>] [--signal-file <离线信号 JSON>]
// Exit: 0=captured | 2=环境/上游不可用（不写回执）
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const RECEIPT_REL = "receipts/2026-12-28-signal-to-lead-campaign.json";
// 归档前回执在 openspec/changes/<change>/receipts/；归档后写回归档处，不重建活跃 change 目录。
const DEFAULT_OUT = (() => {
  const active = path.join(ROOT, "openspec/changes/marketing-signal-to-lead-campaign-evidence", RECEIPT_REL);
  if (existsSync(active)) return active;
  try {
    const dir = readdirSync(path.join(ROOT, "openspec", "changes", "archive"))
      .find((n) => n.endsWith("-marketing-signal-to-lead-campaign-evidence"));
    if (dir) return path.join(ROOT, "openspec/changes/archive", dir, RECEIPT_REL);
  } catch { /* archive dir not present yet */ }
  return active;
})();
const MCP_ENDPOINT = process.env.MARKETING_SIGNALS_MCP_URL || "https://mcp.finddatatech.cloud/marketing-signals/mcp";
const CLI = path.join(ROOT, "scripts/marketing-lead-campaign.mjs");

function argOf(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] ?? null : fallback;
}

function fail(code, msg) {
  console.error(`capture-marketing-lead-campaign: ${code}: ${msg}`);
  process.exit(2);
}

function shanghaiDate(iso) {
  return new Date(new Date(iso).getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function shanghaiLocal(iso) {
  return new Date(new Date(iso).getTime() + 8 * 3600 * 1000).toISOString().replace("Z", "+08:00");
}

function gatewayKey() {
  if (process.env.FACET_MCP_KEY) return process.env.FACET_MCP_KEY;
  const credPath = process.env.FACET_CREDENTIALS_PATH || path.join(os.homedir(), ".facet", "credentials.json");
  if (!existsSync(credPath)) return null;
  try {
    const creds = JSON.parse(readFileSync(credPath, "utf8"));
    return creds.key || creds.mcpKey || null;
  } catch {
    return null;
  }
}

function parseRpcBody(text) {
  try {
    return JSON.parse(text);
  } catch {
    /* fall through to SSE */
  }
  const datas = String(text)
    .split(/\r?\n/)
    .filter((l) => l.startsWith("data:"))
    .map((l) => l.slice(5).trim())
    .filter(Boolean);
  for (let i = datas.length - 1; i >= 0; i -= 1) {
    try {
      const parsed = JSON.parse(datas[i]);
      if (parsed && (parsed.result !== undefined || parsed.error !== undefined)) return parsed;
    } catch {
      /* try older event */
    }
  }
  throw new Error(`无法解析 MCP 响应：${String(text).slice(0, 200)}`);
}

async function mcpSession(key, callArgs, timeoutMs) {
  let sessionId = null;
  let nextId = 1;
  const rpc = async (method, params) => {
    const headers = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${key}`,
      "mcp-protocol-version": "2025-06-18",
    };
    if (sessionId) headers["mcp-session-id"] = sessionId;
    const res = await fetch(MCP_ENDPOINT, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const sid = res.headers.get("mcp-session-id");
    if (sid) sessionId = sid;
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
    const body = parseRpcBody(text);
    if (body.error) throw new Error(`MCP error ${body.error.code}: ${body.error.message}`);
    return body.result;
  };
  const init = await rpc("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "facet-marketing-lead-campaign-probe", version: "0.1.0" },
  });
  const listed = await rpc("tools/list", {});
  const call = await rpc("tools/call", { name: "signals_recent", arguments: callArgs });
  const structured = call?.structuredContent ?? JSON.parse(call?.content?.[0]?.text ?? "{}");
  return {
    init,
    toolNames: (listed?.tools ?? []).map((t) => t.name),
    structured,
  };
}

function runCli(args) {
  try {
    const out = execFileSync(process.execPath, [CLI, ...args], { cwd: ROOT, encoding: "utf8", timeout: 60_000 });
    return JSON.parse(out);
  } catch (err) {
    const stderr = String(err.stderr ?? err.message ?? "");
    throw new Error(`CLI ${args[0]} 失败：${stderr.slice(0, 400)}`);
  }
}

async function main() {
  const campaignName = argOf("campaign", "2026Q4 金融合规拓展");
  const signalIndex = Number(argOf("signal-index", "0"));
  const outPath = path.resolve(argOf("out", DEFAULT_OUT));
  const signalFile = argOf("signal-file", null);

  let capturedAt = new Date().toISOString();
  let upstream = null; // { rawSignal, mcp }
  let provenance;

  if (signalFile) {
    const raw = JSON.parse(readFileSync(signalFile, "utf8"));
    upstream = { rawSignal: raw.signal ?? raw, mcp: null };
    provenance = {
      kind: "frozen-signal-replay+local-sqlite-run",
      note: "离线回放一条冻结信号 + 本地真实 SQLite 文件跑完整链路（非实时 MCP 调用）。",
    };
  } else {
    const key = gatewayKey();
    if (!key) fail("NO_CREDENTIAL", "没有 FACET_MCP_KEY，也没有 ~/.facet/credentials.json 的 key — 不伪造上游信号");
    const sourcesArg = argOf("sources", null);
    const callAttempts = [];
    let callArgs = sourcesArg
      ? { limit_per_source: 5, sources: sourcesArg.split(",").map((s) => s.trim()).filter(Boolean) }
      : { limit_per_source: 5 };
    let session = null;
    try {
      session = await mcpSession(key, callArgs, 25_000);
      callAttempts.push({ args: callArgs, ok: true });
    } catch (err) {
      callAttempts.push({ args: callArgs, ok: false, error: err.message.slice(0, 240) });
      if (!sourcesArg) {
        // 缺省三源一起查会卡在不可达的境外源（本机出口层拒连）直至上游超时——
        // 如实记下失败/超时，再用可达源 nfra-penalty 取真实信号，不伪造信号行。
        callArgs = { limit_per_source: 5, sources: ["nfra-penalty"] };
        try {
          session = await mcpSession(key, callArgs, 60_000);
          callAttempts.push({ args: callArgs, ok: true });
        } catch (err2) {
          callAttempts.push({ args: callArgs, ok: false, error: err2.message.slice(0, 240) });
        }
      }
    }
    if (!session) {
      fail("MCP_UNAVAILABLE", `marketing-signals MCP 调用失败：${JSON.stringify(callAttempts)}`);
    }
    const sc = session.structured ?? {};
    capturedAt = new Date().toISOString();
    const signals = Array.isArray(sc.signals) ? sc.signals : [];
    if (signals.length === 0) {
      fail("NO_SIGNAL", `signals_recent 返回 0 条信号（source_failures=${JSON.stringify(sc.source_failures ?? [])}）`);
    }
    const idx = Number.isInteger(signalIndex) && signalIndex >= 0 && signalIndex < signals.length ? signalIndex : 0;
    upstream = { rawSignal: signals[idx], mcp: { session, structured: sc } };
    provenance = {
      kind: "live-mcp-call+local-sqlite-run",
      note: "实时调用 mcp.finddatatech.cloud/marketing-signals/mcp 的 signals_recent 取真实信号行；再在本机临时 SQLite 文件跑真实 CLI 完成信号→线索→战役复盘并回查。是「线上只读信号 + 本地落库链路」的真实回执，不是生产 CRM 回执。",
      mcp_endpoint: MCP_ENDPOINT,
      mcp_server: session.init?.serverInfo?.name ?? null,
      mcp_server_version: session.init?.serverInfo?.version ?? null,
      mcp_protocol_version: session.init?.protocolVersion ?? null,
      tool: "signals_recent",
      tool_args: callArgs,
      call_attempts: callAttempts,
      tools_listed: session.toolNames,
      mcp_captured_at: capturedAt,
      source_failures: Array.isArray(sc.source_failures) ? sc.source_failures : [],
      upstream_count: sc.count ?? signals.length,
      upstream_note: sc.note ?? null,
      database: "本机临时 SQLite 文件（node:sqlite 真实落盘，采集后已删除）",
      cli_entry: "scripts/marketing-lead-campaign.mjs convert / lookup",
    };
  }

  const workdir = mkdtempSync(path.join(os.tmpdir(), "mkt-signal-to-lead-"));
  const dbPath = path.join(workdir, "chain.sqlite");
  const signalPath = path.join(workdir, "signal.json");
  try {
    writeFileSync(signalPath, JSON.stringify(upstream.rawSignal, null, 2));

    const conv = runCli([
      "convert",
      "--db",
      dbPath,
      "--signal",
      signalPath,
      "--campaign",
      campaignName,
      "--at",
      capturedAt,
    ]);
    if (!conv.ok || !conv.lead_id || !conv.campaign_review?.review_id) {
      fail("CONVERT_FAILED", `convert 未返回线索 id / 复盘记录：${JSON.stringify(conv).slice(0, 300)}`);
    }
    const reconv = runCli([
      "convert",
      "--db",
      dbPath,
      "--signal",
      signalPath,
      "--campaign",
      campaignName,
      "--at",
      capturedAt,
    ]);
    const lookupByReview = runCli(["lookup", "--db", dbPath, "--review", conv.campaign_review.review_id]);
    const lookupByLead = runCli(["lookup", "--db", dbPath, "--lead", conv.lead_id]);
    const lookupBySignalRef = runCli(["lookup", "--db", dbPath, "--signal-ref", conv.lead.signal_ref]);

    const chainOk = (res) =>
      res?.ok === true &&
      res.chain?.signal?.event === conv.signal.event &&
      res.chain?.lead?.lead_id === conv.lead_id &&
      res.chain?.campaign?.id === conv.campaign.id &&
      res.chain?.review?.review_id === conv.campaign_review.review_id;

    const receipt = {
      schema: "marketing-signal-to-lead-campaign-receipt/v1",
      story: "us-mkt-signal-to-lead-campaign",
      scenario: "acc-mkt-chain-2",
      receipt_date: shanghaiDate(capturedAt),
      captured_at: capturedAt,
      captured_at_local: shanghaiLocal(capturedAt),
      provenance,
      signal: {
        upstream: upstream.rawSignal,
        normalized: conv.signal,
      },
      lead: conv.lead,
      campaign: {
        campaign_id: conv.campaign.id,
        name: conv.campaign.name,
        created_at: conv.campaign.created_at,
        created: conv.campaign.created,
        lead_count: conv.campaign_review.lead_count,
        by_status: conv.campaign_review.by_status,
      },
      campaign_review: conv.campaign_review,
      segments: {
        signal: {
          source: conv.signal.source,
          entity: conv.signal.entity,
          event: conv.signal.event,
          date: conv.signal.date,
          fingerprint: conv.signal.fingerprint,
          signal_ref: conv.signal.signal_ref,
        },
        lead: {
          lead_id: conv.lead.lead_id,
          name: conv.lead.name,
          status: conv.lead.status,
          status_label: conv.lead.status_label,
          signal_ref: conv.lead.signal_ref,
          campaign_id: conv.lead.campaign_id,
        },
        campaign: {
          campaign_id: conv.campaign.id,
          name: conv.campaign.name,
          review_id: conv.campaign_review.review_id,
          lead_count: conv.campaign_review.lead_count,
          by_status: conv.campaign_review.by_status,
          generated_at: conv.campaign_review.generated_at,
        },
      },
      lookup: {
        readback_note: "独立 CLI 子进程重新打开同一个 SQLite 文件回查（非同一进程缓存）",
        by_review_id: {
          ok: lookupByReview.ok,
          matched: chainOk(lookupByReview),
          lead_id: lookupByReview.lookup?.lead_id ?? null,
          campaign_id: lookupByReview.lookup?.campaign_id ?? null,
          review_id: lookupByReview.lookup?.review_id ?? null,
          signal_ref: lookupByReview.lookup?.signal_ref ?? null,
        },
        by_lead_id: {
          ok: lookupByLead.ok,
          matched: chainOk(lookupByLead),
          review_id: lookupByLead.lookup?.review_id ?? null,
          signal_fingerprint: lookupByLead.chain?.signal?.fingerprint ?? null,
        },
        by_signal_ref: {
          ok: lookupBySignalRef.ok,
          matched: chainOk(lookupBySignalRef),
          lead_id: lookupBySignalRef.lookup?.lead_id ?? null,
        },
      },
      invariants: {
        reconvert_deduplicated: reconv.deduplicated === true,
        reconvert_same_lead_id: reconv.lead_id === conv.lead_id,
        reconvert_same_review_id: reconv.campaign_review?.review_id === conv.campaign_review.review_id,
        lead_count_after_reconvert: reconv.campaign_review?.lead_count ?? null,
        lookup_by_review_id_matched: chainOk(lookupByReview),
        lookup_by_lead_id_matched: chainOk(lookupByLead),
        lookup_by_signal_ref_matched: chainOk(lookupBySignalRef),
      },
    };

    if (!receipt.invariants.reconvert_deduplicated || !receipt.invariants.reconvert_same_lead_id) {
      fail("IDEMPOTENCY_BROKEN", `重复转换未幂等：${JSON.stringify(receipt.invariants)}`);
    }
    if (!receipt.invariants.lookup_by_review_id_matched || !receipt.invariants.lookup_by_lead_id_matched) {
      fail("LOOKUP_MISMATCH", `回查三段不一致：${JSON.stringify(receipt.lookup)}`);
    }

    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify(receipt, null, 2) + "\n");
    console.log(
      JSON.stringify({
        ok: true,
        receipt: path.relative(ROOT, outPath),
        receipt_date: receipt.receipt_date,
        captured_at: receipt.captured_at,
        signal: `${conv.signal.source} · ${conv.signal.event} · ${conv.signal.date}`,
        lead_id: conv.lead_id,
        campaign_id: conv.campaign.id,
        review_id: conv.campaign_review.review_id,
      }),
    );
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(`capture-marketing-lead-campaign: FAILED: ${err?.stack || err}`);
  process.exit(2);
});