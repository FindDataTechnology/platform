// capture-minutes — AI minutes for a finished voice capture (capture-minutes).
//
// One job: turn the merged transcript into a compact, structured meeting note
// (overview, key points, decisions, action items, follow-ups) and a Markdown
// rendering that can travel into a Zhiyu topic as one message.
//
// Three constraints are load-bearing:
//   1. GROUNDED. The model may only reorganise what the transcript says. Empty
//      sections stay empty; owners/deadlines are blank unless actually spoken.
//   2. PARSEABLE. Output is one JSON object; a malformed answer is an explicit
//      `minutes_unparseable` failure, never a half-filled note presented as real.
//   3. INJECTABLE. The chat caller and the lane resolver are passed in, so the
//      route uses the deployment's model lane while tests use a stub — no HTTP
//      and no key are needed to prove the prompt/parse/storage chain.

import { redactDetail } from "../lib/error-redaction.js";

export const MINUTES_LIMITS = Object.freeze({
  markdownChars: 32_000,
  titleChars: 120,
  overviewChars: 2_000,
  keyPoints: 8,
  decisions: 8,
  actionItems: 10,
  followUps: 6,
  itemChars: 400,
  directTranscriptChars: 24_000,
  mapChunkChars: 9_000,
  mapMaxChunks: 12,
  finalTranscriptChars: 30_000,
  notesChars: 24_000,
});

export class MinutesError extends Error {
  constructor(code, status, message) {
    super(message || code);
    this.name = "MinutesError";
    this.code = code;
    this.status = status;
  }
}

function clampText(value, max) {
  return String(value ?? "").trim().slice(0, max);
}

function collapse(value, max) {
  return clampText(String(value ?? "").replace(/\s+/g, " "), max);
}

