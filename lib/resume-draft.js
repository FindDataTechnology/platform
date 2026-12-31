// lib/resume-draft.js —— career us-a-resume-draft：agent 按 JD 草拟简历（只用已确认素材）
// （纯函数内核，零 IO；读文件/落盘/版本文件分配由 scripts/resume-draft.mjs 负责）
//
// 故事：agent 按 JD 草拟简历（只用已确认素材）（副驾执行 · 代求职者）
//   - acc-a-resume-1：素材库有已确认经历与目标 JD → 生成简历 → 输出独立文件不覆盖旧版；
//     每段挂素材 id；素材没有的不写入
//   - acc-a-resume-2：JD 关键词与素材对不上 → 生成 → 缺项列「待补充清单」交人，不编造
//
// 纪律：
//   - 只用已确认素材：素材项须 confirmed === true（或 status === "confirmed"）且未删除；
//     未确认/已删除项一律不进正文，只在结果的 excluded 里记 id 与数量（不泄露内容）。
//   - 按 JD 关键词重排：从 JD 抽关键词 → 与已确认素材逐词匹配 → 素材条目与要点按命中数
//     降序重排（同分保持素材库原顺序）；只重排素材原文，不改写、不新增任何素材没有的内容。
//   - 每段挂素材 id：正文每条标题/要点/段落末尾标 `[素材:<id>]`（目标岗位等 JD 来源标 `[JD]`），
//     并在「出处索引」列出每条用到的素材 id → 原话出处（source）。
//   - 素材没有的不写入：JD 提到但已确认素材里找不到的关键词只列进「待补充清单」，
//     正文（待补充清单之前）不出现，绝不编造经历/数字/技能。

export const SCHEMA = "resume-draft/v1";
export const MATERIALS_SCHEMA = "resume-materials/v1";
export const MARKER_JD = "[JD]";
export const PENDING_REASON = "jd_keyword_not_in_confirmed_materials";

export class ResumeDraftError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "ResumeDraftError";
    this.code = code;
    Object.assign(this, details);
  }
}

