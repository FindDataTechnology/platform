// intro-corpus knowledge adapter v1.0.0
// 固定语料仍是权威；本 adapter 仅在显式开启且固定语料未命中时查永忆/知库 MCP HTTP。
export async function queryKnowledge(text, opts = {}) {
  if (opts.enabled === false || (opts.enabled === undefined && process.env.KNOWLEDGE_ENABLED !== "1")) {
    return { ok: false, reason: "disabled", fallback: "corpus-followup" };
  }
  const url = opts.url || process.env.KNOWLEDGE_MCP_URL || "http://127.0.0.1:7391/mcp/fd-memory";
  try {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), opts.timeoutMs || 6000);
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "memory_query", arguments: { q: String(text || ""), limit: 3 } } }),
      signal: ctrl.signal,
    });
    clearTimeout(to);
    if (!res.ok) return { ok: false, reason: "http_" + res.status, fallback: "corpus-followup" };
    const raw = await res.text();
    let data;
    try { data = JSON.parse(raw); } catch (_e) { return { ok: false, reason: "non_json_response", fallback: "corpus-followup" }; }
    const payload = data.result?.structuredContent || data.result || data;
    const results = Array.isArray(payload.results) ? payload.results : [];
    if (!results.length) return { ok: false, reason: "no_hits", fallback: "corpus-followup" };
    return { ok: true, source: "fd-memory", hits: results.slice(0, 3) };
  } catch (e) {
    return { ok: false, reason: String(e.message || e), fallback: "corpus-followup" };
  }
}
