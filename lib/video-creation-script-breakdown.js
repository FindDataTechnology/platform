// ── 剧创：一句剧本 → 结构化分镜与生成提示词（product-blueprints/video-creation.yaml us-jc-script-structured）──
//
// 三条纪律：
//   1. 每镜三段齐全：镜号（shot_no）+ 镜头描述（description）+ 生成提示词（prompt）；
//      缺任一段具名报错（SHOT_MISSING_DESCRIPTION / SHOT_MISSING_PROMPT / SHOT_INVALID_NO），
//      不把半截分镜当结构化产物交出去。
//   2. 可再喂：拆解产物是纯 JSON（schema=video-creation-script-breakdown/1），
//      validateBreakdown 校验后可原样作为下一步输入（渲染与改写消费同一份结构）；
//      reviseShot 在同一份结构上改词，不丢镜号与其余镜头。
//   3. 提示词原样进渲染：toRenderRequest / submitShotRender 把 shot.prompt 逐字交给
//      VideoGenerationJobQueue.submit（不裁空白、不加前后缀、不改格式），渲染任务受理即
//      原样记入 job.prompt。登录态由调用方经 options.user 传入（不写进拆解产物），
//      缺登录态按 us-jc-quota-honest 口径由队列报 LOGIN_REQUIRED、不建任务不计费。
//
// 范围边界：剧创产品本体在 juchuang.finddatatech.cloud / fd-juchuang，本模块不调用外部
// LLM / fd-juchuang-api，只做仓内可判的确定性拆解与结构口径器；真实线上生成仍以
// us-jc-shot-to-video / us-jc-asset-verifiable 的 2026-12-01 实测锚为准。

export const SCHEMA = "video-creation-script-breakdown/1";

/** 每镜必须带齐的三段（顺序即「镜号 → 镜头描述 → 提示词」）。 */
export const SHOT_SEGMENTS = Object.freeze([
  Object.freeze({ key: "shot_no", label: "镜号" }),
  Object.freeze({ key: "description", label: "镜头描述" }),
  Object.freeze({ key: "prompt", label: "生成提示词" }),
]);

// 默认风格前缀取自 web/public/domains.json video-creation.demo.sample.body 的第 0 镜提示词：
// 「【第 0 镜·生成提示词】电影感写实画风，柔和自然光影，35mm 胶片质感｜…」。
export const DEFAULT_STYLE = "电影感写实画风，柔和自然光影，35mm 胶片质感";

export class ScriptBreakdownError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "ScriptBreakdownError";
    this.code = code;
    Object.assign(this, extra);
  }

  toJSON() {
    const out = { code: this.code, message: this.message };
    for (const key of ["field", "shot_no", "available"]) {
      if (this[key] !== undefined && this[key] !== null) out[key] = this[key];
    }
    return out;
  }
}

const isBlank = (value) => value === undefined || value === null || String(value).trim() === "";

// 一句剧本的分镜切分：先按句读（；;。!?！？换行）切；只有一句时再按子句（，,）切。
// 切不出多段就整句算 1 镜——不硬拆、不编造不存在的镜头。
const SENTENCE_SPLIT = /[；;。\n\r]+|[!?！？]+/;
const CLAUSE_SPLIT = /[，,]+/;
const LEADING_LABEL = /^(?:第\s*\d+\s*镜|镜头\s*\d+|\d+\s*[.、:：)）])\s*[：:·\-—]?\s*/;

function cleanBeat(raw) {
  const beat = String(raw).trim();
  const stripped = beat.replace(LEADING_LABEL, "").trim();
  return stripped || beat;
}

function splitBeats(script) {
  const sentences = script.split(SENTENCE_SPLIT).map((s) => s.trim()).filter(Boolean);
  if (sentences.length >= 2) return sentences;
  const only = sentences[0] ?? "";
  if (!only) return [];
  const clauses = only.split(CLAUSE_SPLIT).map((s) => s.trim()).filter(Boolean);
  if (clauses.length >= 2 && clauses.every((c) => cleanBeat(c).length >= 2)) return clauses;
  return [only];
}