function asStringList(value, maxItems, maxChars = MINUTES_LIMITS.itemChars) {
  const raw = Array.isArray(value) ? value : typeof value === "string" && value.trim() ? [value] : [];
  const out = [];
  for (const item of raw) {
    const text = collapse(typeof item === "string" ? item : item?.text ?? item?.point ?? item?.title ?? "", maxChars);
    if (text) out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
}

function asActionItems(value) {
  const raw = Array.isArray(value) ? value : value && typeof value === "object" ? [value] : [];
  const out = [];
  for (const item of raw) {
    if (typeof item === "string") {
      const task = collapse(item, MINUTES_LIMITS.itemChars);
      if (task) out.push({ task, owner: "", due: "" });
    } else if (item && typeof item === "object") {
      const task = collapse(item.task ?? item.title ?? item.text ?? item.item ?? "", MINUTES_LIMITS.itemChars);
      if (!task) continue;
      out.push({
        task,
        owner: collapse(item.owner ?? item.assignee ?? "", 80),
        due: collapse(item.due ?? item.deadline ?? item.when ?? "", 80),
      });
    }
    if (out.length >= MINUTES_LIMITS.actionItems) break;
  }
  return out;
}

function formatClock(totalSeconds) {
  const sec = Math.max(0, Math.round(Number(totalSeconds) || 0));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${m}:${String(s).padStart(2, "0")}`;
}

function speakerLabel(speaker, owner) {
  const raw = clampText(speaker, 80);
  if (!raw) return "";
  const lower = raw.toLowerCase();
  if (owner && lower === String(owner).trim().toLowerCase()) return "我";
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(raw)) return raw.split("@")[0];
  return raw;
}

/** The transcript as prompt lines: `[mm:ss] speaker: text`, segment by segment. */
export function buildMinutesTranscript(capture, view = null) {
  const merged = view?.merged ?? null;
  const segs = Array.isArray(merged?.segments) ? merged.segments : [];
  const lines = [];
  for (const seg of segs) {
    const text = String(seg?.text ?? "").trim().slice(0, 200_000);
    if (!text) continue;
    const at = formatClock((Number(seg?.startMs) || 0) / 1000);
    const who = speakerLabel(seg?.speaker, capture?.owner);
    lines.push({ startMs: Number(seg?.startMs) || 0, speaker: who, text, line: who ? `[${at}] ${who}：${text}` : `[${at}] ${text}` });
  }
  if (!lines.length) {
    const fallback = String(capture?.mergedText ?? "").trim().slice(0, 200_000);
    if (fallback) lines.push({ startMs: 0, speaker: "", text: fallback, line: `[0:00] ${fallback}` });
  }
  const durationSeconds = Math.max(
    ...lines.map((l) => Math.round(l.startMs / 1000) + 1),
    Math.round(Number(capture?.used?.minutes ?? 0) * 60),
    0,
  );
  const speakers = new Set(lines.map((l) => l.speaker).filter(Boolean));
  return {
    text: lines.map((l) => l.line).join("\n"),
    lines,
    durationSeconds,
    speakerCount: speakers.size,
    charCount: lines.reduce((n, l) => n + l.text.length, 0),
  };
}

/** Split long transcripts on line boundaries into near-equal chunks. */
export function chunkTranscript(text, maxChars = MINUTES_LIMITS.mapChunkChars, maxChunks = MINUTES_LIMITS.mapMaxChunks) {
  const src = String(text ?? "");
  if (!src) return [];
  const count = Math.min(maxChunks, Math.max(1, Math.ceil(src.length / maxChars)));
  const size = Math.ceil(src.length / count);
  const chunks = [];
  let rest = src;
  while (rest && chunks.length < count) {
    if (chunks.length === count - 1 || rest.length <= size) {
      chunks.push(rest);
      break;
    }
    let cut = rest.lastIndexOf("\n", size);
    if (cut < Math.floor(size * 0.6)) cut = size;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n+/, "");
  }
  return chunks.filter((c) => c.trim());
}

function languageOf(minutes, explicit = null) {
  if (explicit === "en" || explicit === "zh-CN") return explicit;
  const sample = `${minutes.title ?? ""} ${minutes.overview ?? ""} ${(minutes.keyPoints ?? []).join(" ")}`;
  const cjk = (sample.match(/[\u4e00-\u9fff]/g) ?? []).length;
  return cjk >= 4 ? "zh-CN" : "en";
}

export function minutesToMarkdown(minutes, { durationSeconds = 0, language = null } = {}) {
  const lang = languageOf(minutes, language);
  const zh = lang === "zh-CN";
  const lines = [`# ${minutes.title || (zh ? "录音纪要" : "Recording minutes")}`, ""];
  const meta = [];
  if (durationSeconds > 0) meta.push(zh ? `录音 ${formatClock(durationSeconds)}` : `Duration ${formatClock(durationSeconds)}`);
  meta.push(zh ? "AI 整理，请核对关键信息" : "AI-generated — verify key facts");
  lines.push(`> ${meta.join(" · ")}`, "");
  if (minutes.overview) {
    lines.push(minutes.overview, "");
  }
  const section = (heading, items) => {
    if (!items?.length) return;
    lines.push(`## ${heading}`);
    for (const item of items) lines.push(`- ${item}`);
    lines.push("");
  };
  section(zh ? "要点" : "Key points", minutes.keyPoints);
  section(zh ? "决议" : "Decisions", minutes.decisions);
  if (minutes.actionItems?.length) {
    lines.push(`## ${zh ? "待办" : "Action items"}`);
    for (const a of minutes.actionItems) {
      const bits = [];
      if (a.owner) bits.push(zh ? `负责人：${a.owner}` : `owner: ${a.owner}`);
      if (a.due) bits.push(zh ? `截止：${a.due}` : `due: ${a.due}`);
      lines.push(`- [ ] ${a.task}${bits.length ? `（${bits.join("，")}）` : ""}`);
    }
    lines.push("");
  }
  section(zh ? "待跟进" : "Follow-ups", minutes.followUps);
  return lines.join("\n").trim();
}

function extractJson(content) {
  let text = String(content ?? "").trim();
  if (!text) return null;
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence) text = fence[1].trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

export function normalizeMinutes(raw, { fallbackTitle = "", language = null, durationSeconds = 0 } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new MinutesError("minutes_unparseable", 502, "the minutes model did not return a JSON object");
  }
  const title = collapse(raw.title ?? raw.subject ?? "", MINUTES_LIMITS.titleChars) || collapse(fallbackTitle, MINUTES_LIMITS.titleChars);
  const overview = clampText(raw.overview ?? raw.summary ?? raw.abstract ?? "", MINUTES_LIMITS.overviewChars);
  const keyPoints = asStringList(raw.keyPoints ?? raw.key_points ?? raw.points ?? raw.highlights, MINUTES_LIMITS.keyPoints);
  const decisions = asStringList(raw.decisions ?? raw.resolutions ?? raw.agreements, MINUTES_LIMITS.decisions);
  const actionItems = asActionItems(raw.actionItems ?? raw.action_items ?? raw.todos ?? raw.tasks);
  const followUps = asStringList(raw.followUps ?? raw.follow_ups ?? raw.questions ?? raw.risks, MINUTES_LIMITS.followUps);
  if (!overview && !keyPoints.length && !actionItems.length) {
    throw new MinutesError("minutes_unparseable", 502, "the minutes model returned no usable summary");
  }
  const normalized = { title, overview, keyPoints, decisions, actionItems, followUps };
  const lang = languageOf(normalized, language);
  normalized.language = lang;
  normalized.markdown = minutesToMarkdown(normalized, { durationSeconds, language: lang });
  return normalized;
}

