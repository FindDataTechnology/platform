// ── 观测助手：数字工位墙旁边的只读问答 ───────────────────────────────────────
//
// POST /api/assistant/chat { messages: [{role, content}, ...] }
//   1. 现取工位（tide-slots）、运行时（requestMetrics）、收尾（tide_retro_snapshots）快照；
//   2. 压成一段紧凑的中文上下文，作为 system prompt 注入；
//   3. 流式转发给 ~/.facet/llm-providers.json 里配置的 OpenAI 兼容端点，SSE 回前端。
// 只读：不执行任何动作；apiKey 只留在服务端。

import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { openTideReadDb, tideReadTarget } from "./tide-read-db.js";

export const DEFAULT_ASSISTANT_MODEL = "deepseek-v4.1-flash";
export const DEFAULT_PROVIDER_FILE = path.join(os.homedir(), ".facet", "llm-providers.json");
export const MAX_HISTORY_MESSAGES = 12;
export const MAX_MESSAGE_CHARS = 4000;

function snapshotClock(ms = Date.now()) {
  const d = new Date(ms);
  try {
    const parts = new Intl.DateTimeFormat("zh-CN", {
      timeZone: "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).formatToParts(d);
    const get = (t) => parts.find((p) => p.type === t)?.value ?? "";
    return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
  } catch {
    return d.toISOString();
  }
}

function clockTime(ms) {
  const full = snapshotClock(ms);
  const i = full.indexOf(" ");
  return i >= 0 ? full.slice(i + 1) : full;
}

/** 解析 LLM 端点配置：env 覆盖优先，否则读 ~/.facet/llm-providers.json 第一个可用 provider。 */
export function resolveLlmConfig({
  env = process.env,
  providerFile = DEFAULT_PROVIDER_FILE,
  readFile = readFileSync,
  fileExists = existsSync,
} = {}) {
  const envModel = String(env.FACET_ASSISTANT_MODEL || "").trim();
  const envBase = String(env.FACET_ASSISTANT_BASE_URL || "").trim();
  const envKey = String(env.FACET_ASSISTANT_API_KEY || "").trim();
  if (envBase && envKey) {
    return { ok: true, baseUrl: envBase, apiKey: envKey, model: envModel || DEFAULT_ASSISTANT_MODEL, providerId: "env", source: "env" };
  }
  if (!fileExists(providerFile)) return { ok: false, error: "no_provider_config", detail: `missing ${providerFile}` };
  let cfg;
  try {
    cfg = JSON.parse(readFile(providerFile, "utf8"));
  } catch (err) {
    return { ok: false, error: "provider_config_unreadable", detail: String(err?.message ?? err).slice(0, 160) };
  }
  const providers = Array.isArray(cfg?.providers) ? cfg.providers : [];
  const wantId = String(env.FACET_ASSISTANT_PROVIDER || "").trim();
  const p = providers.find((x) => x && (wantId ? x.id === wantId : x.type === "openai-completions" || !x.type)) ?? providers[0];
  if (!p?.baseUrl || !p?.apiKey) return { ok: false, error: "no_llm_provider", detail: "provider needs baseUrl and apiKey" };
  const modelIds = Array.isArray(p.models) ? p.models.map((m) => m?.id).filter(Boolean) : [];
  let model = envModel || DEFAULT_ASSISTANT_MODEL;
  if (!envModel && modelIds.length > 0 && !modelIds.includes(model)) model = modelIds[0];
  return { ok: true, baseUrl: String(p.baseUrl), apiKey: String(p.apiKey), model, providerId: String(p.id ?? "provider"), source: "llm-providers.json" };
}

function fmtPct(v) {
  if (v == null || !Number.isFinite(Number(v))) return "—";
  return `${(Number(v) * 100).toFixed(1)}%`;
}

function fmtNum(v) {
  if (v == null) return "—";
  return String(v);
}

function fmtDurMs(ms) {
  if (!Number.isFinite(Number(ms))) return "—";
  const s = Math.max(0, Math.round(Number(ms) / 1000));
  if (s < 120) return `${s}秒`;
  return `${(s / 60).toFixed(1)}分`;
}

function truncate(s, n = 72) {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

/** 把三份快照压成一段紧凑中文上下文（导出供测试）。 */
export function buildAssistantContext({ slots = null, metrics = null, retro = null, now = Date.now() } = {}) {
  const lines = [];
  lines.push(`[快照时间 ${snapshotClock(now)} 北京时间]`);

  lines.push("== 工位墙（/api/tide/slots，18 槽位实时） ==");
  if (slots?.ok) {
    lines.push(`workers=${fmtNum(slots.workers)}/${fmtNum(slots.target)} claims=${fmtNum(slots.claims)} queue=${fmtNum(slots.queue)} supervisors=${fmtNum(slots.supervisors)}`);
    if (slots.liveSessions && Number.isFinite(Number(slots.liveSessions.total))) {
      const byH = Object.entries(slots.liveSessions.byHarness ?? {}).map(([k, v]) => `${k}=${v}`).join(" ") || "无";
      lines.push(`真实在跑会话 live=${fmtNum(slots.liveSessions.total)}（${byH}）；working=${fmtNum(slots.working)}（只认真实 agent 回合/台账 running 卡），preparing=${fmtNum(slots.preparing)}（已领 claim 但未起会话）`);
    }
    if (slots.budgetRefusals && Number(slots.budgetRefusals.total) > 0) {
      const rs = Object.entries(slots.budgetRefusals.byReason ?? {}).map(([k, v]) => `${k}×${v}`).join(" ");
      lines.push(`预算拒绝近 ${fmtNum(slots.budgetRefusals.windowMinutes)} 分钟 ${fmtNum(slots.budgetRefusals.total)} 次：${rs}`);
    }
    const active = (Array.isArray(slots.slots) ? slots.slots : []).filter((s) => s && s.status !== "idle");
    const working = active.filter((s) => s.status === "working");
    const troubled = active.filter((s) => s.status === "stale" || s.status === "dead");
    const idleCount = (Array.isArray(slots.slots) ? slots.slots : []).filter((s) => s && s.status === "idle").length;
    lines.push(`在岗（working）${working.length} 个：`);
    for (const s of working) {
      const short = String(s.slot ?? "").split("-").pop() || String(s.slot ?? "");
      const ev = s.lastEvent?.text ? ` 最新事件=${truncate(s.lastEvent.text, 64)}` : "";
      lines.push(
        `- #${short} ${s.mode ?? "?"}|${s.change ?? "?"} 已跑=${fmtDurMs(s.ageMs)} 优先级=${fmtNum(s.priority)} 完成=${fmtNum(s.completions)}次 均耗时=${s.avgSecs != null ? `${s.avgSecs}秒` : "—"} pid=${fmtNum(s.pid)}${ev}`,
      );
    }
    if (troubled.length > 0) {
      lines.push(`异常工位 ${troubled.length} 个：`);
      for (const s of troubled) {
        lines.push(`- ${s.slot} 状态=${s.status} ${s.mode ?? "?"}|${s.change ?? "?"} 已跑=${fmtDurMs(s.ageMs)} pid=${fmtNum(s.pid)}`);
      }
    } else {
      lines.push("异常工位（stale/dead）：无");
    }
    lines.push(`空闲占位=${idleCount} 个`);
    const plan = Array.isArray(slots.planPreview) ? slots.planPreview.slice(0, 10) : [];
    if (plan.length) {
      lines.push(
        `待领队列前 ${plan.length} 条：${plan.map((p) => `${p.mode ?? ""}|${p.changeId ?? "?"}${p.priority ? `(p${p.priority})` : ""}`).join("；")}`,
      );
    } else {
      lines.push("待领队列：空或不可用");
    }
    if (slots.planUpdatedAt) lines.push(`队列计划更新于 ${clockTime(slots.planUpdatedAt)}`);
  } else {
    lines.push(`工位数据不可用：${slots?.error ?? "unknown"}`);
  }

  lines.push("== L1 平台运行时（broker 进程内 5 分钟窗口） ==");
  if (metrics && typeof metrics === "object") {
    lines.push(
      `broker_up=${metrics.ok ? 1 : 0} 近1分钟请求=${fmtNum(metrics.requests1m)} qps=${fmtNum(metrics.qps1m)} 5xx错误率=${fmtPct(metrics.errorRate5m)} 延迟p50=${fmtNum(metrics.latencyP50Ms)}ms p95=${fmtNum(metrics.latencyP95Ms)}ms 平均=${fmtNum(metrics.avgMs)}ms rss=${metrics.rssBytes != null ? `${(Number(metrics.rssBytes) / 1048576).toFixed(1)}MiB` : "—"} uptime=${metrics.uptimeSec != null ? fmtDurMs(Number(metrics.uptimeSec) * 1000) : "—"} 累计请求=${fmtNum(metrics.requestsTotal)}`,
    );
  } else {
    lines.push("运行时数据不可用");
  }

  lines.push("== L3 收尾与质量（近 7 天日桶快照，tide-retro） ==");
  if (retro?.ok) {
    const m = retro.metrics ?? {};
    if (retro.bucket) {
      lines.push(`最新日桶=${retro.bucket}`);
      lines.push(
        `收尾ok率=${fmtPct(m.settle_ok_rate)} 一次通过率=${fmtPct(m.first_pass_rate)} 返工率=${fmtPct(m.rework_rate)} 代码级gate通过率=${fmtPct(m.gate_pass_code)} 审核通过率=${fmtPct(m.review_pass_rate)} 收尾总数=${fmtNum(m.settled_total)} 收尾ok=${fmtNum(m.settled_ok)} 返工卡=${fmtNum(m.rework_cards)} 一次通过卡=${fmtNum(m.first_pass_cards)} gate判定/通过=${fmtNum(m.gate_total)}/${fmtNum(m.gate_pass)} CI噪声gate=${fmtNum(m.gate_infra_red)} 超时事件=${fmtNum(m.timeout_events)}`,
      );
      const blocks = Array.isArray(retro.top_block_reasons) ? retro.top_block_reasons.slice(0, 6) : [];
      if (blocks.length) lines.push(`主阻塞原因：${blocks.map((b) => `${b.key ?? b.reason ?? "?"}(${b.count ?? "?"})`).join("、")}`);
      const tags = Array.isArray(retro.closing_tags_top) ? retro.closing_tags_top.slice(0, 8) : [];
      if (tags.length) lines.push(`收尾标签：${tags.map((t) => `${t.key ?? t.tag ?? "?"}(${t.count ?? "?"})`).join("、")}`);
    } else {
      lines.push(`暂无日桶快照（${retro.empty ?? "等待 tide-retro 首次采集"}）`);
    }
  } else {
    lines.push(`收尾数据不可用：${retro?.error ?? "unknown"}`);
  }
  return lines.join("\n");
}

/** 从 Tide 台账的 tide_retro_snapshots 读日桶（PG-first；与塔台 /api/tide/retro 同源）。 */
export function readRetroFromDb(dbFile, days = 7, { fileExists = existsSync, requireImpl = createRequire(import.meta.url) } = {}) {
  const lim = Math.max(1, Math.min(30, Number.parseInt(String(days), 10) || 7));
  const target = dbFile ? tideReadTarget(dbFile) : null;
  if (!dbFile || (target?.backend !== "pg" && !fileExists(dbFile))) {
    return { ok: true, days: lim, bucket: null, metrics: {}, closing_tags_top: [], top_block_reasons: [], buckets: [], empty: "tide_db_missing" };
  }
  let opened = null;
  try {
    // PG-first via the shared tide ledger opener (openTideReadDb); explicit
    // temp/sqlite fixtures still work through the same opener.
    const Database = requireImpl("better-sqlite3");
    opened = openTideReadDb(dbFile, { openDatabase: Database });
    const db = opened.db;
    const rows = db.prepare("SELECT bucket, taken_at AS takenAt, payload FROM tide_retro_snapshots ORDER BY bucket DESC LIMIT ?").all(lim);
    const buckets = rows
      .map((r) => {
        let p = {};
        try { p = JSON.parse(r.payload) ?? {}; } catch { p = {}; }
        return {
          bucket: r.bucket,
          takenAt: r.takenAt,
          metrics: p?.metrics ?? {},
          closing_tags_top: p?.closing_tags_top ?? [],
          top_block_reasons: p?.metrics?.top_block_reasons ?? p?.top_block_reasons ?? [],
        };
      })
      .reverse();
    const latest = buckets[buckets.length - 1] ?? null;
    return {
      ok: true,
      days: lim,
      bucket: latest?.bucket ?? null,
      metrics: latest?.metrics ?? {},
      closing_tags_top: latest?.closing_tags_top ?? [],
      top_block_reasons: latest?.top_block_reasons ?? [],
      buckets,
    };
  } catch (err) {
    return { ok: false, error: "retro_unreadable", detail: String(err?.message ?? err).slice(0, 160), buckets: [] };
  } finally {
    try { opened?.close?.(); } catch { /* ignore */ }
  }
}

export function buildSystemPrompt(context) {
  return [
    "你是 facet 观测台（数字工位墙）旁边的只读观测助手，帮用户读懂当前 facet/tide 的运行状况。",
    "规则：",
    "1. 只根据下面的实时快照回答；快照里没有的数据就直说“快照里没有”，不要编造或猜测数字。",
    "2. 你完全只读：不能认领任务、不能重启/杀掉进程、不能改配置。用户要你执行动作时，明确说做不到，并告诉用户可以看工位墙或去用对应 CLI。",
    "3. 用简洁中文回答，先给结论；一般不超过 150 字，可用短列表。提到工位用 #编号 和任务名，数字保留快照里的口径。",
    "4. 时间一律按北京时间（Asia/Shanghai）表述。",
    "",
    "当前实时快照：",
    context,
  ].join("\n");
}

function sseWrite(res, obj) {
  try { res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch { /* client gone */ }
}

/**
 * 注册 POST /api/assistant/chat。
 * deps: resolveUser(req), readSlotsSnapshot(), getMetrics(), readRetro({days}),
 *       llmConfig?, fetchImpl?, now?, env?
 */
export function registerAssistantRoutes(app, deps = {}) {
  const { resolveUser, readSlotsSnapshot, getMetrics, readRetro } = deps;
  if (typeof resolveUser !== "function") throw new TypeError("registerAssistantRoutes requires resolveUser(req)");
  if (typeof readSlotsSnapshot !== "function" || typeof getMetrics !== "function") {
    throw new TypeError("registerAssistantRoutes requires readSlotsSnapshot() and getMetrics()");
  }
  const llmConfig = typeof deps.llmConfig === "function" ? deps.llmConfig : () => resolveLlmConfig();
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = typeof deps.now === "function" ? deps.now : Date.now;

  app.post("/api/assistant/chat", async (req, res) => {
    const user = resolveUser(req);
    if (!user) {
      res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" });
      return;
    }
    res.setHeader("Cache-Control", "no-store");
    const raw = Array.isArray(req.body?.messages) ? req.body.messages : [];
    const messages = [];
    for (const m of raw.slice(-MAX_HISTORY_MESSAGES)) {
      if ((m?.role === "user" || m?.role === "assistant") && typeof m.content === "string" && m.content.trim()) {
        messages.push({ role: m.role, content: m.content.slice(0, MAX_MESSAGE_CHARS) });
      }
    }
    if (messages.length === 0 || messages[messages.length - 1].role !== "user") {
      res.status(400).json({ ok: false, error: "bad_request", detail: "messages must end with a user message" });
      return;
    }
    const cfg = llmConfig();
    if (!cfg?.ok) {
      res.status(503).json({ ok: false, error: "assistant_unconfigured", detail: cfg?.error ?? "no_llm_provider" });
      return;
    }

    let slots = null;
    try {
      slots = await readSlotsSnapshot();
    } catch (err) {
      slots = { ok: false, error: String(err?.message ?? err).slice(0, 160) };
    }
    let metrics = null;
    try {
      metrics = await getMetrics();
    } catch {
      metrics = null;
    }
    let retro = null;
    if (typeof readRetro === "function") {
      try {
        retro = await readRetro({ days: 7 });
      } catch (err) {
        retro = { ok: false, error: String(err?.message ?? err).slice(0, 160) };
      }
    }

    const snapshotAt = now();
    const snapshotTime = clockTime(snapshotAt);
    const context = buildAssistantContext({ slots, metrics, retro, now: snapshotAt });
    const payload = {
      model: cfg.model,
      messages: [{ role: "system", content: buildSystemPrompt(context) }, ...messages],
      stream: true,
      temperature: 0.2,
      max_tokens: 600,
    };

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 60_000);
    let upstream;
    try {
      upstream = await fetchImpl(`${String(cfg.baseUrl).replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${cfg.apiKey}` },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
    } catch (err) {
      clearTimeout(timeout);
      res.status(502).json({ ok: false, error: "assistant_unreachable", detail: String(err?.message ?? err).slice(0, 200) });
      return;
    }
    if (!upstream.ok) {
      clearTimeout(timeout);
      let detail = "";
      try { detail = (await upstream.text()).slice(0, 300); } catch { /* ignore */ }
      res.status(502).json({ ok: false, error: "assistant_upstream_error", status: upstream.status, detail });
      return;
    }

    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    if (typeof res.flushHeaders === "function") res.flushHeaders();
    sseWrite(res, { snapshotAt, snapshotTime, model: cfg.model });
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on("close", onClose);

    try {
      const ctype = String(upstream.headers?.get?.("content-type") ?? "");
      if (ctype.includes("text/event-stream") && upstream.body) {
        const reader = upstream.body.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        let full = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let m = /\r?\n\r?\n/.exec(buf);
          while (m) {
            const block = buf.slice(0, m.index);
            buf = buf.slice(m.index + m[0].length);
            for (const line of block.split(/\r?\n/)) {
              const t = line.trim();
              if (!t.startsWith("data:")) continue;
              const data = t.slice(5).trim();
              if (!data || data === "[DONE]") continue;
              let j = null;
              try { j = JSON.parse(data); } catch { continue; }
              const delta = j?.choices?.[0]?.delta?.content ?? j?.choices?.[0]?.message?.content ?? "";
              if (delta) {
                full += delta;
                sseWrite(res, { delta });
              }
            }
            m = /\r?\n\r?\n/.exec(buf);
          }
        }
        sseWrite(res, { done: true, chars: full.length, snapshotTime });
        res.end();
      } else {
        const j = await upstream.json();
        const content = String(j?.choices?.[0]?.message?.content ?? "");
        if (content) sseWrite(res, { delta: content });
        sseWrite(res, { done: true, chars: content.length, snapshotTime });
        res.end();
      }
    } catch (err) {
      sseWrite(res, { error: String(err?.message ?? err).slice(0, 200) });
      try { res.end(); } catch { /* ignore */ }
    } finally {
      clearTimeout(timeout);
      try { res.off?.("close", onClose); } catch { /* ignore */ }
    }
  });
}