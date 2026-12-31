// close-acp-memory-loop D2: session-start recall for the ACP lane.
//
// The ACP path has no hook into the harness' session start, and fd-memory's MCP
// `initialize` returns no `instructions` (measured 2026-12-30), so "the recent
// notes are brought along" only ever happened if the agent volunteered a tool
// call. This module pulls a bounded digest BEFORE the first turn and hands the
// caller a block to prepend. It degrades in three steps and never throws:
//   mcp-recent → http-digest → absent
// Any failure leaves an empty string plus one warn line per level; a broken
// memory service must never break a conversation.

const DEFAULT_BUDGET_CHARS = 1200;
// 1200ms was too tight on a busy host: with the Tide pump issuing sessions
// every 15s the same call that answers in ~70ms idle occasionally aborted and
// the turn opened with no recall at all (measured 2026-12-30). 2500ms keeps the
// turn-latency cost invisible while leaving room for queueing.
const DEFAULT_TIMEOUT_MS = 2500;
const DEFAULT_LIMIT = 8;

function takeWithinBudget(lines, budget) {
  const out = [];
  let used = 0;
  for (const line of lines) {
    if (used + line.length + 1 > budget) {
      if (out.length === 0) out.push(line.slice(0, Math.max(0, budget - 20)) + "…");
      break;
    }
    out.push(line);
    used += line.length + 1;
  }
  return out;
}

// MCP streamable-http answers either JSON or SSE depending on the server; accept
// both so the probe is not pinned to one transport shape.
async function parseMcpResponse(res) {
  const contentType = res.headers?.get?.("content-type") ?? "";
  if (contentType.includes("text/event-stream")) {
    const text = await res.text();
    const dataLines = text.split("\n").filter((l) => l.startsWith("data:"));
    if (dataLines.length === 0) throw new Error("empty SSE");
    return JSON.parse(dataLines[dataLines.length - 1].slice(5).trim());
  }
  return res.json();
}

function textOfToolResult(payload) {
  const content = payload?.result?.content;
  if (Array.isArray(content)) {
    return content.filter((c) => c?.type === "text" && c.text).map((c) => String(c.text)).join("\n");
  }
  return "";
}

// fd-memory's memory_recent answers with a JSON document (`{pages:[...]}`), not
// prose — measured 2026-12-30. Dumping raw JSON into a prompt burns the budget on
// braces and quotes, so render the same facts as one bullet per page and fall
// back to the raw text when the shape is anything else.
// 「这份 body 是不是 recall 的 JSON 信封」——必须和「有没有条目」分开判。
// 2026-12-31 生产实测：pages 为空时 bulletsFromRecallJson 返回 null，旧代码当成
// 「不是 JSON、走 raw 文本」，于是把 `{ "pages": [], "total": 0 }` 这 6 行原样
// 当成「岗位记忆」塞进首轮 prompt（preface source=mcp-recent entries=6
// chars=173，而真实召回是 0 条）。空召回于是被包装成了「有记忆」。
export function recallEnvelope(body) {
  let parsed;
  try { parsed = JSON.parse(String(body ?? "")); } catch { return null; }
  if (!parsed || typeof parsed !== "object") return null;
  const pages = Array.isArray(parsed.pages) ? parsed.pages : (Array.isArray(parsed) ? parsed : null);
  if (!pages) return null;
  return { pages, observations: Array.isArray(parsed.observations) ? parsed.observations : null, total: parsed.total ?? null };
}

export function bulletsFromRecallJson(body) {
  const env = recallEnvelope(body);
  if (!env) return null;
  const pages = env.pages;
  if (pages.length === 0) return null;
  return pages.map((page) => {
    const title = String(page?.title ?? page?.path ?? "").replace(/\s+/g, " ").trim().slice(0, 140);
    const when = String(page?.updated_at ?? "").slice(0, 10);
    const kind = String(page?.type ?? "note");
    const tier = page?.tier ? ` · ${page.tier}` : "";
    const where = page?.path ? ` · ${page.path}` : "";
    return `- [${kind}] ${title}${when ? `（${when}）` : ""}${tier}${where}`;
  });
}

