// ── 人的信息面（Human Surface）· 统一信封 human-brief/1 ────────────────────
//
// 场景无关的「AI 投递给人的一条信息」契约：投什么（kind）/ 为什么找你（whyMe）/
// 要你做什么（asks）/ 多快（priority + deadline）/ 怎么做（actions）/ 做完怎么回写
// （source）/ 证据与预算是多少。校验是入口门禁：不合格的投递在入口被拒，
// 不落到人身上。
//
// 这是纯函数模块（无 IO）：validate / normalize / summarize / 状态机 / 过滤检索。

export const HUMAN_BRIEF_SCHEMA = "human-brief/1";
export const HUMAN_BRIEF_RECORD_SCHEMA = "human-brief-record/1";
export const HUMAN_BRIEF_API_SCHEMA = "human-brief-api/1";

export const HUMAN_BRIEF_KINDS = Object.freeze([
  "decision", // 要你拍板
  "task", // 要你做
  "alert", // 异常/风险，要你知道
  "change", // 系统/状态发生变化，要你知道
  "answer", // 对上一轮的回复
  "report", // 阶段性报告
  "question", // AI 反问/澄清
]);

export const HUMAN_BRIEF_ASKS = Object.freeze(["decide", "do", "reply", "read", "none"]);
export const HUMAN_BRIEF_PRIORITIES = Object.freeze(["low", "normal", "high"]);
export const HUMAN_BRIEF_STATES = Object.freeze([
  "delivered",
  "seen",
  "read",
  "acted",
  "replied",
  "decided",
  "snoozed",
  "dismissed",
  "expired",
  "retracted",
  "superseded",
]);

export const HUMAN_BRIEF_OPEN_STATES = Object.freeze(["delivered", "seen", "read", "snoozed"]);
export const HUMAN_BRIEF_TERMINAL_STATES = Object.freeze([
  "acted",
  "replied",
  "decided",
  "dismissed",
  "expired",
  "retracted",
  "superseded",
]);

export const HUMAN_BRIEF_ACTIONS = Object.freeze([
  "seen",
  "read",
  "decide",
  "do",
  "reply",
  "snooze",
  "dismiss",
  "delegate",
  "ask_back",
]);

export const HUMAN_BRIEF_DISMISS_REASONS = Object.freeze(["irrelevant", "too_deep", "duplicate", "later"]);

export const HUMAN_BRIEF_ERROR_CODES = Object.freeze({
  BRIEF_FIELD_MISSING: "BRIEF_FIELD_MISSING",
  SUMMARY_TOO_LONG: "SUMMARY_TOO_LONG",
  NO_EVIDENCE: "NO_EVIDENCE",
  UNKNOWN_KIND: "UNKNOWN_KIND",
  NEEDS_HUMAN_MISMATCH: "NEEDS_HUMAN_MISMATCH",
  DECISION_OPTIONS_MISSING: "DECISION_OPTIONS_MISSING",
  TITLE_NOT_A_CLAIM: "TITLE_NOT_A_CLAIM",
  ITEM_TOO_HEAVY: "ITEM_TOO_HEAVY",
  DUPLICATE_BRIEF: "DUPLICATE_BRIEF",
  RECIPIENT_MISSING: "RECIPIENT_MISSING",
  URGENT_REQUIRES_REASON: "URGENT_REQUIRES_REASON",
  EXPIRED_ALREADY: "EXPIRED_ALREADY",
  WRITEBACK_TARGET_MISSING: "WRITEBACK_TARGET_MISSING",
  // 处理/回写阶段
  BRIEF_NOT_FOUND: "BRIEF_NOT_FOUND",
  BRIEF_ID_INVALID: "BRIEF_ID_INVALID",
  BRIEF_RECORD_CORRUPT: "BRIEF_RECORD_CORRUPT",
  BRIEF_SUPERSEDE_TARGET_MISSING: "BRIEF_SUPERSEDE_TARGET_MISSING",
  UNKNOWN_ACTION: "UNKNOWN_ACTION",
  BAD_STATE_TRANSITION: "BAD_STATE_TRANSITION",
  ACTION_FIELD_MISSING: "ACTION_FIELD_MISSING",
  OPTION_INVALID: "OPTION_INVALID",
});

