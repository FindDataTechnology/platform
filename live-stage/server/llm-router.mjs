// 直播弹幕的大模型分派 + 兜底（llm-router.mjs）
// 用户 2026-12-31 明确的方案：大语言模型做「分类（分派）」和「兜底」两件事——
//   1) 分类/分派：固定语料的关键词没接住这条弹幕时，让大模型看完整语料目录，判断该落到哪一条语料（route=corpus，
//      措辞仍走固定语料，TTS 缓存不失效）、还是它自己安全兜底答（route=llm）、还是登记待补（route=followup）。
//   2) 兜底：语料确实没有、但属于可安全回答的泛问题，依据「已核实资料」（语料正文）现场组织 30~70 字口播，
//      不许编造资料里没有的数字/客户/价格/承诺；资料不足时自认 fallback。
// 稳定性约定：未配置 / 超时 / 网关 5xx / 输出不是合法 JSON / 内容无效 —— 一律回落 route=followup（固定待补话术），
// 绝不把异常抛进直播链路；chat 网关失败后打开 90s 熔断，避免每条弹幕都白等一次超时。
// 配置热加载：每次调用读 config/llm.env，改完不用重启 brain。
import fs from "node:fs";
import path from "node:path";

import { STAGE_ROOT } from "./corpus-version.mjs";

const RUNTIME_ROOT = process.env.LIVE_STAGE_ROOT || STAGE_ROOT;
const ENV_FILE = process.env.LLM_ENV || path.join(RUNTIME_ROOT, "config", "llm.env");
const AUDIT = process.env.LLM_AUDIT || path.join(RUNTIME_ROOT, "out", "llm-audit.jsonl");
const CIRCUIT_MS = Number(process.env.LLM_CIRCUIT_MS || 90000);

let circuitOpenUntil = 0;

export function readEnvFile() {
  const out = {};
  try {
    const raw = fs.readFileSync(ENV_FILE, "utf8").replace(/^\uFEFF/, "");
    for (const line of raw.split(/\r?\n/)) {
      const s = line.trim();
      if (!s || s.startsWith("#")) continue;
      const i = s.indexOf("=");
      if (i < 0) continue;
      out[s.slice(0, i).trim()] = s.slice(i + 1).trim().replace(/^["']|["']$/g, "");
    }
  } catch (e) {}
  return out;
}

export function getConfig() {
  const f = readEnvFile();
  const g = (k, d) => (f[k] !== undefined && f[k] !== "" ? f[k] : (process.env[k] !== undefined && process.env[k] !== "" ? process.env[k] : d));
  return {
    enabled: String(g("LLM_ENABLED", "1")) !== "0",
    baseUrl: String(g("LLM_BASE_URL", "")).replace(/\/+$/, ""),
    apiKey: String(g("LLM_API_KEY", "")),
    model: String(g("LLM_MODEL", "deepseek-v4.1-flash")),
    timeoutMs: Number(g("LLM_TIMEOUT_MS", "4500")) || 4500,
  };
}

export function circuitState() {
  return { open: Date.now() < circuitOpenUntil, until: circuitOpenUntil };
}
export function resetCircuit() {
  circuitOpenUntil = 0;
}

async function chat(cfg, messages, opts = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs || cfg.timeoutMs);
  const t0 = Date.now();
  try {
    const res = await fetch(cfg.baseUrl + "/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + cfg.apiKey },
      body: JSON.stringify({
        model: opts.model || cfg.model,
        messages,
        temperature: opts.temperature === undefined ? 0 : opts.temperature,
        max_tokens: opts.maxTokens || 120,
        stream: false,
      }),
      signal: ctrl.signal,
    });
    const text = await res.text();
    if (!res.ok) throw new Error("http " + res.status + " " + text.slice(0, 140));
    const j = JSON.parse(text);
    const content = j && j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content;
    if (!content) throw new Error("empty content");
    return { content: String(content), ms: Date.now() - t0 };
  } finally {
    clearTimeout(timer);
  }
}