function normalizeStyle(style) {
  if (style === undefined || style === null) return DEFAULT_STYLE;
  if (typeof style !== "string") {
    throw new ScriptBreakdownError("INVALID_STYLE", `style 必须是字符串：${JSON.stringify(style)}`, { field: "style" });
  }
  return style.trim();
}

function normalizeShotNo(value, field = "shot_no") {
  let n = value;
  if (typeof n === "string" && /^\d+$/.test(n.trim())) n = Number(n.trim());
  if (typeof n !== "number" || !Number.isInteger(n) || n < 0) {
    throw new ScriptBreakdownError("SHOT_INVALID_NO", `${field} 必须是非负整数：${JSON.stringify(value)}`, { field });
  }
  return n;
}

function requireSegment(value, field, code, index) {
  if (typeof value !== "string" || value.trim() === "") {
    const label = field === "description" ? "镜头描述" : "生成提示词";
    throw new ScriptBreakdownError(code, `第 ${index} 镜缺${label}（${field} 必填）`, { shot_no: index, field });
  }
  return value.trim();
}

function normalizeSize(value, field) {
  let n = value;
  if (typeof n === "string" && /^\d+$/.test(n.trim())) n = Number(n.trim());
  if (typeof n !== "number" || !Number.isInteger(n) || n <= 0) {
    throw new ScriptBreakdownError("INVALID_SIZE", `${field} 必须是正整数像素：${JSON.stringify(value)}`, { field });
  }
  return n;
}

/** 组合一条生成提示词：有风格前缀时用「风格｜镜头描述」（与 demo sample 同形），否则就是镜头描述。 */
export function composePrompt(style, description) {
  const d = String(description ?? "").trim();
  const s = String(style ?? "").trim();
  return s ? `${s}｜${d}` : d;
}

function makeShot(shotNo, description, prompt) {
  return { shot_no: shotNo, shot_label: `第 ${shotNo} 镜`, description, prompt };
}

function normalizeExplicitShot(raw, index, style) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ScriptBreakdownError("INVALID_SHOT", `shots[${index}] 必须是 { shot_no?, description, prompt? } 对象`, {
      field: `shots[${index}]`,
    });
  }
  const rawNo = raw.shot_no ?? raw.shotNo ?? raw.no ?? index;
  const shotNo = normalizeShotNo(rawNo, `shots[${index}].shot_no`);
  const description = String(raw.description ?? raw.shot_description ?? raw.desc ?? "").trim();
  if (!description) {
    throw new ScriptBreakdownError("SHOT_MISSING_DESCRIPTION", `第 ${index} 镜缺镜头描述（description 必填）`, {
      shot_no: index,
      field: "description",
    });
  }
  const prompt = isBlank(raw.prompt) ? composePrompt(style, description) : String(raw.prompt).trim();
  return makeShot(shotNo, description, prompt);
}

/**
 * 一句剧本（或 { script, style?, shots? }）→ 结构化拆解产物：
 *   { schema, script, style, shot_count, shots: [{ shot_no, shot_label, description, prompt }] }
 * 传入 shots 时按显式分镜归一化（缺提示词用 style+description 派生）；否则按句读确定性切分。
 */