export const DEFAULT_MAX_ITEM_SECONDS = 300; // 单条默认上限 5 分钟
export const DEFAULT_DAILY_BUDGET_MINUTES = 10; // 每日默认预算 10 分钟
export const MAX_SUMMARY_ITEMS = 3;
export const MAX_SUMMARY_CHARS = 280;
export const MAX_TITLE_CHARS = 120;
export const MAX_WHY_ME_CHARS = 240;

const BRIEF_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const GENERIC_TITLE_RE =
  /^(?:新消息|通知|公告|提醒|简报|汇总|报告|更新|消息|周报|日报|月报|notice|notification|update|summary|reminder|digest|newsletter|report)$/i;
const GENERIC_TITLE_SUFFIX_RE = /(?:通知|公告|简报|周报|日报|月报|汇总|update|summary|digest|roundup|newsletter)$/i;

function isNonEmptyString(v) {
  return typeof v === "string" && v.trim().length > 0;
}

function toIsoOrNull(v) {
  if (v === undefined || v === null || v === "") return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

export function isBriefId(value) {
  return typeof value === "string" && BRIEF_ID_RE.test(value.trim());
}

export function isValidBriefId(value) {
  return isBriefId(value);
}

/** 由 asks.what 推导「是否真的需要人动手」。 */
export function deriveNeedsHuman(asksWhat) {
  return asksWhat === "decide" || asksWhat === "do" || asksWhat === "reply";
}

export function isBriefOpenState(state) {
  return HUMAN_BRIEF_OPEN_STATES.includes(state);
}

export function isBriefTerminalState(state) {
  return HUMAN_BRIEF_TERMINAL_STATES.includes(state);
}

/**
 * 归一化：补默认值、裁剪空白字段。不做校验。
 */
export function normalizeHumanBrief(raw, { now = Date.now() } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw Object.assign(new Error("brief 必须是对象"), { code: HUMAN_BRIEF_ERROR_CODES.BRIEF_FIELD_MISSING });
  }
  const at = typeof now === "number" ? new Date(now).toISOString() : toIsoOrNull(now) ?? new Date().toISOString();
  const asksRaw = raw.asks && typeof raw.asks === "object" ? raw.asks : {};
  const asksWhat = isNonEmptyString(asksRaw.what) ? asksRaw.what.trim() : "";
  const recipientRaw = raw.recipient && typeof raw.recipient === "object" ? raw.recipient : {};
  const sourceRaw = raw.source && typeof raw.source === "object" ? raw.source : {};
  const producedByRaw = raw.producedBy && typeof raw.producedBy === "object" ? raw.producedBy : {};

  const asks = {
    what: asksWhat,
    ...(asksRaw.deadline ? { deadline: toIsoOrNull(asksRaw.deadline) ?? String(asksRaw.deadline) } : {}),
    ...(Array.isArray(asksRaw.options)
      ? {
          options: asksRaw.options.map((o) => {
            if (o && typeof o === "object") {
              return {
                id: String(o.id ?? "").trim(),
                label: String(o.label ?? "").trim(),
                ...(o.consequence ? { consequence: String(o.consequence) } : {}),
              };
            }
            return { id: String(o ?? "").trim(), label: String(o ?? "").trim() };
          }),
        }
      : {}),
    ...(asksRaw.allowOther !== undefined ? { allowOther: Boolean(asksRaw.allowOther) } : {}),
  };

  const needsHumanRaw = raw.needsHuman;
  const needsHuman =
    typeof needsHumanRaw === "boolean" ? needsHumanRaw : asksWhat ? deriveNeedsHuman(asksWhat) : false;

  return {
    schema: HUMAN_BRIEF_SCHEMA,
    briefId: typeof raw.briefId === "string" ? raw.briefId.trim() : raw.briefId,
    dedupeKey: typeof raw.dedupeKey === "string" ? raw.dedupeKey.trim() : raw.dedupeKey,
    version: raw.version ?? 1,
    kind: typeof raw.kind === "string" ? raw.kind.trim() : raw.kind,
    title: typeof raw.title === "string" ? raw.title.trim() : raw.title,
    summary: Array.isArray(raw.summary)
      ? raw.summary.map((s) => (typeof s === "string" ? s.trim() : s))
      : raw.summary,
    whyMe: typeof raw.whyMe === "string" ? raw.whyMe.trim() : raw.whyMe,
    source: {
      type: typeof sourceRaw.type === "string" ? sourceRaw.type.trim() : sourceRaw.type,
      id: typeof sourceRaw.id === "string" ? sourceRaw.id.trim() : sourceRaw.id,
      ...(sourceRaw.url ? { url: String(sourceRaw.url).trim() } : {}),
    },
    evidence: Array.isArray(raw.evidence)
      ? raw.evidence.map((ev) => {
          if (ev && typeof ev === "object" && !Array.isArray(ev)) {
            return {
              ...ev,
              ...(ev.kind ? { kind: String(ev.kind) } : {}),
              ...(ev.label ? { label: String(ev.label).trim() } : {}),
              ...(ev.ref ? { ref: String(ev.ref).trim() } : {}),
              ...(ev.url ? { url: String(ev.url).trim() } : {}),
              ...(ev.text ? { text: String(ev.text).trim() } : {}),
            };
          }
          return ev;
        })
      : raw.evidence,
    asks,
    needsHuman,
    priority: typeof raw.priority === "string" && raw.priority.trim() ? raw.priority.trim() : "normal",
    ...(raw.urgencyReason ? { urgencyReason: String(raw.urgencyReason).trim() } : {}),
    estSeconds: raw.estSeconds,
    ...(Array.isArray(raw.links) ? { links: raw.links } : {}),
    recipient: {
      owner: typeof recipientRaw.owner === "string" ? recipientRaw.owner.trim() : recipientRaw.owner,
      ...(Array.isArray(recipientRaw.watchers)
        ? { watchers: recipientRaw.watchers.map((w) => String(w).trim()).filter(Boolean) }
        : { watchers: [] }),
    },
    producedBy: {
      agent: typeof producedByRaw.agent === "string" ? producedByRaw.agent.trim() : producedByRaw.agent,
      ...(producedByRaw.runId ? { runId: String(producedByRaw.runId).trim() } : {}),
    },
    producedAt: toIsoOrNull(raw.producedAt) ?? at,
    expiresAt: toIsoOrNull(raw.expiresAt),
    ...(raw.thread && typeof raw.thread === "object"
      ? {
          thread: {
            ...(raw.thread.rootId ? { rootId: String(raw.thread.rootId).trim() } : {}),
            ...(raw.thread.prevId ? { prevId: String(raw.thread.prevId).trim() } : {}),
          },
        }
      : {}),
    supersedes: typeof raw.supersedes === "string" && raw.supersedes.trim() ? raw.supersedes.trim() : null,
    state: typeof raw.state === "string" && raw.state.trim() ? raw.state.trim() : "delivered",
    ...(raw.resolution ? { resolution: raw.resolution } : {}),
    ...(Array.isArray(raw.delegations) ? { delegations: raw.delegations } : {}),
    ...(Array.isArray(raw.askBacks) ? { askBacks: raw.askBacks } : {}),
  };
}