const MAP_SYSTEM = [
  "你是会议录音整理助手。你会收到一段较长录音转写的其中一段。",
  "只依据转写原文提炼，不得补充、猜测或编造任何信息。",
  "保留说话人、数字、日期、专有名词和明确的分歧。",
  "输出简洁的中文要点列表（除非原文主要是其他语言），每条一行；没有实质内容的段落只写“（本段无实质信息）”。",
].join("\n");

function finalSystem(language) {
  const langRule = language === "en"
    ? "Write every value in English (the transcript is mainly English)."
    : "Use the transcript's main language for values; when it is Chinese, write Simplified Chinese.";
  return [
    "你是会议录音整理助手。根据给定转写或分段笔记，整理一份可直接阅读的会议纪要。",
    "硬规则：只使用给定内容，不编造；没有明确出现的决议、负责人、截止时间就留空或空数组；不要输出 Markdown，只输出一个 JSON 对象。",
    langRule,
    'JSON 结构：{"title":string,"overview":string,"keyPoints":string[],"decisions":string[],"actionItems":[{"task":string,"owner":string,"due":string}],"followUps":string[]}',
    "要求：title 8–24 字概括主题；overview 2–4 句话说明背景、结论与最关键的下一步；keyPoints 3–8 条；decisions 只放入已形成结论的事项；actionItems 只放入明确要做的下一步，owner/due 未提及则填空字符串；followUps 放未决问题或风险，没有则为空数组。",
  ].join("\n");
}

export function buildMinutesPrompt({ transcriptText, title = "", durationSeconds = 0, speakerCount = 0, notes = [], language = null }) {
  const meta = [
    title ? `会议标题：${title}` : null,
    durationSeconds > 0 ? `录音时长：${formatClock(durationSeconds)}` : null,
    speakerCount > 0 ? `说话人数：${speakerCount}` : null,
  ].filter(Boolean);
  const body = [];
  if (meta.length) body.push(meta.join("\n"), "");
  if (notes.length) {
    body.push("分段笔记（按时间顺序）：", notes.join("\n"), "");
    body.push("请把分段笔记合并为最终纪要；不要引入笔记之外的信息。");
  } else {
    const transcript = transcriptText.slice(0, MINUTES_LIMITS.finalTranscriptChars);
    body.push("转写正文：", transcript);
    if (transcriptText.length > transcript.length) body.push("", "（转写过长，以上为前部内容）");
  }
  return [
    { role: "system", content: finalSystem(language) },
    { role: "user", content: body.join("\n") },
  ];
}

export function buildMapPrompt(chunk, index, total) {
  return [
    { role: "system", content: MAP_SYSTEM },
    { role: "user", content: `第 ${index + 1}/${total} 段转写：\n${chunk}` },
  ];
}

function capNotes(notes) {
  const joined = notes.filter(Boolean).join("\n");
  if (joined.length <= MINUTES_LIMITS.notesChars) return joined;
  const half = Math.floor(MINUTES_LIMITS.notesChars / 2);
  return `${joined.slice(0, half)}\n…\n${joined.slice(-half)}`;
}

/**
 * Generate structured minutes from a capture + its merged view.
 * `callChat(messages, meta) -> Promise<string>` is injected.
 */
