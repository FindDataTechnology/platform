// meeting-stt adapter v1.0.0
// 契约：音频(base64) + 端点 → { ok, text }；端点未配置/不可用时显式降级为 chat-only，不伪造听懂。
export async function transcribe(audioBase64, opts = {}) {
  const url = opts.url || process.env.MEETING_STT_URL || "";
  if (!url) return { ok: false, reason: "not_configured", fallback: "chat-only" };
  const token = opts.token || process.env.MEETING_STT_TOKEN || "";
  try {
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), opts.timeoutMs || 8000);
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: "Bearer " + token } : {}) },
      body: JSON.stringify({ audio: audioBase64, format: "wav" }),
      signal: ctrl.signal,
    });
    clearTimeout(to);
    if (!res.ok) return { ok: false, reason: "http_" + res.status, fallback: "chat-only" };
    const data = await res.json();
    const text = String(data.text || "").trim();
    if (!text) return { ok: false, reason: "empty_transcript", fallback: "chat-only" };
    return { ok: true, text };
  } catch (e) {
    return { ok: false, reason: String(e.message || e), fallback: "chat-only" };
  }
}

export function status(opts = {}) {
  const url = opts.url || process.env.MEETING_STT_URL || "";
  return url ? { enabled: true, mode: "stt+chat" } : { enabled: false, mode: "chat-only" };
}