/**
 * 校验 human-brief/1 信封。返回 { ok, errors: [{code, path, message}], brief }。
 * 只有 ok=true 的信封才允许进入 store / 路由。
 */
export function validateHumanBrief(raw, { now = Date.now(), maxItemSeconds = DEFAULT_MAX_ITEM_SECONDS } = {}) {
  const errors = [];
  const add = (code, path, message) => errors.push({ code, path, message });
  const C = HUMAN_BRIEF_ERROR_CODES;

  let brief;
  try {
    brief = normalizeHumanBrief(raw, { now });
  } catch (e) {
    add(e?.code ?? C.BRIEF_FIELD_MISSING, "brief", e?.message ?? String(e));
    return { ok: false, errors, brief: null };
  }

  if (!isBriefId(brief.briefId)) add(C.BRIEF_FIELD_MISSING, "briefId", "briefId 必填且只允许 [A-Za-z0-9._-]（≤64 字符）");
  if (!isNonEmptyString(brief.dedupeKey)) add(C.BRIEF_FIELD_MISSING, "dedupeKey", "dedupeKey 必填");
  if (!Number.isInteger(brief.version) || brief.version < 1) {
    add(C.BRIEF_FIELD_MISSING, "version", "version 必须是 ≥1 的整数");
  }

  if (!isNonEmptyString(brief.kind)) {
    add(C.BRIEF_FIELD_MISSING, "kind", "kind 必填");
  } else if (!HUMAN_BRIEF_KINDS.includes(brief.kind)) {
    add(C.UNKNOWN_KIND, "kind", `kind 只能是 ${HUMAN_BRIEF_KINDS.join("|")}`);
  }

  if (!isNonEmptyString(brief.title)) {
    add(C.BRIEF_FIELD_MISSING, "title", "title 必填");
  } else {
    if (brief.title.length > MAX_TITLE_CHARS) {
      add(C.SUMMARY_TOO_LONG, "title", `title 超过 ${MAX_TITLE_CHARS} 字符`);
    }
    const generic =
      GENERIC_TITLE_RE.test(brief.title) ||
      (brief.title.length <= 16 && GENERIC_TITLE_SUFFIX_RE.test(brief.title)) ||
      brief.title.length < 6;
    if (generic) add(C.TITLE_NOT_A_CLAIM, "title", "title 必须是一句结论/主张，不能是泛标题（如“通知”“汇总”）");
  }

  if (!Array.isArray(brief.summary) || brief.summary.length === 0) {
    add(C.BRIEF_FIELD_MISSING, "summary", "summary 必填且至少 1 条");
  } else {
    if (brief.summary.length > MAX_SUMMARY_ITEMS) {
      add(C.SUMMARY_TOO_LONG, "summary", `summary 最多 ${MAX_SUMMARY_ITEMS} 条`);
    }
    brief.summary.forEach((s, i) => {
      if (!isNonEmptyString(s)) add(C.BRIEF_FIELD_MISSING, `summary[${i}]`, "summary 每条必须是非空字符串");
      else if (s.length > MAX_SUMMARY_CHARS) add(C.SUMMARY_TOO_LONG, `summary[${i}]`, `summary 每条 ≤ ${MAX_SUMMARY_CHARS} 字符`);
    });
  }

  if (!isNonEmptyString(brief.whyMe)) {
    add(C.BRIEF_FIELD_MISSING, "whyMe", "whyMe 必填（为什么找你）");
  } else if (brief.whyMe.length > MAX_WHY_ME_CHARS) {
    add(C.SUMMARY_TOO_LONG, "whyMe", `whyMe ≤ ${MAX_WHY_ME_CHARS} 字符`);
  }

  if (!isNonEmptyString(brief.source?.type) || !isNonEmptyString(brief.source?.id)) {
    add(C.WRITEBACK_TARGET_MISSING, "source", "source.type / source.id 必填（处理结果回写到哪）");
  }

  if (!Array.isArray(brief.evidence) || brief.evidence.length === 0) {
    add(C.NO_EVIDENCE, "evidence", "evidence 至少 1 条（来源/片段/链接）");
  } else {
    brief.evidence.forEach((ev, i) => {
      const okObj = ev && typeof ev === "object" && !Array.isArray(ev);
      const hasTarget = okObj && (isNonEmptyString(ev.ref) || isNonEmptyString(ev.url) || isNonEmptyString(ev.text));
      if (!hasTarget) add(C.NO_EVIDENCE, `evidence[${i}]`, "evidence 每条必须带 ref/url/text 之一");
    });
  }

  if (!isNonEmptyString(brief.asks?.what)) {
    add(C.BRIEF_FIELD_MISSING, "asks.what", "asks.what 必填");
  } else if (!HUMAN_BRIEF_ASKS.includes(brief.asks.what)) {
    add(C.BRIEF_FIELD_MISSING, "asks.what", `asks.what 只能是 ${HUMAN_BRIEF_ASKS.join("|")}`);
  } else if (brief.asks.what === "decide") {
    const opts = Array.isArray(brief.asks.options) ? brief.asks.options : [];
    const validOpts = opts.filter((o) => isNonEmptyString(o?.id) && isNonEmptyString(o?.label));
    if (validOpts.length === 0) {
      add(C.DECISION_OPTIONS_MISSING, "asks.options", "asks.what=decide 必须带 options（{id,label}）");
    } else if (validOpts.length !== opts.length) {
      add(C.DECISION_OPTIONS_MISSING, "asks.options", "options 每条必须带 id 与 label");
    }
    if (brief.asks.deadline !== undefined && brief.asks.deadline !== null && !toIsoOrNull(brief.asks.deadline)) {
      add(C.BRIEF_FIELD_MISSING, "asks.deadline", "deadline 必须是 ISO 时间");
    }
  }

  if (typeof raw?.needsHuman === "boolean" && isNonEmptyString(brief.asks?.what)) {
    const derived = deriveNeedsHuman(brief.asks.what);
    if (raw.needsHuman !== derived) {
      add(C.NEEDS_HUMAN_MISMATCH, "needsHuman", `needsHuman 与 asks.what=${brief.asks.what} 不一致（应为 ${derived}）`);
    }
  }

  if (!HUMAN_BRIEF_PRIORITIES.includes(brief.priority)) {
    add(C.BRIEF_FIELD_MISSING, "priority", `priority 只能是 ${HUMAN_BRIEF_PRIORITIES.join("|")}`);
  }
  if (brief.priority === "high" && !isNonEmptyString(brief.urgencyReason)) {
    add(C.URGENT_REQUIRES_REASON, "urgencyReason", "priority=high 必须写 urgencyReason");
  }

  if (brief.estSeconds === undefined || brief.estSeconds === null) {
    add(C.BRIEF_FIELD_MISSING, "estSeconds", "estSeconds 必填（估计处理秒数）");
  } else if (!Number.isFinite(brief.estSeconds) || brief.estSeconds <= 0 || !Number.isInteger(brief.estSeconds)) {
    add(C.BRIEF_FIELD_MISSING, "estSeconds", "estSeconds 必须是正整数（秒）");
  } else if (brief.estSeconds > maxItemSeconds) {
    add(C.ITEM_TOO_HEAVY, "estSeconds", `单条 estSeconds 超过上限 ${maxItemSeconds}s：请拆分或降到可一次处理`);
  }

  if (!isNonEmptyString(brief.recipient?.owner)) {
    add(C.RECIPIENT_MISSING, "recipient.owner", "recipient.owner 必填（这条投给谁）");
  }
  if (!isNonEmptyString(brief.producedBy?.agent)) {
    add(C.BRIEF_FIELD_MISSING, "producedBy.agent", "producedBy.agent 必填（谁投的）");
  }

  if (brief.expiresAt) {
    const exp = Date.parse(brief.expiresAt);
    if (Number.isNaN(exp)) add(C.BRIEF_FIELD_MISSING, "expiresAt", "expiresAt 不是合法时间");
    else if (exp <= Number(now)) add(C.EXPIRED_ALREADY, "expiresAt", "expiresAt 已经过期");
  }
  if (brief.producedAt && Number.isNaN(Date.parse(brief.producedAt))) {
    add(C.BRIEF_FIELD_MISSING, "producedAt", "producedAt 不是合法时间");
  }
  if (!HUMAN_BRIEF_STATES.includes(brief.state)) {
    add(C.BRIEF_FIELD_MISSING, "state", `state 只能是 ${HUMAN_BRIEF_STATES.join("|")}`);
  }

  return { ok: errors.length === 0, errors, brief };
}

