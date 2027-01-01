// ── Facet 交流中心 — resolved 结论晋升永忆（openspec: add-facet-comm-center 2.2）
//
// `agent_messages` 是账本；一条 request/ask/handoff/delegate 被 resolve 时写下
// 的 `resolution` 就是这次卡点的事实结论。本层把它升级成永忆（fd-memory）的
// 一条 `type=note` 页，并带 `metadata.message_id` 锚——幂等、可重试、可 supersede。
//
// 三条纪律（都来自 design §3.4 与 spec「晋升幂等与降级开放」）：
//   1. 只晋升「候选」：form ∈ {request,ask,handoff,delegate} && state=resolved &&
//      resolution 非空。notice（纯通报）、未结、空结案一律不写。
//   2. 先查后写：写前用 `memory_query` 按 metadata 锚查一次；命中即 skip，
//      重试同一张卡不会写出第二页。
//   3. degrade-open：没配 CELL_MEMORY_*、铸令牌失败、写失败都只返回
//      `{ok:false, ...}`，**永不 throw**——晋升失败绝不能让 resolve 回滚。
//
// 无 IO 的纯函数（promotionCandidate）可直接 node --test；IO 面通过 deps.memory
// 注入缝（假 client 记录调用），测试不连网。

import { cellMemoryConfig, personTokenFor } from "@finddatatechnology/yongyi-client";

/** 需要 result 义务的形式才值得沉淀；notice/topic/alert 是通报，不是结论。 */
export const PROMOTABLE_FORMS = Object.freeze(["request", "ask", "handoff", "delegate"]);

export const TITLE_CAP = 80;
export const BODY_CAP = 4000;
export const REFS_CAP = 8;

const OWNER_ORDER = ["FACET_OWNER_EMAIL", "NOTIFY_OWNER_EMAIL"];

function clip(s, cap) {
  const t = String(s ?? "").trim();
  return t.length <= cap ? t : `${t.slice(0, cap - 1)}…`;
}

function addrOf(addr) {
  if (!addr) return "unknown";
  if (typeof addr === "string") return addr;
  if (addr.kind && addr.id != null) return `${addr.kind}:${addr.id}`;
  return "unknown";
}

/**
 * 纯函数：一条消息值不值得晋升、晋升成什么。
 * → null | {title, body, metadata}
 *
 * metadata 只放 scalar / array-of-scalar（永忆 `memory_write_page.metadata`
 * 的约束）；锚是 source + message_id 这一对，幂等查询就查这一对。
 */
export function promotionCandidate(msg, { now = Date.now() } = {}) {
  if (!msg || typeof msg !== "object") return null;
  if (!PROMOTABLE_FORMS.includes(String(msg.form ?? ""))) return null;
  if (msg.state !== "resolved") return null;
  const resolution = String(msg.resolution ?? "").trim();
  if (!resolution) return null;

  const title = clip(`[交流中心] ${String(msg.title ?? "").trim()}`, TITLE_CAP);
  const refs = Array.isArray(msg.refs) ? msg.refs.filter(Boolean).slice(0, REFS_CAP) : [];
  const body = clip(
    [
      resolution,
      "",
      `${addrOf(msg.from)} → ${addrOf(msg.to)}`,
      `thread: ${msg.threadId ?? "(none)"}`,
      refs.length ? `refs: ${refs.join(", ")}` : "refs: (none)",
    ].join("\n"),
    BODY_CAP,
  );

  const metadata = {
    source: "agent_messages",
    message_id: String(msg.id ?? ""),
    thread_id: String(msg.threadId ?? ""),
    form: String(msg.form ?? ""),
    refs,
    as_of: new Date(Number(now) || Date.now()).toISOString(),
  };
  return { title, body, metadata };
}

/** memory_query 的返回形状有几种（数组 / {results} / {count} / {found}），统一成命中数。 */
export function queryHits(res) {
  if (res == null) return 0;
  if (Array.isArray(res)) return res.length;
  if (typeof res === "object") {
    for (const key of ["results", "pages", "items", "hits", "matches"]) {
      if (Array.isArray(res[key])) return res[key].length;
    }
    if (Number.isFinite(res.count)) return Number(res.count);
    if (res.found === true) return 1;
    if (res.page) return 1;
  }
  return 0;
}

function errorText(e) {
  return String(e?.message ?? e ?? "unknown error").slice(0, 300);
}

function ownerEmailFor(env) {
  for (const key of OWNER_ORDER) {
    const v = String(env?.[key] ?? "").trim();
    if (v) return v;
  }
  return "owner@local";
}

/**
 * MCP 的失败**不一定 throw**：FastMCP 把业务错误包成 `{content:[{type:"text"}], isError:true}`
 * （`lib/action-executor.js` 同一形态）。若只看文本，一次被拒的 `memory_write_page`
 * 会被读成 `{ok:true, page:{error}}`——"写失败必须返回 ok:false" 的判据就此静默失效。
 * 所以 isError 一律转成 throw，交给 promoteResolvedMessage 的 catch 变成 `{ok:false, error}`。
 */
