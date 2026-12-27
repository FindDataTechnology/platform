// lib/recruiter-path-guide.js —— career us-h-recruiter-choose-path：招聘方按资源选择招聘方式
//
// 故事：招聘方按自己手上的资源选择招聘方式
//   - acc-h-rpath-1：招聘方只是想把岗位发出去收简历 → 给传统路径（发 JD/筛人/约面），
//     说明本产品不做 ATS；顺带给出「若想按判据裁决录用，可立承诺」的升级选项。
//   - acc-h-rpath-2：招聘方要求可核的录用依据 → 走承诺路径，明示代价：要写判据与
//     counterCase、要给期限与在险额、录用结论可被第三方复跑。
//
// 纪律（对齐 career 蓝图 out_of_scope 与 commitment-market 边界）：
//   - 不逼招聘方换玩法：传统路径仍是完整可用的主路径，升级选项明确标 optional；
//   - 不做 ATS 一体机：不承诺岗位列表轰炸、简历自动筛人、面试流程管理；
//   - 承诺路径的代价逐条必填、不淡化：判据 + counterCase、期限 + 在险额、第三方可复跑；
//   - 只回显招聘方说过的「招什么 / 习惯什么」，没说的留空，不替招聘方编造。
//
// 本模块纯函数、零 IO。

export const SCHEMA = "recruiter-path-guide/v1";

export const PATH_IDS = Object.freeze({
  traditional: "traditional",
  commitment: "commitment",
});

/** 本产品边界：不做 ATS 一体机（不是「能力还没做」，是范围外）。 */
export const NOT_AN_ATS = Object.freeze({
  isAts: false,
  statement: "本产品不做 ATS：不提供岗位列表轰炸、简历自动筛人、面试流程管理。",
  excluded: Object.freeze(["岗位列表轰炸", "简历自动筛人", "面试流程管理"]),
});

export const TRADITIONAL_PATH = Object.freeze({
  id: PATH_IDS.traditional,
  label: "传统平台路径",
  summary: "继续用你习惯的平台：发 JD → 筛人 → 约面",
  steps: Object.freeze([
    Object.freeze({
      key: "post-jd",
      label: "发 JD",
      detail: "在现有平台发布岗位（写清职责、要求与薪资）",
    }),
    Object.freeze({
      key: "screen",
      label: "筛人",
      detail: "按你的标准看简历挑候选人——筛选由你来做，本产品不自动筛人",
    }),
    Object.freeze({
      key: "interview",
      label: "约面",
      detail: "约候选人面试并自行推进后续流程——本产品不代管面试流程",
    }),
  ]),
  boundary: NOT_AN_ATS,
  keepsCurrentHabit: true,
});

/** 承诺路径的代价：逐条必填，不省略、不淡化。 */
export const COMMITMENT_COSTS = Object.freeze([
  Object.freeze({
    key: "criteria-with-countercase",
    label: "要写判据与 counterCase",
    detail: "每条录用判据都要带 counterCase；写不出 counterCase 的判据会被拒",
    required: true,
  }),
  Object.freeze({
    key: "deadline-and-at-risk",
    label: "要给期限与在险额",
    detail: "承诺必须写明期限与在险额，两项必填",
    required: true,
  }),
  Object.freeze({
    key: "third-party-rerun",
    label: "录用结论可被第三方复跑",
    detail: "录用结论由非执行者按冻结判据与证据给出，第三方可按证据独立复跑核验",
    required: true,
  }),
]);

export const COMMITMENT_PATH = Object.freeze({
  id: PATH_IDS.commitment,
  label: "可裁承诺路径",
  summary: "把岗位立成可裁承诺，按判据裁决录用",
  steps: Object.freeze([
    Object.freeze({
      key: "draft-commitment",
      label: "立可裁承诺",
      detail: "写清 deliver/refuse 正反两面、判据及 counterCase、期限与在险额",
    }),
    Object.freeze({
      key: "bids-and-trials",
      label: "收竞价与试作",
      detail: "候选方带证据竞承诺；试作须先确认范围 / 付费与否 / 知情同意三件套",
    }),
    Object.freeze({
      key: "verdict",
      label: "按判据裁决",
      detail: "由非执行者按冻结判据给出 pass/fail/undecidable，录用结论可由第三方复跑",
    }),
  ]),
  costs: COMMITMENT_COSTS,
  guarantees: Object.freeze({
    verifiableHiringBasis: true,
    thirdPartyRerun: true,
    criteriaFrozen: true,
  }),
  canStillUsePlatform: true,
  coexistNote: "不必放弃传统平台：可继续发 JD 收简历，两条路可并用。",
});

/** 传统路径上的升级选项：顺带给出，不强迫。 */
export const UPGRADE_OPTION = Object.freeze({
  pathId: PATH_IDS.commitment,
  title: "若想按判据裁决录用，可立承诺",
  benefit: "把岗位立成可裁承诺：判据与 counterCase 冻结、期限与在险额写明，录用结论可由第三方复跑核验",
  optional: true,
  costPreview: Object.freeze(COMMITMENT_COSTS.map((c) => c.label)),
});

