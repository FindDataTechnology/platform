// packGuides.ts — client-side guide content keyed by pack id (R2
// add-onboarding-tutorial, design D1). Guide bodies and per-pack prompt
// suggestions are CONTENT — the same class as pack personas and skills, which
// ship zh-authoritative single-language — so they live here in zh rather than
// in the five-locale UI bundles. Everything the user SEES as chrome (card
// titles, step labels, tab names) still resolves through i18n.
//
// Sources for every guide: the pack's own marketplace description and its
// skill workflow — no invented steps. Packs without an entry here render no
// guide card and keep the default/focused prompt sets.

export interface PackGuideStep {
  title: string;
  body: string;
}

export interface PackPromptCard {
  title: string;
  text: string;
}

export interface PackGuide {
  /** Pack display name as shown in the market — kept in sync with the market listing. */
  name: string;
  /** The three-step usage guide: prepare → ask → get. */
  steps: [PackGuideStep, PackGuideStep, PackGuideStep];
  /** Four suggested prompt cards shown on the welcome state when this expert is selected. */
  prompts?: PackPromptCard[];
}

export const PACK_GUIDES: Record<string, PackGuide> = {
  // move-pack-guides-to-manifest 3.3 终态（2026-11-01）：按 pack id 的引导文案
  // 已全部离开客户端——第一批 5 支 starter 迁入 manifest v6，第二批 7 支经登录态
  // 核实全部退役（含最后一条 法律-合同，/api/packs 登录读 404）。记录保留为空
  // 壳：HelpDialog 的空态兜底与 promptsFor 通道（仅存 prompts）仍是一等设计。
};

/** The guide for a pack id, or null when the module has no content for it. */
export function guideFor(packId: string | null | undefined): PackGuide | null {
  if (!packId) return null;
  return PACK_GUIDES[packId] ?? null;
}

/** Prompt cards for a pack id — undefined when the pack has no prompt set. */
export function promptsFor(packId: string | null | undefined): PackPromptCard[] | undefined {
  return guideFor(packId)?.prompts;
}


// ── Official starter teams (add-official-starter-teams) ──────────────────────
//
// The first-run sequence: which official team a NEW user should install
// first, and what to look at once it is provisioned. The sequence is a
// product-narrative constant (D1), NOT user data. Each entry's guide card is
// the same PackGuide channel the market detail consumes; the unit test pins
// the card's post list to the seed manifest (docs/fleet-templates/*.seed.json)
// so the card can never drift from the thing it describes.
//
// 首选 = 客服班组：恰 3 岗、4h 节奏直观、种子自带「凭据缺位如实降级」的示范——
// 新用户第一课正好是平台最核心的诚实纪律。

export interface StarterTeam {
  /** Market pack id (stable across versions — same-id republish). */
  packId: string;
  /** Display name — byte-identical to the market listing. */
  name: string;
  /**
   * Sequence role. `builder` is the fourth slot (add-team-building-first-run):
   * the Builder crew is not a domain team — it is the "make something" path —
   * so the sequence labels it separately rather than ranking it among products.
   * `steward` is the new first slot (add-facet-steward-team): the user's
   * built-in first team — labelled "自带" (self-carried) rather than ranked
   * among products.
   */
  role: "steward" | "preferred" | "secondary" | "advanced" | "builder";
  /** One-line positioning shown in the sequence. */
  oneLine: string;
  /** The seed manifest this team is cast from (test alignment source). */
  seedFile: string;
}

export const STARTER_TEAMS: StarterTeam[] = [
  // add-facet-steward-team 1.1: 用户自带的第一个团队「主理人团队」——标记「自带」类目，
  // 排在最前（用户自带 → 首选 → 造队 → …）。五岗自携 pack-preset 1:1，全被动岗无 cadence，
  // 编排 dispatch×4 + report×4，实化后全队暂停。
  // packId 是种子 slug：市场 id 在铸造上架时才分配（同一 seedFile 是铸造真源），
  // 别把它当已上架包的 id 去 fetch。
  {
    packId: "facet-steward-team",
    name: "主理人团队",
    role: "steward",
    oneLine: "用户自带的第一个团队：主理人统一入口 + 寻队官发现团队 + 计划官拆计划 + 军师给建议 + 书记做分身大脑",
    seedFile: "facet-steward-team.seed.json",
  },
  {
    packId: "EMGW14N8voa1b36LSuTxxw",
    name: "客服班组",
    role: "preferred",
    oneLine: "三岗客服班组：组长巡检、一线处理、质检抽检——最小满编，节奏最直观",
    seedFile: "service-desk-fleet.seed.json",
  },
  // add-team-building-first-run: the "make something" path, labelled 造队
  // rather than ranked among products. Sits after the 首选 so a newcomer sees
  // "a minimal ready team" and "build your own" side by side.
  {
    packId: "kuWH4NFfPZxswNkKcBlvMA",
    name: "Builder 建队队",
    role: "builder",
    oneLine: "分诊台 + 四岗：造常驻团队 / 可上架模板 / 会话专家 / 对外分身——只产草稿，批准才生效",
    seedFile: "team-builder-fleet.seed.json",
  },
  {
    packId: "aofNf6o2LR61lPK8IVVkJw",
    name: "AI 公司",
    role: "secondary",
    oneLine: "全景示范：CEO 巡视 + 多部门 + 引用岗 + 降级岗，看一支「公司」怎么编",
    seedFile: "company-fleet.seed.json",
  },
  {
    packId: "tkHe8IHE0BuDYYIg5LglUw",
    name: "内容流水线",
    role: "secondary",
    oneLine: "主编→策划→撰稿→审校的周流水线，看接棒与协作怎么编",
    seedFile: "content-factory-fleet.seed.json",
  },
  {
    packId: "YMSt-hRNiNWXrlLYC8PSiA",
    name: "投研晨会",
    role: "advanced",
    oneLine: "三层级联晨会：研究员→首席→拍板上行，风控被动岗按需唤醒",
    seedFile: "invest-morning-fleet.seed.json",
  },
  {
    packId: "56opYgliV9FYAmhmsDIJOw",
    name: "晨报情报站",
    role: "advanced",
    oneLine: "每日晨报：双情报员分头巡检，主编 8 点合成，外加团队引用岗",
    seedFile: "intel-brief-fleet.seed.json",
  },
  // add-trading-starter-and-entry-paths: the execution-advanced slot — the only
  // starter that places paper orders. Positioned last because it has the highest
  // prerequisite bar (risk thresholds + fresh price watermark) and a newcomer
  // cannot tell "not configured" from "broken" on it.
  {
    packId: "D4ZCg7DsZTMpzIsfuU9wJA",
    name: "投研交易舱",
    role: "advanced",
    oneLine: "五岗投研到纸面执行：研究→组合→执行→复盘，模拟盘，风控被动复核——缺前置项不下单",
    seedFile: "invest-trading-fleet.seed.json",
  },
];

// The guide cards ride the SAME channel as every other pack guide — keyed by
// the market pack id. Card copy is zh-authoritative content (same class as
// personas/skills); the posts named here must match the seed manifest (test).
