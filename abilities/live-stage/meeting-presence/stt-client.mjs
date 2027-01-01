// 转写客户端：发 WAV 到「OpenAI 兼容的 /v1/audio/transcriptions」，拿回文字。
//
// 这是**平台 voice 路由的唯一权威实现**的客户端侧：
//   paas: server/routes/voice.js → transcribeBuffer() → POST {VOICE_API_BASE}/v1/audio/transcriptions
//   gateway: gateway/zhiyu/meeting-agent-routes.js → voiceForward.transcribe()（同一函数）
// 两边都已经在用同一条上游。这里不重复实现上游调用，只做三件平台没做的事：
//   ① 容器体检（实测被拒的形状直接拦住，不让它把共享音频账号打挂一分钟）
//   ② 结果归一（{ok,text} / {ok:false,reason,fallback}）
//   ③ 端点可缺省：未配置时显式返回 chat-only，绝不假装听懂
//
// 端点两种都支持：
//   • 平台 voice 路由：POST {base}/api/voice/transcriptions（multipart `file`，需用户/machine 凭据）
//   • OpenAI 兼容上游：POST {base}/v1/audio/transcriptions（multipart `file` + Bearer key）
// 走哪个由 base 里是否带 /api/voice 决定，不靠猜。

/** 实测被上游拒绝的容器（与 server/voice-containers.js 的 REJECTED_AUDIO_CONTAINERS 同步）。 */
export const REJECTED_CONTAINERS = Object.freeze(["webm", "ogg", "mp4-fragmented"]);
export const ACCEPTED_LABEL = "WAV / MP3 / M4A";

const EBML = [0x1a, 0x45, 0xdf, 0xa3];
const ascii = (b, at, len) => (at + len > b.length ? "" : String.fromCharCode(...b.subarray(at, at + len)));

/**
 * 用文件头分类容器。只认出**实测过**的形状；认不出返回 "unknown" 并放行，
 * 因为比上游更严的闸会拒掉上游本来能收的音频。
 */
export function sniffContainer(buf) {
  if (!buf || buf.length < 12) return "unknown";
  if (ascii(buf, 0, 4) === "RIFF" && ascii(buf, 8, 4) === "WAVE") return "wav";
  if (ascii(buf, 0, 4) === "OggS") return "ogg";
  if (EBML.every((b, i) => buf[i] === b)) return "webm";
  if (ascii(buf, 0, 3) === "ID3") return "mp3";
  if (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0) return "mp3";
  if (ascii(buf, 4, 4) === "ftyp") return isFragmentedMp4(buf) ? "mp4-fragmented" : "mp4";
  return "unknown";
}

function isFragmentedMp4(buf, limit = 4 * 1024 * 1024) {
  let at = 0;
  const end = Math.min(buf.length, limit);
  while (at + 8 <= end) {
    let size = (buf[at] << 24) | (buf[at + 1] << 16) | (buf[at + 2] << 8) | buf[at + 3];
    const type = ascii(buf, at + 4, 4);
    if (type === "moof") return true;
    if (type === "moov") {
      const body = Math.min(size > 8 ? size : 0, end - at);
      for (let i = at + 8; i + 4 <= at + body; i++) {
        if (buf[i] === 0x6d && buf[i + 1] === 0x76 && buf[i + 2] === 0x65 && buf[i + 3] === 0x78) return true;
      }
    }
    size = size >>> 0;
    if (size < 8) return false;
    at += size;
  }
  return false;
}

/**
 * 端点解析：显式参数 > 环境变量。返回 {url, kind} 或 null。
 *
 * 三种端点形状，按 URL 自身判断，不靠猜：
 *   • 会议 utterance 路由（已是完整端点，不收 transcription 后缀）：kind='meeting'，字段 `audio`
 *   • 平台 voice 路由（以 /api/voice 结尾）：kind='platform'，补 /transcriptions，字段 `file`
 *   • OpenAI 兼容上游：kind='openai'，补 /v1/audio/transcriptions，字段 `file`
 */