function fail(code, message, details = {}) {
  throw new ResumeDraftError(code, message, details);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asString(value) {
  if (value == null) return "";
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function asStringList(value) {
  if (Array.isArray(value)) {
    return value
      .map(asString)
      .map((s) => s.replace(/\s+/g, " ").trim())
      .filter(Boolean);
  }
  const single = asString(value);
  return single ? [single.replace(/\s+/g, " ").trim()] : [];
}

const KIND_ALIASES = new Map([
  ["experience", "experience"],
  ["work", "experience"],
  ["job", "experience"],
  ["经历", "experience"],
  ["工作经历", "experience"],
  ["project", "project"],
  ["projects", "project"],
  ["项目", "project"],
  ["项目经历", "project"],
  ["skill", "skill"],
  ["skills", "skill"],
  ["技能", "skill"],
  ["education", "education"],
  ["教育", "education"],
  ["教育背景", "education"],
  ["certificate", "certificate"],
  ["certificates", "certificate"],
  ["证书", "certificate"],
  ["profile", "profile"],
  ["basic", "profile"],
  ["contact", "profile"],
  ["info", "profile"],
  ["基本信息", "profile"],
  ["intent", "intent"],
  ["求职意向", "intent"],
  ["other", "other"],
  ["其他", "other"],
]);

function normalizeKind(raw) {
  const value = asString(raw.kind);
  if (value) {
    const alias = KIND_ALIASES.get(value) ?? KIND_ALIASES.get(value.toLowerCase());
    if (!alias) fail("INVALID_FIELD", `素材 ${raw.id} 的 kind 不认识：${value}`);
    return alias;
  }
  if (raw.company || raw.role || raw.period) return "experience";
  if (raw.school || raw.major || raw.degree) return "education";
  return "other";
}

function materialConfirmed(raw) {
  return raw.confirmed === true || raw.status === "confirmed";
}

function materialDeleted(raw) {
  return raw.deleted === true || raw.status === "deleted";
}

function normalizeMaterial(raw, index) {
  if (!isPlainObject(raw)) fail("INVALID_FIELD", `素材[${index}] 必须是对象`);
  const id = asString(raw.id);
  if (!id) fail("INVALID_FIELD", `素材[${index}] 缺少 id`);
  const period = asString(raw.period) || [asString(raw.start), asString(raw.end)].filter(Boolean).join(" - ");
  const normalized = {
    id,
    kind: normalizeKind({ ...raw, id }),
    confirmed: materialConfirmed(raw),
    deleted: materialDeleted(raw),
    title: asString(raw.title) || asString(raw.name),
    name: asString(raw.name),
    company: asString(raw.company),
    role: asString(raw.role),
    period,
    location: asString(raw.location) || asString(raw.city),
    text: asString(raw.text) || asString(raw.summary) || asString(raw.description),
    bullets: asStringList(raw.bullets ?? raw.highlights ?? raw.points),
    items: asStringList(raw.items),
    keywords: asStringList(raw.keywords ?? raw.tags),
    school: asString(raw.school),
    major: asString(raw.major),
    degree: asString(raw.degree),
    contact: asString(raw.contact),
    phone: asString(raw.phone),
    email: asString(raw.email),
    city: asString(raw.city),
    salary: asString(raw.salary),
    source: asString(raw.source) || asString(raw.sourceQuote) || asString(raw.quote),
    raw,
  };
  // 项目类素材常用 name 作项目名，统一用 title 展示。
  if (!normalized.title && (normalized.company || normalized.role)) {
    normalized.title = [normalized.company, normalized.role].filter(Boolean).join(" · ");
  }
  if (!normalized.title) normalized.title = normalized.school || normalized.name;
  return normalized;
}

/**
 * 归一素材库（数组或 `{ materials: [...] }`），并区分「已确认可用」与「被排除」。
 * 只有 confirmed===true（或 status==="confirmed"）且未删除的素材进入 `confirmed`。
 */
export function normalizeMaterials(input) {
  const list = Array.isArray(input)
    ? input
    : isPlainObject(input) && Array.isArray(input.materials)
      ? input.materials
      : null;
  if (!list) fail("INVALID_FIELD", "素材库必须是数组或 { materials: [...] }");
  const all = [];
  const seen = new Set();
  for (let i = 0; i < list.length; i += 1) {
    const m = normalizeMaterial(list[i], i);
    if (seen.has(m.id)) fail("DUPLICATE_MATERIAL_ID", `素材 id 重复：${m.id}`);
    seen.add(m.id);
    all.push(m);
  }
  const confirmed = [];
  const excluded = { unconfirmed: [], deleted: [] };
  for (const m of all) {
    if (m.deleted) excluded.deleted.push(m.id);
    else if (!m.confirmed) excluded.unconfirmed.push(m.id);
    else confirmed.push(m);
  }
  return { all, confirmed, excluded };
}

/** 归一目标 JD：接受纯文本，或 `{ title, company, text, keywords?, city? }`。 */
export function normalizeJd(jd) {
  if (typeof jd === "string") {
    const text = jd.trim();
    if (!text) fail("INVALID_FIELD", "JD 不能为空");
    return {
      text,
      title: "",
      company: "",
      role: "",
      city: "",
      keywords: [],
      explicitKeywords: false,
    };
  }
  if (!isPlainObject(jd)) fail("INVALID_FIELD", "JD 必须是文本或对象");
  const title = asString(jd.title) || asString(jd.position);
  const text = asString(jd.text) || asString(jd.description) || asString(jd.jd) || asString(jd.content) || title;
  if (!text) fail("INVALID_FIELD", "JD 不能为空（需要 text 或 title）");
  const keywords = asStringList(jd.keywords);
  return {
    text,
    title,
    company: asString(jd.company),
    role: asString(jd.role) || title,
    city: asString(jd.city) || asString(jd.location),
    keywords,
    explicitKeywords: keywords.length > 0,
  };
}

// ── JD 关键词抽取与匹配 ────────────────────────────────────────────────

const ASCII_STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "been", "being", "but", "by", "can", "could", "did",
  "do", "does", "eg", "etc", "for", "from", "good", "had", "has", "have", "ie", "if", "in", "into",
  "is", "it", "its", "job", "jobs", "may", "might", "more", "most", "must", "no", "not", "of", "on",
  "or", "other", "our", "over", "per", "plus", "preferred", "requirement", "requirements",
  "responsibilities", "should", "skill", "skills", "so", "strong", "such", "team", "teams", "than",
  "that", "the", "their", "then", "these", "this", "those", "to", "under", "via", "was", "we",
  "were", "will", "with", "work", "working", "would", "year", "years", "you", "your", "description",
  "company", "role", "position", "candidate", "candidates", "ability", "experience", "experiences",
  "responsible", "about", "who", "what", "when", "where", "why", "how", "all", "any", "both", "each",
  "few", "help", "make", "new", "use", "used", "using", "well", "within", "without",
]);