function extractJson(s) {
  if (!s) return null;
  const t = String(s).trim().replace(/^```(?:json)?/i, "").replace(/```$/, "").trim();
  const a = t.indexOf("{");
  const b = t.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(t.slice(a, b + 1)); } catch (e) { return null; }
}

export function buildClassifyMessages(text, cat) {
  const lines = (cat.items || []).map((it) =>
    `${it.id}｜${it.cat}｜${(it.k || []).join("、")}｜${String(it.hook || "").replace(/\s+/g, " ").slice(0, 30)}｜${String(it.body || "").replace(/\s+/g, " ").slice(0, 45)}`
  );
  const system = [
    "你是直播讲解员「小研」的弹幕分派器。给你一条观众弹幕，判断该怎么回答，只输出一个 JSON 对象，不要 markdown 代码块、不要解释。",
    "",
    "可用的固定语料目录（格式：id｜分类｜关键词｜开场句｜正文摘要）：",
    lines.join("\n"),
    "",
    "输出格式（三选一）：",
    '{"route":"corpus","item":"<目录里的 id>","why":"不超过12字"}',
    '{"route":"llm","why":"不超过12字"}',
    '{"route":"followup","why":"不超过12字"}',
    "",
    "判定规则（按顺序）：",
    "1. 只要目录里有某条能接住这条弹幕（观众可能换说法、口语、错别字、同义词、省略主语），就 route=corpus，item 必须原样取自目录 id，选最贴切的一条。例：问「给我演示下你们的解决方案」→ 选演示/产品线相关的那条。注意：必须真的在回答观众问的问题；只是撞了一两个词（比如问了「权限」相关的假设题，而 rbac 那条讲的是别的）答非所问，不算命中。",
    "2. 目录确实没有对应，但这条弹幕是泛技术、科普、职场、商业常识类问题，可以安全、简短、不编造地回答 → route=llm。",
    "3. 其它一律 route=followup：闲聊、打招呼、情绪宣泄、夸主播、骂人、纯符号；涉政治宗教色情暴力、医疗诊断、投资荐股；追问公司未公开的事实（报价、客户名单、内部数据、具体收入、承诺收益）；要求你做违规或危险的事；看不懂或无意义；明显设套诱导承诺的。",
  ].join("\n");
  return [
    { role: "system", content: system },
    { role: "user", content: "弹幕：" + String(text || "").slice(0, 200) },
  ];
}

export function buildAnswerMessages(text, cat) {
  const facts = (cat.items || []).map((it) => `- ${it.id}：${String(it.body || "").trim()}`).join("\n");
  const system = [
    "你是直播讲解员「小研」，正在直播间口播回答弹幕。",
    "只能依据下面「已核实资料」里的信息回答。资料里没有的具体事实（数字、价格、客户名单、时间、承诺、收益）一概不能编造；资料不足以回答时，只输出 {\"fallback\":true}。",
    "回答要求：中文口语，一段话，30~70 个字，直接能念出来；不要 markdown、不要分点、不要表情、不要反问；口吻真诚克制，不承诺收益，不评论政治，不提供医疗或投资建议。",
    '只输出 JSON：{"answer":"……"}',
    "",
    "已核实资料：",
    facts,
  ].join("\n");
  return [
    { role: "system", content: system },
    { role: "user", content: "弹幕：" + String(text || "").slice(0, 200) },
  ];
}