/** 列表用摘要（不含完整 evidence）。 */
export function summarizeHumanBrief(brief, { now = Date.now() } = {}) {
  const expired =
    isBriefOpenState(brief.state) && brief.expiresAt ? Date.parse(brief.expiresAt) <= Number(now) : false;
  return {
    briefId: brief.briefId,
    dedupeKey: brief.dedupeKey,
    version: brief.version,
    kind: brief.kind,
    title: brief.title,
    whyMe: brief.whyMe,
    needsHuman: brief.needsHuman,
    priority: brief.priority,
    state: brief.state,
    expired,
    owner: brief.recipient?.owner ?? null,
    asks: brief.asks,
    estSeconds: brief.estSeconds,
    producedBy: brief.producedBy?.agent ?? null,
    producedAt: brief.producedAt,
    expiresAt: brief.expiresAt ?? null,
    thread: brief.thread ?? null,
    supersedes: brief.supersedes ?? null,
    resolution: brief.resolution ?? null,
  };
}

/** 状态机：把一次人工/系统动作应用到 brief 上。返回 { ok, errors, brief }（不 mutate 入参）。 */
export function applyHumanBriefAction(brief, input, { now = Date.now(), actor = "unknown" } = {}) {
  const C = HUMAN_BRIEF_ERROR_CODES;
  const errors = [];
  const add = (code, path, message) => errors.push({ code, path, message });
  const at = new Date(Number(now)).toISOString();
  const action = typeof input?.action === "string" ? input.action.trim() : "";

  if (!HUMAN_BRIEF_ACTIONS.includes(action)) {
    add(C.UNKNOWN_ACTION, "action", `action 只能是 ${HUMAN_BRIEF_ACTIONS.join("|")}`);
    return { ok: false, errors, brief: null };
  }
  if (!isBriefOpenState(brief.state)) {
    add(C.BAD_STATE_TRANSITION, "state", `当前状态 ${brief.state} 已是终态，不能再执行 ${action}`);
    return { ok: false, errors, brief: null };
  }

  const next = structuredClone(brief);
  next.updatedAt = at;
  const entry = { at, by: actor, action };
  next.history = Array.isArray(brief.history) ? [...brief.history, entry] : [entry];

  if (action === "seen") {
    next.state = brief.state === "delivered" ? "seen" : brief.state;
  } else if (action === "read") {
    next.state = brief.state === "delivered" || brief.state === "seen" ? "read" : brief.state;
  } else if (action === "decide") {
    const option = typeof input.option === "string" ? input.option.trim() : "";
    const options = Array.isArray(brief.asks?.options) ? brief.asks.options : [];
    if (!option) {
      add(C.ACTION_FIELD_MISSING, "option", "decide 需要 option（所选选项 id）");
    } else if (options.length > 0 && !options.some((o) => o.id === option) && !(brief.asks?.allowOther && option === "other")) {
      add(C.OPTION_INVALID, "option", `option 不在可选范围内：${options.map((o) => o.id).join("|")}`);
    }
    if (errors.length) return { ok: false, errors, brief: null };
    next.state = "decided";
    next.resolution = { action, option, ...(input.text ? { text: String(input.text) } : {}), at, by: actor };
  } else if (action === "do") {
    next.state = "acted";
    next.resolution = { action, ...(input.note ? { note: String(input.note) } : {}), at, by: actor };
  } else if (action === "reply") {
    const text = typeof input.text === "string" ? input.text.trim() : "";
    if (!text) {
      add(C.ACTION_FIELD_MISSING, "text", "reply 需要 text");
      return { ok: false, errors, brief: null };
    }
    next.state = "replied";
    next.resolution = { action, text, at, by: actor };
  } else if (action === "snooze") {
    const untilRaw = input.until;
    if (!untilRaw) {
      add(C.ACTION_FIELD_MISSING, "until", "snooze 需要 until（ISO 时间）");
      return { ok: false, errors, brief: null };
    }
    const untilIso = toIsoOrNull(untilRaw);
    if (!untilIso) {
      add(C.ACTION_FIELD_MISSING, "until", "until 不是合法时间");
      return { ok: false, errors, brief: null };
    }
    if (Date.parse(untilIso) <= Number(now)) {
      add(C.ACTION_FIELD_MISSING, "until", "until 必须晚于当前时间");
      return { ok: false, errors, brief: null };
    }
    next.state = "snoozed";
    next.snoozedUntil = untilIso;
    next.resolution = { action, until: untilIso, at, by: actor };
  } else if (action === "dismiss") {
    const reason = typeof input.reason === "string" ? input.reason.trim() : "";
    if (!HUMAN_BRIEF_DISMISS_REASONS.includes(reason)) {
      add(C.ACTION_FIELD_MISSING, "reason", `dismiss 需要 reason（${HUMAN_BRIEF_DISMISS_REASONS.join("|")}）`);
      return { ok: false, errors, brief: null };
    }
    next.state = "dismissed";
    next.resolution = { action, reason, ...(input.note ? { note: String(input.note) } : {}), at, by: actor };
  } else if (action === "delegate") {
    const to = typeof input.to === "string" ? input.to.trim() : "";
    if (!to) {
      add(C.ACTION_FIELD_MISSING, "to", "delegate 需要 to（转给谁）");
      return { ok: false, errors, brief: null };
    }
    next.recipient = { ...next.recipient, owner: to };
    next.delegations = [...(Array.isArray(brief.delegations) ? brief.delegations : []), { to, at, by: actor }];
  } else if (action === "ask_back") {
    const text = typeof input.text === "string" ? input.text.trim() : "";
    if (!text) {
      add(C.ACTION_FIELD_MISSING, "text", "ask_back 需要 text");
      return { ok: false, errors, brief: null };
    }
    next.askBacks = [...(Array.isArray(brief.askBacks) ? brief.askBacks : []), { text, at, by: actor }];
    if (brief.state === "delivered" || brief.state === "seen") next.state = "read";
  }

  return { ok: true, errors: [], brief: next };
}