export const INTENTS = Object.freeze({
  "collect-resumes": Object.freeze({
    id: "collect-resumes",
    label: "只是想把岗位发出去收简历",
    recommended: PATH_IDS.traditional,
    aliases: Object.freeze(["post-jd", "collect", "traditional", "收简历", "发jd", "发-jd"]),
  }),
  "verifiable-hiring": Object.freeze({
    id: "verifiable-hiring",
    label: "要求可核的录用依据",
    recommended: PATH_IDS.commitment,
    aliases: Object.freeze(["verifiable-basis", "verifiable", "commitment", "evidence", "可核", "可核依据"]),
  }),
});

export class RecruiterPathError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "RecruiterPathError";
    this.code = code;
    Object.assign(this, details);
  }
}

function fail(code, message, details = {}) {
  throw new RecruiterPathError(code, message, details);
}

const ALLOWED_INTENTS = Object.freeze(Object.keys(INTENTS));

function normalizeToken(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/_/g, "-")
    .replace(/\s+/g, "-");
}

/** 把招聘方说的意图归一为闭集里的两项之一；未知/缺失 fail-closed，不猜。 */
export function resolveIntent(raw) {
  const token = normalizeToken(raw);
  if (!token) {
    fail("RECRUITER_PATH_INTENT_REQUIRED", `缺少招聘意图：请用 --intent 指明 ${ALLOWED_INTENTS.join(" | ")}`, {
      allowed: [...ALLOWED_INTENTS],
    });
  }
  for (const intent of Object.values(INTENTS)) {
    if (token === intent.id || intent.aliases.includes(token)) return intent;
  }
  fail("RECRUITER_PATH_UNKNOWN_INTENT", `未识别的招聘意图「${String(raw)}」：可选 ${ALLOWED_INTENTS.join(" | ")}`, {
    allowed: [...ALLOWED_INTENTS],
  });
}

function cleanText(value) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function buildOpening(context) {
  const parts = [];
  if (context.whatToHire) parts.push(`你要招的是「${context.whatToHire}」`);
  if (context.habit) parts.push(`你习惯用「${context.habit}」`);
  const said = parts.length ? `${parts.join("，")}。` : "你还没说清要招什么与习惯方式。";
  if (context.intent === "collect-resumes") {
    return `${said}那就继续走传统路径：发 JD → 筛人 → 约面。`;
  }
  return `${said}要求可核的录用依据，就走可裁承诺路径。`;
}

/**
 * 主入口：按招聘方说清的意图（+ 可选的招什么/习惯方式）给出路径建议。
 * @param {{intent?: string, whatToHire?: string, habit?: string, ask?: string}} input
 */
export function guideRecruiter({ intent, whatToHire, habit, ask } = {}) {
  const resolved = resolveIntent(intent);
  const context = {
    whatToHire: cleanText(whatToHire),
    habit: cleanText(habit),
    intent: resolved.id,
    intentLabel: resolved.label,
  };
  const base = {
    schema: SCHEMA,
    asking: cleanText(ask) ?? "怎么开始",
    context,
    opening: buildOpening(context),
    coexist: {
      canUseBoth: true,
      note: COMMITMENT_PATH.coexistNote,
    },
  };
  if (resolved.recommended === PATH_IDS.traditional) {
    return {
      ...base,
      recommended: PATH_IDS.traditional,
      recommendedLabel: TRADITIONAL_PATH.label,
      primaryPath: TRADITIONAL_PATH,
      upgradeOption: UPGRADE_OPTION,
      costs: [],
      guarantees: {
        verifiableHiringBasis: false,
        thirdPartyRerun: false,
        criteriaFrozen: false,
      },
    };
  }
  return {
    ...base,
    recommended: PATH_IDS.commitment,
    recommendedLabel: COMMITMENT_PATH.label,
    primaryPath: COMMITMENT_PATH,
    upgradeOption: null,
    costs: COMMITMENT_COSTS,
    guarantees: { ...COMMITMENT_PATH.guarantees },
  };
}

/** 人读文本（与 --json 同源）。 */
export function formatRecruiterGuideText(report) {
  const lines = [`recruiter-path: ${report.recommendedLabel}（推荐）`, report.opening];
  lines.push(`路径：${report.primaryPath.summary}`);
  for (const step of report.primaryPath.steps) {
    lines.push(`  - ${step.label}：${step.detail}`);
  }
  if (report.primaryPath.boundary) {
    lines.push(`边界：${report.primaryPath.boundary.statement}`);
  }
  if (report.costs.length) {
    lines.push("明示代价：");
    for (const cost of report.costs) {
      lines.push(`  - ${cost.label}：${cost.detail}`);
    }
  }
  if (report.upgradeOption) {
    lines.push(`升级选项（可选）：${report.upgradeOption.title} —— ${report.upgradeOption.benefit}`);
    lines.push(`  升级要付的代价：${report.upgradeOption.costPreview.join("；")}`);
  }
  if (report.coexist?.note) lines.push(report.coexist.note);
  return `${lines.join("\n")}\n`;
}

export const __test = Object.freeze({
  normalizeToken,
  cleanText,
});