// 中文关键词表：从 JD 原文里扫这些常见能力/领域词（按首次出现顺序进关键词）。
const ZH_VOCAB = [
  "高并发", "高可用", "分布式", "微服务", "数据治理", "数据仓库", "数据分析", "数据挖掘",
  "数据工程", "机器学习", "深度学习", "大模型", "人工智能", "性能优化", "系统设计", "架构设计",
  "从 0 到 1", "从0到1", "团队管理", "项目管理", "跨团队协作", "需求分析", "技术选型", "单元测试",
  "自动化测试", "持续集成", "持续交付", "云原生", "容器化", "服务治理", "监控告警", "中间件",
  "消息队列", "搜索引擎", "推荐系统", "广告系统", "支付系统", "风控", "合规", "安全", "运营",
  "增长", "商业化", "招聘", "培训", "客户成功", "供应链", "财务", "法务", "产品设计", "用户体验",
  "前端", "后端", "全栈", "移动端", "小程序", "运维", "测试开发", "算法", "产品经理", "解决方案",
  "售前", "交付",
];

// 同义词归一：匹配时任一写法等价（展示仍用 JD 原词）。
const KEYWORD_ALIASES = new Map([
  ["nodejs", "node.js"],
  ["node", "node.js"],
  ["golang", "go"],
  ["k8s", "kubernetes"],
  ["postgres", "postgresql"],
  ["ts", "typescript"],
  ["js", "javascript"],
  ["reactjs", "react"],
  ["vuejs", "vue"],
]);

const ASCII_TOKEN_RE = /C\+\+|C#|[A-Za-z][A-Za-z0-9+#]*(?:[./][A-Za-z0-9+#]+)*/g;

function keywordKey(keyword) {
  const norm = keyword.toLowerCase().replace(/\s+/g, " ").trim();
  return KEYWORD_ALIASES.get(norm) ?? norm;
}

function keywordVariants(keyword) {
  const norm = keyword.toLowerCase().replace(/\s+/g, " ").trim();
  const canonical = KEYWORD_ALIASES.get(norm) ?? norm;
  const variants = new Set([norm, canonical]);
  for (const [alias, target] of KEYWORD_ALIASES) {
    if (target === canonical) variants.add(alias);
  }
  return [...variants];
}

function containsKeyword(text, keyword) {
  if (!text) return false;
  const lower = text.toLowerCase();
  const compact = lower.replace(/\s+/g, "");
  for (const variant of keywordVariants(keyword)) {
    if (/[\u3400-\u9fff]/.test(variant)) {
      if (compact.includes(variant.replace(/\s+/g, ""))) return true;
      continue;
    }
    const escaped = variant.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, "i");
    if (re.test(lower)) return true;
  }
  return false;
}