export async function generateCaptureMinutes({ capture, view, callChat, language = null, now = Date.now() }) {
  if (typeof callChat !== "function") throw new MinutesError("minutes_lane_unavailable", 503, "minutes lane is not configured");
  const transcript = buildMinutesTranscript(capture, view);
  if (!transcript.text.trim()) throw new MinutesError("empty_capture", 409, "capture has no transcript text");
  const fallbackTitle = clampText(capture?.title, MINUTES_LIMITS.titleChars) || (language === "en" ? "Recording minutes" : "录音纪要");
  const explicitLang = language === "en" ? "en" : language === "zh-CN" ? "zh-CN" : null;

  let notes = [];
  if (transcript.text.length > MINUTES_LIMITS.directTranscriptChars) {
    const chunks = chunkTranscript(transcript.text);
    for (let i = 0; i < chunks.length; i += 1) {
      const answer = await callChat(buildMapPrompt(chunks[i], i, chunks.length), { stage: "map", index: i, total: chunks.length, maxTokens: 900 });
      const note = String(answer ?? "").trim();
      if (note) notes.push(`【第 ${i + 1} 段】\n${note.slice(0, 2_500)}`);
    }
    if (!notes.length) throw new MinutesError("minutes_upstream_error", 502, "the minutes model returned empty notes");
  }

  const messages = notes.length
    ? buildMinutesPrompt({
        transcriptText: "",
        title: capture?.title ?? "",
        durationSeconds: transcript.durationSeconds,
        speakerCount: transcript.speakerCount,
        notes: [capNotes(notes)],
        language: explicitLang,
      })
    : buildMinutesPrompt({
        transcriptText: transcript.text,
        title: capture?.title ?? "",
        durationSeconds: transcript.durationSeconds,
        speakerCount: transcript.speakerCount,
        language: explicitLang,
      });

  const rawAnswer = await callChat(messages, { stage: "final", maxTokens: 2200 });
  const parsed = extractJson(rawAnswer);
  const normalized = normalizeMinutes(parsed, {
    fallbackTitle,
    language: explicitLang,
    durationSeconds: transcript.durationSeconds,
  });
  normalized.generatedAt = now;
  normalized.durationSeconds = transcript.durationSeconds;
  normalized.transcriptChars = transcript.charCount;
  return normalized;
}

export function createOpenAiChatCaller(lane, { fetchImpl = globalThis.fetch, timeoutMs = 90_000 } = {}) {
  if (!lane || !lane.baseUrl || !lane.model) throw new MinutesError("minutes_lane_unavailable", 503, "minutes lane is not configured");
  if (typeof fetchImpl !== "function") throw new MinutesError("minutes_lane_unavailable", 503, "fetch is unavailable");
  const url = `${String(lane.baseUrl).replace(/\/+$/, "")}/chat/completions`;
  return async function callChat(messages, { maxTokens = 2000 } = {}) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    let res;
    try {
      res = await fetchImpl(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(lane.apiKey ? { authorization: `Bearer ${lane.apiKey}` } : {}),
        },
        body: JSON.stringify({ model: lane.model, messages, temperature: 0.2, max_tokens: maxTokens }),
        signal: ac.signal,
      });
    } catch (err) {
      const timeout = err?.name === "AbortError";
      throw new MinutesError("minutes_upstream_error", timeout ? 504 : 502, timeout ? "minutes model timed out" : `minutes model unreachable: ${redactDetail(err?.message || String(err))}`);
    } finally {
      clearTimeout(timer);
    }
    if (!res.ok) {
      let detail = "";
      try {
        const body = await res.json();
        detail = body?.error?.code || body?.error?.type || "";
      } catch {
        // A non-JSON error body must not leak into a response.
      }
      throw new MinutesError("minutes_upstream_error", 502, `minutes model HTTP ${res.status}${detail ? ` (${redactDetail(detail)})` : ""}`);
    }
    const body = await res.json().catch(() => null);
    const content = body?.choices?.[0]?.message?.content;
    if (typeof content === "string") return content;
    if (Array.isArray(content)) return content.map((p) => (typeof p === "string" ? p : p?.text ?? "")).join("");
    throw new MinutesError("minutes_unparseable", 502, "the minutes model returned an empty response");
  };
}

/**
 * Explicit minutes-lane override first (VOICE_MINUTES_*), then the deployment's
 * normal judge lane (which already resolves provider roster / LLM_BASE_URL).
 */
export function resolveMinutesLane({ env = process.env, judgeLaneResolver = null } = {}) {
  const baseUrl = String(env.VOICE_MINUTES_BASE_URL || "").trim().replace(/\/+$/, "");
  const model = String(env.VOICE_MINUTES_MODEL || "").trim();
  if (baseUrl && model) {
    return {
      providerId: "env-minutes",
      baseUrl,
      model,
      apiKey: String(env.VOICE_MINUTES_API_KEY || env.VOICE_API_KEY || env.LLM_API_KEY || "").trim() || null,
    };
  }
  if (typeof judgeLaneResolver === "function") {
    try {
      const lane = judgeLaneResolver();
      if (lane && lane.baseUrl && lane.model) {
        return {
          providerId: lane.providerId || "judge-lane",
          baseUrl: lane.baseUrl,
          model: lane.model,
          apiKey: lane.apiKey || null,
        };
      }
    } catch {
      // A broken roster must read as "no lane", not crash the capture route.
    }
  }
  return null;
}

/** Clamp an edited Markdown override and keep it non-empty. */
export function normalizeMinutesMarkdown(value) {
  const text = String(value ?? "").replace(/\r\n/g, "\n").trim();
  if (!text) return "";
  return text.slice(0, MINUTES_LIMITS.markdownChars);
}