export function breakdownScript(input, options = {}) {
  let script;
  let styleRaw;
  let explicitShots;
  if (typeof input === "string") {
    script = input;
    styleRaw = options.style;
    explicitShots = options.shots;
  } else if (input && typeof input === "object" && !Array.isArray(input)) {
    script = input.script;
    styleRaw = input.style ?? options.style;
    explicitShots = input.shots ?? options.shots;
  } else {
    throw new ScriptBreakdownError("INVALID_SCRIPT", "script 必须是字符串或 { script, style?, shots? } 对象", {
      field: "script",
    });
  }
  if (typeof script !== "string" || script.trim() === "") {
    throw new ScriptBreakdownError("MISSING_SCRIPT", "script 必填，不能为空", { field: "script" });
  }
  const style = normalizeStyle(styleRaw);
  const trimmedScript = script.trim();

  let shots;
  if (explicitShots !== undefined && explicitShots !== null) {
    if (!Array.isArray(explicitShots) || explicitShots.length === 0) {
      throw new ScriptBreakdownError("MISSING_SHOTS", "shots 必须是非空数组（至少 1 镜）", { field: "shots" });
    }
    shots = explicitShots.map((raw, index) => normalizeExplicitShot(raw, index, style));
  } else {
    const beats = splitBeats(trimmedScript);
    if (beats.length === 0) {
      throw new ScriptBreakdownError("MISSING_SCRIPT", "script 必填，不能为空", { field: "script" });
    }
    shots = beats.map((beat, index) => {
      const description = cleanBeat(beat);
      return makeShot(index, description, composePrompt(style, description));
    });
  }
  return validateBreakdown({ schema: SCHEMA, script: trimmedScript, style, shots });
}

/** 校验并归一化拆解产物（纯 JSON 往返可再喂）：缺段、镜号漂移具名报错，返回规范副本。 */
export function validateBreakdown(breakdown) {
  if (!breakdown || typeof breakdown !== "object" || Array.isArray(breakdown)) {
    throw new ScriptBreakdownError("INVALID_BREAKDOWN", "拆解产物必须是对象（schema=video-creation-script-breakdown/1）", {
      field: "breakdown",
    });
  }
  if (breakdown.schema !== SCHEMA) {
    throw new ScriptBreakdownError("INVALID_BREAKDOWN", `schema 必须是 ${SCHEMA}：${JSON.stringify(breakdown.schema)}`, {
      field: "schema",
    });
  }
  if (typeof breakdown.script !== "string" || breakdown.script.trim() === "") {
    throw new ScriptBreakdownError("MISSING_SCRIPT", "script 必填，不能为空", { field: "script" });
  }
  const style = normalizeStyle(breakdown.style);
  if (!Array.isArray(breakdown.shots) || breakdown.shots.length === 0) {
    throw new ScriptBreakdownError("MISSING_SHOTS", "shots 必须是非空数组（至少 1 镜）", { field: "shots" });
  }
  const shots = breakdown.shots.map((raw, index) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new ScriptBreakdownError("INVALID_SHOT", `shots[${index}] 必须是对象`, { field: `shots[${index}]` });
    }
    const shotNo = normalizeShotNo(raw.shot_no, `shots[${index}].shot_no`);
    if (shotNo !== index) {
      throw new ScriptBreakdownError(
        "SHOT_NO_NOT_SEQUENTIAL",
        `分镜号必须从 0 起连续递增：第 ${index} 个分镜的 shot_no=${shotNo}`,
        { shot_no: shotNo, field: `shots[${index}].shot_no` },
      );
    }
    const description = requireSegment(raw.description, "description", "SHOT_MISSING_DESCRIPTION", index);
    const prompt = requireSegment(raw.prompt, "prompt", "SHOT_MISSING_PROMPT", index);
    return makeShot(shotNo, description, prompt);
  });
  return {
    schema: SCHEMA,
    script: breakdown.script.trim(),
    style,
    shot_count: shots.length,
    shots,
  };
}

/** 按镜号取一镜（读的是校验后的规范副本）；未知镜号 SHOT_NOT_FOUND 并列出可用镜号。 */
export function shotAt(breakdown, shotNo) {
  const clean = validateBreakdown(breakdown);
  const no = normalizeShotNo(shotNo, "shot_no");
  const shot = clean.shots.find((item) => item.shot_no === no);
  if (!shot) {
    const available = clean.shots.map((item) => item.shot_no);
    throw new ScriptBreakdownError(
      "SHOT_NOT_FOUND",
      `分镜不存在：第 ${no} 镜（可用镜号 ${available.join(", ")}）`,
      { shot_no: no, available },
    );
  }
  return shot;
}