function dedupeKeywords(list) {
  const out = [];
  const seen = new Set();
  for (const raw of list) {
    const keyword = asString(raw);
    if (!keyword) continue;
    const key = keywordKey(keyword);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(keyword);
  }
  return out;
}

/** 从目标 JD 抽取关键词：显式 keywords 优先，否则英文技术词 + 中文能力词按出现顺序。 */
export function extractJdKeywords(jdInput) {
  const jd = typeof jdInput === "string" ? normalizeJd(jdInput) : isPlainObject(jdInput) && "explicitKeywords" in jdInput ? jdInput : normalizeJd(jdInput);
  if (jd.explicitKeywords) return dedupeKeywords(jd.keywords);
  const text = jd.text;
  const found = [];
  for (const m of text.matchAll(ASCII_TOKEN_RE)) {
    const token = m[0];
    if (token.length < 2 && !/[+#]/.test(token)) continue;
    if (ASCII_STOPWORDS.has(token.toLowerCase())) continue;
    found.push({ keyword: token, index: m.index ?? 0 });
  }
  for (const term of ZH_VOCAB) {
    const idx = text.indexOf(term);
    if (idx >= 0) found.push({ keyword: term, index: idx });
  }
  found.sort((a, b) => a.index - b.index || a.keyword.localeCompare(b.keyword));
  return dedupeKeywords(found.map((x) => x.keyword));
}

function searchableText(m) {
  // 只拼可被渲染进正文的字段（不含 source 原话附录），保证「匹配到」就意味着正文有内容可写。
  return [
    m.title,
    m.company,
    m.role,
    m.period,
    m.location,
    m.text,
    m.school,
    m.major,
    m.degree,
    m.name,
    m.contact,
    m.phone,
    m.email,
    m.city,
    m.salary,
    ...m.bullets,
    ...m.items,
    ...m.keywords,
  ]
    .filter(Boolean)
    .join("\n");
}

function ranked(list, scoreFn) {
  return list
    .map((item, index) => ({ item, index, score: scoreFn(item) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ item, score }) => ({ item, score }));
}

function annotate(text, materialId) {
  return `${text} [素材:${materialId}]`;
}

function sourceLine(m) {
  if (m.source) return m.source;
  return "（素材库未记录原话出处）";
}

function renderExperienceSection(rankedItems, scoreText) {
  const lines = [];
  const trace = [];
  for (const { item } of rankedItems) {
    const parts = item.kind === "project"
      ? [item.title || item.name, item.role, item.period]
      : [item.company || item.title, item.role, item.period];
    const titleText = parts.filter(Boolean).join(" · ") || item.title || item.id;
    lines.push(`### ${annotate(titleText, item.id)}`);
    trace.push({ materialId: item.id, section: item.kind, text: titleText });
    const bullets = [...item.bullets];
    if (bullets.length === 0 && item.text) bullets.push(item.text);
    const ordered = ranked(bullets, (b) => scoreText(b)).map(({ item: b }) => b);
    for (const bullet of ordered) {
      lines.push(`- ${annotate(bullet, item.id)}`);
      trace.push({ materialId: item.id, section: item.kind, text: bullet });
    }
    lines.push("");
  }
  return { lines, trace };
}

function renderSkillLine(m, matchedKeywords) {
  if (m.items.length > 0) {
    const ordered = ranked(m.items, (item) => matchedKeywords.filter((kw) => containsKeyword(item, kw)).length).map(
      ({ item }) => item,
    );
    const prefix = m.name || m.title;
    return `${prefix ? `${prefix}：` : ""}${ordered.join("、")}`;
  }
  return m.name || m.title || m.text || "";
}

function composeOthers(m) {
  const lines = [];
  const label = m.title || m.name || "";
  if (label && m.text) lines.push(`${label}：${m.text}`);
  else if (label) lines.push(label);
  else if (m.text) lines.push(m.text);
  for (const bullet of m.bullets) lines.push(bullet);
  return lines;
}

/**
 * 生成简历草稿（纯函数）：只消费已确认素材；按 JD 关键词重排；每段挂素材 id；
 * 对不上的 JD 关键词列「待补充清单」；不编造。
 *
 * @param {object} input { materials, jd, now?, role? }
 */
export function buildResumeDraft(input = {}) {
  if (!isPlainObject(input)) fail("INVALID_FIELD", "generate 输入必须是对象");
  const now = typeof input.now === "string" && input.now.trim() ? input.now.trim() : new Date().toISOString();
  const jd = normalizeJd(input.jd);
  const { confirmed, excluded } = normalizeMaterials(input.materials);
  const roleOverride = asString(input.role);
  const keywords = extractJdKeywords(jd);

  const matchedKeywords = [];
  const unmatchedKeywords = [];
  for (const keyword of keywords) {
    const materialIds = confirmed.filter((m) => containsKeyword(searchableText(m), keyword)).map((m) => m.id);
    if (materialIds.length > 0) matchedKeywords.push({ keyword, materialIds });
    else unmatchedKeywords.push(keyword);
  }
  const matchedNames = matchedKeywords.map((x) => x.keyword);
  const scoreText = (text) => matchedNames.filter((kw) => containsKeyword(text, kw)).length;
  const scoreMaterial = (m) => scoreText(searchableText(m));

  const byKind = (kind) => confirmed.filter((m) => m.kind === kind);
  const profiles = byKind("profile");
  const intents = byKind("intent");
  const experiences = ranked(byKind("experience"), scoreMaterial);
  const projects = ranked(byKind("project"), scoreMaterial);
  const skills = ranked(byKind("skill"), scoreMaterial);
  const educations = ranked(byKind("education"), scoreMaterial);
  const others = confirmed.filter((m) => m.kind === "certificate" || m.kind === "other");

  const lines = [];
  const trace = [];

  // 标题 + 元信息
  const profileName = profiles.map((p) => p.name || p.title).find(Boolean) || "";
  const nameProfile = profiles.find((p) => p.name || p.title);
  if (nameProfile) {
    lines.push(`# ${annotate(profileName, nameProfile.id)}`);
    trace.push({ materialId: nameProfile.id, section: "profile", text: profileName });
  } else {
    lines.push("# 简历草稿");
  }
  lines.push("");
  const jdLabel = [jd.company, roleOverride || jd.role || jd.title].filter(Boolean).join(" · ") || "未命名 JD";
  lines.push(`> 目标 JD：${jdLabel} ｜ 生成时间：${now}`);
  lines.push(`> 仅使用已确认素材；每段末尾标注素材 id（\`[素材:<id>]\`），JD 提及而素材缺失的项列于「待补充清单」。`);
  lines.push("");

  // 基本信息（profile）/ 联系方式
  for (const p of profiles) {
    const contactParts = [p.contact, p.phone, p.email, p.city || p.location].filter(Boolean);
    const contactText = contactParts.join(" · ");
    if (contactText) {
      lines.push(annotate(contactText, p.id));
      trace.push({ materialId: p.id, section: "profile", text: contactText });
    }
  }
  if (profiles.some((p) => [p.contact, p.phone, p.email, p.city || p.location].some(Boolean))) lines.push("");

  // 求职意向
  const targetRole = roleOverride || jd.role || jd.title;
  const intentLines = [];
  const intentTrace = [];
  if (targetRole || jd.city) {
    const intentText = `目标岗位：${targetRole || "（JD 未写明）"}${jd.city ? ` · ${jd.city}` : ""}`;
    intentLines.push(`- ${intentText} ${MARKER_JD}`);
    intentTrace.push({ materialId: "JD", section: "intent", text: intentText });
  }
  for (const m of intents) {
    const parts = [m.role || m.title, m.city || m.location, m.salary, m.text].filter(Boolean);
    const intentText = parts.join(" · ");
    if (intentText) {
      intentLines.push(`- ${annotate(intentText, m.id)}`);
      intentTrace.push({ materialId: m.id, section: "intent", text: intentText });
    }
  }
  if (intentLines.length > 0) {
    lines.push("## 求职意向", "", ...intentLines, "");
    trace.push(...intentTrace);
  }

  // 工作经历
  if (experiences.length > 0) {
    const rendered = renderExperienceSection(experiences, scoreText);
    lines.push("## 工作经历", "", ...rendered.lines);
    trace.push(...rendered.trace);
  }

  // 项目经历
  if (projects.length > 0) {
    const rendered = renderExperienceSection(projects, scoreText);
    lines.push("## 项目经历", "", ...rendered.lines);
    trace.push(...rendered.trace);
  }

  // 技能
  if (skills.length > 0) {
    lines.push("## 技能", "");
    for (const { item: m } of skills) {
      const skillText = renderSkillLine(m, matchedNames);
      if (!skillText) continue;
      lines.push(`- ${annotate(skillText, m.id)}`);
      trace.push({ materialId: m.id, section: "skill", text: skillText });
    }
    lines.push("");
  }

  // 教育背景
  if (educations.length > 0) {
    lines.push("## 教育背景", "");
    for (const { item: m } of educations) {
      const parts = [m.school || m.title, m.major, m.degree, m.period].filter(Boolean);
      const eduText = parts.join(" · ") || m.text;
      if (!eduText) continue;
      lines.push(`- ${annotate(eduText, m.id)}`);
      trace.push({ materialId: m.id, section: "education", text: eduText });
    }
    lines.push("");
  }

  // 证书 / 其他
  if (others.length > 0) {
    lines.push("## 其他", "");
    for (const m of others) {
      for (const text of composeOthers(m)) {
        lines.push(`- ${annotate(text, m.id)}`);
        trace.push({ materialId: m.id, section: m.kind, text });
      }
    }
    lines.push("");
  }

  // 待补充清单（JD 关键词对不上已确认素材 → 交人，不编造）
  const pendingSupplement = unmatchedKeywords.map((keyword) => ({
    keyword,
    reason: PENDING_REASON,
  }));
  lines.push("## 待补充清单", "");
  if (pendingSupplement.length > 0) {
    lines.push("以下为 JD 提及、但已确认素材中找不到对应内容的关键词；未写入简历正文，请本人补充并确认后再使用。", "");
    for (const { keyword } of pendingSupplement) {
      lines.push(`- ${keyword} —— JD 提及，已确认素材无对应内容，未写入正文（待本人补充确认） ${MARKER_JD}`);
    }
  } else {
    lines.push("（无：JD 提及的关键词均已在已确认素材中找到对应内容）");
  }
  lines.push("");

  // 出处索引
  const usedIds = [...new Set(trace.map((t) => t.materialId))].filter((id) => id !== "JD");
  if (usedIds.length > 0) {
    lines.push("## 出处索引", "");
    const byId = new Map(confirmed.map((m) => [m.id, m]));
    for (const id of usedIds) {
      const m = byId.get(id);
      lines.push(`- \`${id}\`：${sourceLine(m)}`);
    }
    lines.push("");
  }

  const markdown = `${lines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd()}\n`;

  const counts = {
    confirmed: confirmed.length,
    unconfirmed: excluded.unconfirmed.length,
    deleted: excluded.deleted.length,
    used: usedIds.length,
  };

  return {
    schema: SCHEMA,
    now,
    jd: { title: jd.title, company: jd.company, role: targetRole, city: jd.city },
    keywords,
    matchedKeywords,
    unmatchedKeywords,
    pendingSupplement,
    materials: {
      used: usedIds,
      excluded: { unconfirmed: excluded.unconfirmed, deleted: excluded.deleted },
      counts,
    },
    trace,
    markdown,
  };
}