export function resolveEndpoint(opts = {}) {
  const raw = String(opts.url || process.env.MEETING_STT_URL || "").trim();
  if (!raw) return null;
  const base = raw.replace(/\/+$/, "");
  if (/\/meetings\/[^/]+\/utterance$/.test(base)) return { url: base, kind: "meeting" };
  const kind = /\/api\/voice$/.test(base) ? "platform" : "openai";
  const url = kind === "platform"
    ? base + "/transcriptions"
    : base.endsWith("/v1/audio/transcriptions") ? base : base + "/v1/audio/transcriptions";
  return { url, kind };
}

/** 当前是否具备转写条件（用于 status()/开会前的 honest 提示）。 */
export function sttStatus(opts = {}) {
  const ep = resolveEndpoint(opts);
  if (!ep) return { enabled: false, mode: "chat-only", reason: "not_configured" };
  return { enabled: true, mode: "stt+chat", endpoint: ep.kind };
}

/**
 * 转写一段音频。
 * audio: Buffer（推荐 WAV/PCM）或 base64 字符串
 * 返回 { ok:true, text, keySource? } 或 { ok:false, reason, fallback:'chat-only', container? }
 */
export async function transcribe(audio, opts = {}) {
  const ep = resolveEndpoint(opts);
  if (!ep) return { ok: false, reason: "not_configured", fallback: "chat-only" };

  const buf = Buffer.isBuffer(audio) ? audio : Buffer.from(String(audio || ""), "base64");
  if (!buf.length) return { ok: false, reason: "empty_audio", fallback: "chat-only" };

  const container = sniffContainer(buf.subarray(0, 4096));
  if (REJECTED_CONTAINERS.includes(container)) {
    // 不发上游：这种形状会 400 并让共享账号退轮转约一分钟，代价由所有人承担。
    return { ok: false, reason: "unsupported_container", container, accepted: ACCEPTED_LABEL, fallback: "chat-only" };
  }

  const token = opts.token || process.env.MEETING_STT_TOKEN || "";
  const headers = {};
  if (token) headers.authorization = "Bearer " + token;
  // 平台路由的 machine 门（gateway 与 paas 都用这一对头）
  const secret = opts.gatewaySecret || process.env.MEETING_GATEWAY_SECRET || "";
  const actor = opts.actorEmail || process.env.MEETING_ACTOR_EMAIL || "";
  if (secret) headers["x-cloud-gateway-secret"] = secret;
  if (actor) headers["x-actor-email"] = actor;

  const form = new FormData();
  const mime = container === "wav" ? "audio/wav" : "application/octet-stream";
  // 字段名随端点走：OpenAI 兼容与 platform /api/voice 收 `file`，
  // 会议 utterance 路由收 `audio`（gateway/zhiyu/meeting-agent-routes.js）。
  // 字段名错了上游回 400 "field `file` is required"，看起来像音频坏了，很难查。
  const field = opts.field || (ep.kind === "meeting" ? "audio" : "file");
  form.append(field, new Blob([buf], { type: mime }), opts.filename || "segment.wav");
  if (opts.model) form.append("model", opts.model);

  const ctrl = new AbortController();
  const timeoutMs = opts.timeoutMs || 120_000;
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(ep.url, { method: "POST", headers, body: form, signal: ctrl.signal });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      return { ok: false, reason: "http_" + res.status, detail: body.slice(0, 200), fallback: "chat-only" };
    }
    const data = await res.json().catch(() => null);
    if (!data) return { ok: false, reason: "upstream_malformed", fallback: "chat-only" };
    const text = String(data.text || "").trim();
    if (!text) return { ok: false, reason: "empty_transcript", fallback: "chat-only" };
    const out = { ok: true, text, container };
    if (data.keySource) out.keySource = data.keySource;
    return out;
  } catch (e) {
    const aborted = e?.name === "AbortError";
    return { ok: false, reason: aborted ? "timeout" : String(e?.message || e), fallback: "chat-only" };
  } finally {
    clearTimeout(timer);
  }
}