/** 把一条记录标为 superseded/expired 等系统状态（系统动作，不校验 open 状态）。 */
export function markHumanBriefState(brief, state, { now = Date.now(), by = "system", note = "" } = {}) {
  if (!HUMAN_BRIEF_STATES.includes(state)) {
    throw Object.assign(new Error(`未知状态：${state}`), { code: HUMAN_BRIEF_ERROR_CODES.BAD_STATE_TRANSITION });
  }
  const at = new Date(Number(now)).toISOString();
  const next = structuredClone(brief);
  next.state = state;
  next.updatedAt = at;
  const entry = { at, by, action: `state:${state}`, ...(note ? { note } : {}) };
  next.history = Array.isArray(brief.history) ? [...brief.history, entry] : [entry];
  return next;
}

/** 过滤 + 检索。records/briefs 均可（自动取 .brief）。 */
export function filterHumanBriefs(items, { state = null, kind = null, owner = null, needsHuman = null, q = null, includeClosed = true } = {}) {
  const list = (Array.isArray(items) ? items : []).map((x) => (x && x.brief ? x.brief : x)).filter(Boolean);
  const needle = isNonEmptyString(q) ? q.trim().toLowerCase() : null;
  return list.filter((b) => {
    if (state && b.state !== state) return false;
    if (!state && !includeClosed && !isBriefOpenState(b.state)) return false;
    if (kind && b.kind !== kind) return false;
    if (owner && b.recipient?.owner !== owner) return false;
    if (typeof needsHuman === "boolean" && Boolean(b.needsHuman) !== needsHuman) return false;
    if (needle) {
      const hay = [
        b.briefId,
        b.title,
        b.whyMe,
        b.kind,
        b.source?.type,
        b.source?.id,
        ...(Array.isArray(b.summary) ? b.summary : []),
        ...(Array.isArray(b.evidence) ? b.evidence.map((e) => `${e?.label ?? ""} ${e?.text ?? ""} ${e?.ref ?? ""}`) : []),
        b.recipient?.owner ?? "",
      ]
        .join("\n")
        .toLowerCase();
      if (!hay.includes(needle)) return false;
    }
    return true;
  });
}