/**
 * 在同一份结构上改写某一镜（description / prompt），返回新的拆解产物，不改原对象。
 * 只改 description 而没给 prompt 时，提示词按 style+新描述联动重算；显式给 prompt 则原样采用。
 */
export function reviseShot(breakdown, shotNo, patch = {}) {
  const clean = validateBreakdown(breakdown);
  const shot = shotAt(clean, shotNo);
  if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
    throw new ScriptBreakdownError("INVALID_PATCH", "patch 必须是 { description?, prompt? } 对象", { field: "patch" });
  }
  const hasDescription = patch.description !== undefined;
  const hasPrompt = patch.prompt !== undefined;
  if (!hasDescription && !hasPrompt) {
    throw new ScriptBreakdownError("EMPTY_PATCH", "patch 至少要给 description 或 prompt 之一", { field: "patch" });
  }
  const shots = clean.shots.map((item) => ({ ...item }));
  const target = shots[shot.shot_no];
  if (hasDescription) {
    target.description = requireSegment(patch.description, "description", "SHOT_MISSING_DESCRIPTION", shot.shot_no);
    if (!hasPrompt) target.prompt = composePrompt(clean.style, target.description);
  }
  if (hasPrompt) {
    target.prompt = requireSegment(patch.prompt, "prompt", "SHOT_MISSING_PROMPT", shot.shot_no);
  }
  return validateBreakdown({ ...clean, shots });
}

/** 由拆解产物的一镜构造渲染请求：prompt 原样取自 shot.prompt，不改写格式。 */
export function toRenderRequest(breakdown, shotNo, options = {}) {
  const shot = shotAt(breakdown, shotNo);
  const lane = typeof options.lane === "string" && options.lane.trim() ? options.lane.trim() : "generate";
  const width = normalizeSize(options.width ?? 1024, "width");
  const height = normalizeSize(options.height ?? 1024, "height");
  return {
    shot_no: shot.shot_no,
    shot_label: shot.shot_label,
    description: shot.description,
    prompt: shot.prompt,
    lane,
    width,
    height,
    ...(options.route !== undefined ? { route: options.route } : {}),
  };
}

/**
 * 把某一镜的提示词直接提交渲染队列（VideoGenerationJobQueue.submit）：
 * prompt 逐字传入，任务受理即原样记入 job.prompt；返回 { shot, request, job }。
 * options.user 是已登录调用者（会话身份，来自调用方，不写进拆解产物）；
 * 缺登录态时队列按 LOGIN_REQUIRED 拒绝，不建任务不计费。
 */
export function submitShotRender(breakdown, shotNo, queue, options = {}) {
  if (!queue || typeof queue.submit !== "function") {
    throw new ScriptBreakdownError(
      "RENDER_QUEUE_UNAVAILABLE",
      "submitShotRender 需要提供可用的渲染任务队列（VideoGenerationJobQueue）",
      { field: "queue" },
    );
  }
  const request = toRenderRequest(breakdown, shotNo, options);
  const job = queue.submit(
    {
      prompt: request.prompt,
      lane: request.lane,
      width: request.width,
      height: request.height,
      ...(request.route !== undefined ? { route: request.route } : {}),
      ...(options.job_id !== undefined ? { job_id: options.job_id } : {}),
      ...(options.ts !== undefined ? { ts: options.ts } : {}),
    },
    { user: options.user },
  );
  const shot = {
    shot_no: request.shot_no,
    shot_label: request.shot_label,
    description: request.description,
    prompt: request.prompt,
  };
  return { shot, request, job };
}

export default {
  SCHEMA,
  SHOT_SEGMENTS,
  DEFAULT_STYLE,
  ScriptBreakdownError,
  composePrompt,
  breakdownScript,
  validateBreakdown,
  shotAt,
  reviseShot,
  toRenderRequest,
  submitShotRender,
};