export function toolResultJson(res) {
  const text = Array.isArray(res?.content)
    ? res.content.find((c) => c?.type === "text")?.text
    : null;
  if (res?.isError) {
    throw new Error(String(text ?? "").trim() || "MCP tool returned isError");
  }
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return { text: String(text) };
  }
}

async function callToolJson(client, name, args) {
  const res = await client.callTool({ name, arguments: args });
  return toolResultJson(res);
}

/**
 * 默认永忆 client：StreamableHTTP MCP（`${cfg.url}/mcp`）+ person 令牌，
 * 与 `server/observe-tap.js` / `memory-promote.js` 同一套连接与令牌铸造。
 * 只有在没有注入 deps.memory 时才走到这里，所以测试不碰网络。
 */
export async function memoryClientFromMcp(cfg, env = process.env) {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StreamableHTTPClientTransport } = await import(
    "@modelcontextprotocol/sdk/client/streamableHttp.js"
  );
  const token = await personTokenFor(cfg, ownerEmailFor(env));
  const transport = new StreamableHTTPClientTransport(
    new URL(`${String(cfg.url).replace(/\/+$/, "")}/mcp`),
    { requestInit: { headers: { authorization: `Bearer ${token}` } } },
  );
  const client = new Client({ name: "facet-agent-message-promote", version: "1.0.0" }, { capabilities: {} });
  await client.connect(transport);
  return {
    async query(args) {
      return callToolJson(client, "memory_query", args);
    },
    async writePage(args) {
      return callToolJson(client, "memory_write_page", args);
    },
    async close() {
      await client.close().catch(() => {});
    },
  };
}

/**
 * 有界等待：`facet msg resolve` 是账本的主要写路径，`await` 一个挂住的永忆会把
 * 「结案」一起挂住（undici 的 fetch 默认没有整体超时，最长可到分钟级）。
 * 超时只让晋升降级，不抛到 resolve。
 */
function withTimeout(promise, ms, label) {
  const budget = Number(ms);
  if (!(budget > 0)) return promise;
  // 输掉竞速的那一边之后若 reject，不能变成 unhandledRejection。
  promise.catch(() => {});
  let timer = null;
  const guard = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error(`${label} timed out after ${budget}ms`);
      err.code = "promote_timeout";
      reject(err);
    }, budget);
    // 不让守护计时器单独拖着进程不退。
    timer.unref?.();
  });
  return Promise.race([promise, guard]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/**
 * 晋升一条已结案的消息到永忆。永不 throw。
 *   → {ok:true, page}                     写成功
 *   → {ok:true, skipped:"already_promoted"} 幂等命中
 *   → {ok:false, skipped:"not_eligible"|"no_memory_config"|"disabled"}
 *   → {ok:false, error}
 *
 * deps.memory 是注入缝，形状：
 *   { query({q, filter}) → ... , writePage({type,title,body,metadata}) → page }
 */
export async function promoteResolvedMessage(
  msg,
  { memory = null, env = process.env, now = Date.now(), log = null } = {},
) {
  const candidate = promotionCandidate(msg, { now });
  if (!candidate) return { ok: false, skipped: "not_eligible" };
  if (String(env?.FACET_MSG_PROMOTE ?? "") === "0") return { ok: false, skipped: "disabled" };

  const timeoutMs = Number(env?.FACET_MSG_PROMOTE_TIMEOUT_MS ?? 5000);
  let client = memory;
  try {
    if (!client) {
      const cfg = cellMemoryConfig(env);
      if (!cfg) return { ok: false, skipped: "no_memory_config" };
      client = await withTimeout(memoryClientFromMcp(cfg, env), timeoutMs, "memory client connect");
    }
  } catch (e) {
    // 铸令牌 / 连 MCP 失败：degrade-open，不回滚 resolve。
    try {
      log?.warn?.(`[agent-message-promote] memory client unavailable: ${errorText(e)}`);
    } catch { /* logging never throws */ }
    return { ok: false, error: errorText(e) };
  }

  try {
    const promote = (async () => {
      const hits = queryHits(
        await client.query({
          q: candidate.metadata.message_id,
          filter: {
            metadata: { source: "agent_messages", message_id: candidate.metadata.message_id },
          },
        }),
      );
      if (hits > 0) return { ok: true, skipped: "already_promoted" };

      const page = await client.writePage({
        type: "note",
        title: candidate.title,
        body: candidate.body,
        metadata: candidate.metadata,
      });
      return { ok: true, page: page ?? null };
    })();
    return await withTimeout(promote, timeoutMs, "promotion");
  } catch (e) {
    try {
      log?.warn?.(`[agent-message-promote] promote failed: ${errorText(e)}`);
    } catch { /* logging never throws */ }
    return { ok: false, error: errorText(e) };
  } finally {
    // 注入的 client 归调用方所有；只有我们自建的那条才关，且关失败也不能 throw、
    // 更不能二次挂住（关闭本身同样有界）。
    if (!memory) {
      try {
        await withTimeout(Promise.resolve(client?.close?.()), 1000, "memory client close");
      } catch { /* closing never throws */ }
    }
  }
}