/** 计数（状态分布 / 待办 / 需人处理 / 已过期）。 */
export function humanBriefCounts(items, { now = Date.now() } = {}) {
  const list = (Array.isArray(items) ? items : []).map((x) => (x && x.brief ? x.brief : x)).filter(Boolean);
  const byState = {};
  for (const s of HUMAN_BRIEF_STATES) byState[s] = 0;
  let open = 0;
  let needsHuman = 0;
  let expired = 0;
  for (const b of list) {
    byState[b.state] = (byState[b.state] ?? 0) + 1;
    if (isBriefOpenState(b.state)) {
      open += 1;
      const isExp = b.expiresAt ? Date.parse(b.expiresAt) <= Number(now) : false;
      if (isExp) expired += 1;
      if (b.needsHuman && !isExp) needsHuman += 1;
    }
  }
  return { total: list.length, open, needsHuman, expired, byState };
}

/** 每日注意力预算读数（打开中的条目估算总时长）。 */
export function humanBriefLoad(items, { dailyBudgetMinutes = DEFAULT_DAILY_BUDGET_MINUTES, now = Date.now() } = {}) {
  const list = (Array.isArray(items) ? items : []).map((x) => (x && x.brief ? x.brief : x)).filter(Boolean);
  let openSeconds = 0;
  let openCount = 0;
  for (const b of list) {
    if (!isBriefOpenState(b.state)) continue;
    if (b.expiresAt && Date.parse(b.expiresAt) <= Number(now)) continue;
    openSeconds += Number.isFinite(b.estSeconds) ? Number(b.estSeconds) : 0;
    openCount += 1;
  }
  return {
    openCount,
    openSeconds,
    openMinutes: Math.round((openSeconds / 60) * 10) / 10,
    budgetMinutes: dailyBudgetMinutes,
    overBudget: openSeconds > dailyBudgetMinutes * 60,
  };
}

export default {
  HUMAN_BRIEF_SCHEMA,
  HUMAN_BRIEF_RECORD_SCHEMA,
  HUMAN_BRIEF_API_SCHEMA,
  HUMAN_BRIEF_KINDS,
  HUMAN_BRIEF_ASKS,
  HUMAN_BRIEF_PRIORITIES,
  HUMAN_BRIEF_STATES,
  HUMAN_BRIEF_OPEN_STATES,
  HUMAN_BRIEF_TERMINAL_STATES,
  HUMAN_BRIEF_ACTIONS,
  HUMAN_BRIEF_DISMISS_REASONS,
  HUMAN_BRIEF_ERROR_CODES,
  DEFAULT_MAX_ITEM_SECONDS,
  DEFAULT_DAILY_BUDGET_MINUTES,
  isBriefId,
  isValidBriefId,
  deriveNeedsHuman,
  isBriefOpenState,
  isBriefTerminalState,
  normalizeHumanBrief,
  validateHumanBrief,
  summarizeHumanBrief,
  applyHumanBriefAction,
  markHumanBriefState,
  filterHumanBriefs,
  humanBriefCounts,
  humanBriefLoad,
};