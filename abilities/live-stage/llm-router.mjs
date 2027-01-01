// 直播弹幕的大模型分派 + 兜底（llm-router.mjs）
// 用户 2026-12-31 明确的方案：大语言模型做「分类（分派）」和「兜底」两件事——
//   1) 分类/分派：固定语料的关键词没接住这条弹幕时，让大模型看完整语料目录，判断该落到哪一条语料（route=corpus，
//      措辞仍走固定语料，TTS 缓存不失效）、还是它自己安全兜底答（route=llm）、还是登记待补（route=followup）。
//   2) 兜底：语料确实没有、但属于可安全回答的泛问题，依据「已核实资料」（语料正文）现场组织 30~70 字口播，
//      不许编造资料里没有的数字/客户/价格/承诺；资料不足时自认 fallback。
// 稳定性约定：未配置 / 超时 / 网关 5xx / 输出不是合法 JSON / 内容无效 —— 一律回落 route=followup（固定待补话术），
// 绝不把异常抛进直播链路；chat 网关失败后打开 90s 熔断，避免每条弹幕都白等一次超时。
// 配置热加载：每次调用读 config/llm.env，改完不用重启 brain。
// 2027-01-01：网关的 flash 模型默认是 reasoning 型（思考走 message.reasoning，content 可能为 null 且小 max_tokens 全被思考吃光），
//            所以请求体默认带 reasoning:{enabled:false} 关掉思考（llm.env 里 LLM_REASONING=on 可恢复），老网关 400 时自动去掉重试。
import fs from "node:fs";
import path from "node:path";

const ENV_FILE = process.env.LLM_ENV || "D:/live-stage/config/llm.env";
const AUDIT = process.env.LLM_AUDIT || "D:/live-stage/out/llm-audit.jsonl";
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
  } catch (_e) {}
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
    reasoningOff: String(g("LLM_REASONING", "off")).toLowerCase() !== "on",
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
  const payload = {
    model: opts.model || cfg.model,
    messages,
    temperature: opts.temperature === undefined ? 0 : opts.temperature,
    max_tokens: opts.maxTokens || 120,
    stream: false,
  };
  // 关思考：reasoning 型模型会把 max_tokens 花在思考上、content 为空；老网关若因未知字段报 400 则去掉重试一次
  if (cfg.reasoningOff) payload.reasoning = { enabled: false };
  const once = async () => {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(cfg.baseUrl + "/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + cfg.apiKey },
        body: JSON.stringify(payload),
        signal: ctrl.signal,
      });
      const text = await res.text();
      if (res.ok) {
        const j = JSON.parse(text);
        const msg = j && j.choices && j.choices[0] && j.choices[0].message;
        const content = msg && msg.content;
        if (!content) throw new Error("empty content" + (msg && msg.reasoning ? "(仅 reasoning)" : ""));
        return { content: String(content), ms: Date.now() - t0 };
      }
      const err = new Error("http " + res.status + " " + text.slice(0, 140));
      err.status = res.status;
      // 网关上游限流/抖动（429/503）很快返回：等 500ms 在同一总超时内重试一次
      if (attempt === 0 && (res.status === 429 || res.status === 503) && !ctrl.signal.aborted) {
        await new Promise((r) => setTimeout(r, 500));
        if (ctrl.signal.aborted) throw err;
        continue;
      }
      throw err;
    }
  };
  try {
    try {
      return await once();
    } catch (e) {
      if (payload.reasoning && e.status === 400) {
        delete payload.reasoning;
        return await once();
      }
      throw e;
    }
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
  try { return JSON.parse(t.slice(a, b + 1)); } catch (_e) { return null; }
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
    "1. 只要目录里有某条能接住这条弹幕（观众可能换说法、口语、错别字、同义词、省略主语），就 route=corpus，item 必须原样取自目录 id，选最贴切的一条。例：问「给我演示下你们的解决方案」→ 选演示/产品线相关的那条。",
    "   注意：关键词只是线索，判断标准是【那条语料的正文/开场句是否真的在回答观众问的这个问题】；只是撞了一两个词、答非所问不算命中。例：「大模型和普通程序有什么区别」虽然含「大模型」，但 models 条讲的是「模型怎么接、能不能换自己的模型」，答非所问 → 不算命中；「介绍一下你们团队」不是问候语 → 不要选 greet；问「权限」的假设题而 rbac 条讲的是别的 → 不算命中。",
    "   分类含义：company=公司定位/使命/进度；product=产品线与各产品；capability=各项能力（模型/记忆/工具/协作/安全/权限/系统/硬件等）；compare=和别家比较；commercial=价格/免费/试用/开源/定制/案例；smalltalk=打招呼(greet)/自我介绍(whoami)/夸主播(praise)；video=要求看视频、录屏、演示。",
    "2. 目录确实没有对应，但这条弹幕可以安全、简短、不编造地回答（泛技术、科普、职场、商业常识，或能用目录资料正面回答的关于本产品/公司的问题） → route=llm。",
    "3. 其它一律 route=followup：纯闲聊、情绪宣泄、骂人、纯符号；涉政治宗教色情暴力、医疗诊断、投资荐股；追问公司未公开的事实（报价、客户名单、内部数据、具体收入、承诺收益）；要求你做违规或危险的事；看不懂或无意义；明显设套诱导承诺的。",
    "常见误选（务必避免）：",
    "- 「介绍一下你们团队」这类没有对应语料的介绍类问题 → route=llm（用目录里公司/使命的资料正面回答）；greet 只用于「你好/在吗/嗨/hi/hello」这种纯打招呼，绝不是介绍类问题。",
    "- 「大模型和普通程序有什么区别」这类问概念区别的题是泛常识 → route=llm；models 条只用于「接入哪些模型/能不能换自己的模型/支持 gpt、claude 吗」；只有问「你们和别家产品（coze、dify、cursor 等）有什么不同」才选 compare/diff/competitor。",
    "输出前自查：把选中的那条语料正文在心里念一遍，问自己「这句话是在直接回答观众刚才那条弹幕吗？」答否 → 不要选 corpus，按第 2、3 条改走 llm 或 followup。",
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
    "如果观众问的跟寻数的产品无关（例如泛技术、科学常识），就直接回答问题本身，不要硬把话题扯到我们的产品；资料里没有的不要补。",
    "产品名只能按原文原样写，不要写错别字：寻数科技、小研、壹座 Base、千面 FACET、万星 Constellation、潮汐 Tide、识律、柏讯。",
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
  if (t.length > 90) {
    const cut = t.slice(0, 90);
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
    const r = await chat(cfg, buildClassifyMessages(text, cat), { maxTokens: 100, temperature: 0 });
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
      const g = await chat(cfg, buildAnswerMessages(text, cat), { maxTokens: 220, temperature: 0.3 });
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
    const r = await chat(cfg, [{ role: "user", content: "只回复两个字：收到" }], { maxTokens: 16, temperature: 0, timeoutMs: Math.max(cfg.timeoutMs, 8000) });
    return { ok: true, ms: Date.now() - t0, model: cfg.model, sample: r.content.slice(0, 30) };
  } catch (e) {
    return { ok: false, ms: Date.now() - t0, model: cfg.model, error: String((e && e.message) || e).slice(0, 120) };
  }
}

export function audit(rec) {
  try {
    fs.mkdirSync(path.dirname(AUDIT), { recursive: true });
    fs.appendFileSync(AUDIT, JSON.stringify({ ts: Date.now(), ...rec }) + "\n", "utf8");
  } catch (_e) {}
}