export function renderPrefaceMarkdown(body, { source, entries }) {
  const trimmed = String(body ?? "").trim();
  if (!trimmed) return "";
  return [
    "## 岗位记忆（开场召回 · fd-memory" + (source === "mcp-recent" ? " · 最近条目" : "") + "）",
    "",
    trimmed,
    "",
    `> 平台在首轮注入 ${entries} 条最近记忆。需要更早的内容用 memory_query 检索，需要全文用 memory_read_page。`,
  ].join("\n");
}

export async function buildMemoryPreface({
  url,
  token,
  budget = DEFAULT_BUDGET_CHARS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  limit = DEFAULT_LIMIT,
  fetchImpl = fetch,
  log = console,
} = {}) {
  const base = String(url || "").replace(/\/+$/, "");
  const auth = String(token || "");
  const budgetChars = Math.max(200, Number(budget) || DEFAULT_BUDGET_CHARS);
  if (!base || !auth) {
    // 端点和令牌都缺时旧实现静默返回空 preface，线上看起来和「召回为空」一模一样
    // （close-acp-memory-loop 5.4）。留一行，让缺席有名字。
    log.warn?.("[agent-runner] memory preface: no memory endpoint or token — recall skipped");
    return { text: "", source: "absent", entries: 0, chars: 0 };
  }

  const withTimeout = async (fn) => {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = setTimeout(() => controller?.abort(), Math.max(200, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));
    try {
      return await fn(controller?.signal);
    } finally {
      clearTimeout(timer);
    }
  };

  // 1) MCP tools/call memory_recent — the same surface the agent gets.
  try {
    const body = await withTimeout(async (signal) => {
      const res = await fetchImpl(`${base}/mcp`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${auth}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: "memory_recent", arguments: { limit } },
        }),
        signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return textOfToolResult(await parseMcpResponse(res));
    });
    const envelope = recallEnvelope(body);
    const bullets = bulletsFromRecallJson(body);
    // 三种 body 必须分开：① 有 page → bullets；② JSON 信封但 pages 空 → 空召回
    // （绝不把信封当记忆）；③ 非 JSON 的散文 → 按行取用。
    const lines = bullets
      ? takeWithinBudget(bullets, budgetChars)
      : envelope
        ? []
        : takeWithinBudget(body.split("\n").map((l) => l.trimEnd()).filter(Boolean), budgetChars);
    if (lines.length > 0) {
      const text = renderPrefaceMarkdown(lines.join("\n"), { source: "mcp-recent", entries: lines.length });
      return { text, source: "mcp-recent", entries: lines.length, chars: text.length };
    }
    log.warn?.(
      envelope
        ? `[agent-runner] memory preface: recall empty (pages=${envelope.pages.length}, observations=${envelope.observations?.length ?? "-"}) — trying /digest`
        : "[agent-runner] memory preface: memory_recent returned no text — trying /digest",
    );
  } catch (e) {
    log.warn?.(`[agent-runner] memory preface: memory_recent failed (${e?.message || e}) — trying /digest`);
  }

  // 2) Server-rendered digest, when the service exposes one.
  try {
    const body = await withTimeout(async (signal) => {
      const res = await fetchImpl(`${base}/digest?budget=${budgetChars}`, {
        headers: { authorization: `Bearer ${auth}`, accept: "application/json" },
        signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = await res.json();
      return String(payload?.text ?? payload?.digest ?? payload?.markdown ?? "");
    });
    const lines = takeWithinBudget(body.split("\n").map((l) => l.trimEnd()).filter(Boolean), budgetChars);
    if (lines.length > 0) {
      const text = renderPrefaceMarkdown(lines.join("\n"), { source: "http-digest", entries: lines.length });
      return { text, source: "http-digest", entries: lines.length, chars: text.length };
    }
    log.warn?.("[agent-runner] memory preface: /digest empty — no recall this turn");
  } catch (e) {
    log.warn?.(`[agent-runner] memory preface: /digest failed (${e?.message || e}) — no recall this turn`);
  }

  return { text: "", source: "absent", entries: 0, chars: 0 };
}