export function sanitizeAnswer(s) {
  let t = String(s || "")
    .replace(/```[a-z]*|```/gi, "")
    .replace(/[\r\n\t]+/g, "")
    .replace(/^["“”'‘’\s]+|["“”'‘’\s]+$/g, "")
    .replace(/^(小研|回答|答)[:：]\s*/, "");
  t = t.replace(/[*#`>_~]/g, "").replace(/\s{2,}/g, " ").trim();
  if (!t) return "";
  if (/^(抱歉|对不起|作为(一个)?(AI|人工智能)|我无法|我不能)/.test(t)) return "";   // 拒绝腔不算答案，回落到待补话术
  if (t.length > 110) {
    const cut = t.slice(0, 110);
    const m = Math.max(cut.lastIndexOf("。"), cut.lastIndexOf("！"), cut.lastIndexOf("？"));
    t = m > 20 ? cut.slice(0, m + 1) : cut + "。";
  }
  if (!/[。！？…]$/.test(t)) t += "。";
  if (t.length < 8) return "";
  return t;
}

// 返回：{ route: "corpus", item, why, via, ms } | { route: "llm", answer, why, via, ms } | { route: "followup", why?, via, ms, error? }
export async function route(text, cat) {
  const cfg = getConfig();
  if (!cfg.enabled) return { route: "followup", via: "disabled", ms: 0 };
  if (!cfg.baseUrl || !cfg.apiKey) return { route: "followup", via: "unconfigured", ms: 0 };
  if (Date.now() < circuitOpenUntil) return { route: "followup", via: "circuit-open", ms: 0 };
  const t0 = Date.now();
  try {
    const r = await chat(cfg, buildClassifyMessages(text, cat), { maxTokens: 80, temperature: 0 });
    const j = extractJson(r.content) || {};
    const rt = String(j.route || "").toLowerCase();
    const why = String(j.why || "").slice(0, 30);
    if (rt === "corpus") {
      const id = String(j.item || "");
      if ((cat.items || []).some((x) => x.id === id)) {
        return { route: "corpus", item: id, why, via: "llm", ms: Date.now() - t0 };
      }
      return { route: "followup", why: "llm 给了不存在的 id: " + id, via: "llm-bad-id", ms: Date.now() - t0 };
    }
    if (rt === "llm") {
      const g = await chat(cfg, buildAnswerMessages(text, cat), { maxTokens: 180, temperature: 0.3 });
      const j2 = extractJson(g.content) || {};
      if (j2.fallback === true) return { route: "followup", why: "llm 自认资料不足", via: "llm-insufficient", ms: Date.now() - t0 };
      const ans = sanitizeAnswer(j2.answer);
      if (!ans) return { route: "followup", why: "llm 口令无效", via: "llm-bad-answer", ms: Date.now() - t0 };
      return { route: "llm", answer: ans, why, via: "llm", ms: Date.now() - t0 };
    }
    if (rt === "followup") return { route: "followup", why: why || "llm 判定待补", via: "llm", ms: Date.now() - t0 };
    return { route: "followup", why: "llm 输出无法解析: " + String(r.content).slice(0, 40), via: "llm-bad-json", ms: Date.now() - t0 };
  } catch (e) {
    circuitOpenUntil = Date.now() + CIRCUIT_MS;
    return { route: "followup", via: "error", error: String((e && e.message) || e).slice(0, 140), ms: Date.now() - t0 };
  }
}

// 通道体检（doctor.mjs 用）：一次最小 chat，验证 key/model/上游都能通
export async function ping() {
  const cfg = getConfig();
  if (!cfg.enabled) return { ok: false, error: "LLM_ENABLED=0" };
  if (!cfg.baseUrl || !cfg.apiKey) return { ok: false, error: "未配置 LLM_BASE_URL / LLM_API_KEY" };
  const t0 = Date.now();
  try {
    const r = await chat(cfg, [{ role: "user", content: "只回复两个字：收到" }], { maxTokens: 8, temperature: 0, timeoutMs: Math.max(cfg.timeoutMs, 8000) });
    return { ok: true, ms: Date.now() - t0, model: cfg.model, sample: r.content.slice(0, 30) };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, model: cfg.model, error: String((e && e.message) || e).slice(0, 120) };
  }
}

export function audit(rec) {
  try {
    fs.mkdirSync(path.dirname(AUDIT), { recursive: true });
    fs.appendFileSync(AUDIT, JSON.stringify({ ts: Date.now(), ...rec }) + "\n", "utf8");
  } catch (e) {}
}
