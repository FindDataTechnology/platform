// packs-api.ts — typed client for the pack marketplace's two API planes
// (add-pack-marketplace):
//   - the GATEWAY's marketplace (/api/packs...): browse, detail, publish,
//     subscribe records — same-origin through the deployment's ingress;
//   - the CELL's local state (/api/mypacks..., /api/pack-drafts...): installed
//     packs, materialization, and creator drafts.
// The subscribe flow records on the market, then hands {packId, version} to
// the cell; the cell fetches the manifest server-side
// (pack-install-server-side-manifest — the browser never carries manifest
// bodies, which the edge WAF rejects).

import i18n from "../i18n/index";

// Display locale for market/installed reads (add-pack-locale-tracks B): the
// server owns resolution and the zh fallback; the client only states its UI
// locale — no component ever picks fields or falls back on its own.
function localeQuery(): string {
  const lang = i18n?.language;
  return lang ? `?locale=${encodeURIComponent(lang)}` : "";
}

function withLocale(q: URLSearchParams): URLSearchParams {
  const lang = i18n?.language;
  if (lang) q.set("locale", lang);
  return q;
}

/** The optional structured display surface (specs/pack-display-format):
 *  identity seal override, one-line promise, audience/domain slugs, outcomes
 *  and actionable examples — all independently optional. */
export interface PackDisplayV2 {
  promise?: string;
  identity?: { mark?: { kind: string; value: string }; accent?: string };
  audience?: string[];
  outcomes?: { title: string; detail?: string }[];
  examples?: { title: string; prompt: string }[];
}

export interface PackSummary {
  id: string;
  authorEmail: string;
  createdAt: number;
  version: number;
  name: string;
  description: string;
  tags: string[];
  publishedAt: number;
  subscriberCount?: number;
  /** Adopted-as-service count (surface-abilities-and-deeds): how many roles of
   *  this pack are deployed as services. Present only when > 0. */
  deploymentCount?: number;
  visibility?: "public" | "private";
  unlisted?: boolean;
  category?: string;
  /** 归位展示线词 (add-legacy-pack-rebrand 2.x): the browse facet groups by this,
   *  NOT by `category` (the stored slug stays the write/install identity, zero-migrated).
   *  Absent on pre-upgrade servers → the view falls back to category (pass-through). */
  line?: string;
  /** Locale-projected chip label for `line` (overhaul-market-catalog-presentation
   *  P0): zh requests project it identical to `line`; the canonical word above
   *  stays the filter identity the server expands back to slugs. Absent on
   *  pre-upgrade servers → the view falls back to `line` verbatim. */
  lineLabel?: string;
  /** Declared domain-axis slugs (overhaul-market-catalog-presentation P1). Present
   *  only when the pack declares a set; an undeclared pack omits the key. */
  domains?: string[];
  /** Structured display fields v2 (overhaul-market-catalog-presentation P3):
   *  the market projection carries them VERBATIM (locale-projected on the
   *  secondary track, 4.3) and only when the manifest declares them — a
   *  legacy pack omits the key entirely and the card's degradation chain
   *  behaves exactly as pre-P3. */
  display?: PackDisplayV2;
  featured?: boolean;
  /** Whether the pack declares all five display tracks. The featured RAIL
   *  filters on this; `featured` itself stays the admin curation flag
   *  (2026-12-02: gating the flag on translations broke marketplace.json). */
  translated?: boolean;
  /** Agents in the latest version's manifest (marketplace agent-size filter). */
  agentCount?: number;
  /** Team posts (fleet.members) in the latest version's manifest — how many
   *  posts this pack STAFFS, as opposed to agentCount which counts the role
   *  preset library it carries. Absent for a pack with no fleet block (not a
   *  team), which is why the card omits the chip instead of showing 0. */
  memberCount?: number;
  /** Skills / MCP references in the latest version's manifest — the card's
   *  obtainable-signals slot (overhaul-market-catalog-presentation P2). Same
   *  absent-means-unknown discipline as agentCount: a row whose SQL didn't
   *  project it keeps its pre-change shape, and the renderer omits the
   *  segment rather than showing zero. */
  skillCount?: number;
  mcpCount?: number;
  /** Connector bindings declared by the latest version, and how many of them are
   *  NOT `optional` (add-market-card-connector-signal). Only the required count
   *  is rendered: an optional binding is never minted at deploy time and a
   *  served agent can never use it, so counting it as "needs connecting" would
   *  promise something that will not happen. Same absent-means-unknown
   *  discipline as skillCount — a row whose SQL didn't project the columns keeps
   *  its pre-change shape, and absent is never read as zero. */
  connectorBindingCount?: number;
  connectorRequiredCount?: number;
  /** Atlas-only read projection from gateway/packs.js. Absent means the server
   *  did not project it — the UI says 未标注 instead of inventing names. */
  agentNames?: string[];
  agentResources?: {
    id: string;
    name: string;
    declaredServing?: boolean;
    skills?: string[];
    mcpServers?: string[];
  }[];
  manifestSkills?: string[];
  manifestMcp?: string[];
  /** Facade flag (add-principal-facade): the latest version carries a facade
   *  block — the pack is a principal's conversational front door. */
  facade?: boolean;
  /** Official badge (add-official-pack-showcase): derived server-side from
   *  the deployment's author roster — never author-declared. Absent on
   *  pre-upgrade servers (pass-through, unfiltered). */
  official?: boolean;
  /** Publisher tier (surface-publisher-type-and-vendor-tier): the outward
   *  官方/认证供应商/社区 signal the card renders. official-vendor precedence
   *  is server-derived; community is the default. */
  publisherType?: "official" | "vendor" | "community";
  /** Adopted flag (add-official-adopted-agents): the latest version's manifest
   *  carries an adopted-provenance record. List rows project this in SQL the
   *  same way `facade` is projected; detail rows carry the full `provenance`
   *  object below. Combine with `official` to render 官方精选·已审校 — an
   *  adopted record alone never grants official status. */
  adopted?: boolean;
  /** Adopted provenance (add-official-adopted-agents): the SOURCE axis, kept
   *  orthogonal to `official` (roster) and `badge` (structure). Present only
   *  when the server's one projection says the pack reads as an adopted
   *  official asset or carries an adopted record; `source` names which kind.
   *  `community` never ships a key, so legacy payloads stay byte-identical. */
  provenance?: {
    source: "official-original" | "official-adopted" | "community";
    adopted?: {
      kind: "official-adopted";
      upstreamUrl: string;
      upstreamName: string;
      license: string;
      revision: string;
      adoptedBy: string;
      reviewedBy: string;
      reviewedAt: string;
    };
  };
  /** Structure-derived type badge (add-ai-native-lexicon): blueprint =
   *  fleet/cluster organization block; facade = facade block or a serving
   *  agent; assistant = agents only; toolkit = no agents. Computed by the
   *  registry at read time — authors cannot set or override it. */
  badge?: "blueprint" | "facade" | "assistant" | "toolkit";
  /** Vendor supply-open: server-projected attribution (present ONLY when the
   *  publisher declared a verified vendor binding; value comes from the live
   *  profile, never pack content). */
  vendor?: { slug: string; name: string };
  /** Market revenue share: 版本级价格声明(免费=无键, 与落地前逐字节). */
  pricing?: { priceUsd: number; kind: "once" | "period"; periodDays?: number };
}

// Declarative harness modules (harness-library-modules D5). Shapes mirror the
// server validator in lib/pack-manifest.js — keep the two in step.
export interface PackManifestInstruction {
  title: string;
  content: string;
}

export interface PackManifestCommand {
  name: string;
  description: string;
  prompt: string;
}

export interface PackManifestRule {
  name: string;
  content: string;
  paths?: string[];
}

export interface PackManifestSubagent {
  name: string;
  description: string;
  prompt: string;
  skills?: string[];
  mcpServers?: string[];
}

export interface PackManifestSkill {
  name: string;
  description: string;
  content: string;
  // Skill package shape (add-packaged-skills): authoring surfaces carry the
  // inline map (relative path → text); the market DETAIL projection carries
  // the path inventory (string[]) — contents fetch per-file on demand.
  files?: Record<string, string> | string[];
  frontmatter?: Record<string, unknown>;
}

export interface PackManifestMcp {
  registryName: string;
  requiredGroup?: string;
  // Display description (add-mcp-annotation-overlay): the zh MAIN track text
  // for what this referenced server is for; the manifest i18n overlay covers
  // it per registryName, so what arrives here is already locale-projected
  // when the read face projected. Display only — never runtime config.
  description?: string;
  // Tool allowlist (add-mcp-tool-scoping): leaf names narrowing this
  // reference; absent = the server's full tool surface.
  allowTools?: string[];
  // Explicit full-surface marker (pack-tool-declaration-gate): mutually
  // exclusive with allowTools; the detail view discloses the reason.
  fullSurface?: boolean;
  fullSurfaceReason?: string;
}

/** One declared connector binding (manifest `connector_bindings[]`), as
 *  published: `key`/`provider`/`allowOperations`/`allowActions`/`optional` are
 *  the machine contract the publish gate validates, and the rest is the prose
 *  the pack wrote for the customer. Nothing here is ever parsed for a decision
 *  beyond the two allowlists — status is the binding ledger's answer, never a
 *  manifest claim. */
export interface PackManifestConnectorBinding {
  key: string;
  provider: string;
  providerRole?: boolean;
  allowOperations?: Array<string | { provider?: string; operationType: string }>;
  allowActions?: string[];
  connectionHint?: string;
  optional?: boolean;
  alternativeProviders?: string[];
  external_system?: string;
  surface?: string;
  direction?: string;
  credential?: string;
  note?: string;
}

export interface PackManifestAgent {
  id: string;
  name: string;
  persona: string;
  /** Short role blurb (catalog rows and cluster composer show it). */
  description?: string;
  // Optional serving contract (add-a2a-agent-serving): present ⇒ the role is
  // deployable as an Agent Service over A2A. model/modelWhitelist/budget are
  // the contract's declarations (ADR-0019 / add-serving-budgets) — the deploy
  // form surfaces them as the empty-input placeholder and the model picker's
  // narrowing domain.
  serving?: {
    protocol: string;
    card?: Record<string, unknown>;
    rhythm?: { every?: string; daily?: string; do?: string }[];
    model?: string;
    modelWhitelist?: string[];
    budget?: { turnMinutes: number };
    // Execution harness declaration (unify-harness-capability-domain): the
    // role runs on this harness (default) and may be deployed onto any of
    // `harnesses` — both bounded to catalog execute ids by the publisher.
    harness?: string;
    harnesses?: string[];
    // Runtime tier declaration (runtime-profile-tiers-and-subagents): a
    // registered tier id; resolved deploy → agent → pack → standard.
    runtimeProfile?: string;
  };
  tags?: string[];
  icon?: string;
  // Optional per-role resource declaration (add-persona-resource-sets): a
  // subset of the draft's OWN skills / MCP references. Absent dimension =
  // whole-pack set for it; present-but-empty = none.
  resources?: {
    skills?: string[];
    mcpServers?: string[];
    /** Per-role tool leaves: server → allowed tool names. Absent = inherit the
     *  pack-level allowlist; present-but-empty for a server = no tools there. */
    mcpTools?: Record<string, string[]>;
  };
  /** Per-role memory charter (openspec: pack-memory-declaration). */
  memory?: { guidance?: string; [axis: string]: unknown };
}

// Usage guide (add-pack-tutorials-and-wizard): exactly three authored steps
// in the creator's own language; publish validates the shape server-side.
export interface PackGuideStep {
  title: string;
  body: string;
}

export interface PackGuide {
  steps: [PackGuideStep, PackGuideStep, PackGuideStep];
}

// Locale overlay (add-pack-locale-tracks): the base display fields ARE the zh
// main track; this block carries secondary-language overrides. The MARKET
// projects it server-side and answers in the requested locale — clients only
// send their UI locale and never resolve fields themselves.
export interface PackLocaleOverrides {
  name?: string;
  description?: string;
  notes?: string;
  guide?: PackGuide;
  skills?: Record<string, { description?: string }>;
  agents?: Record<
    string,
    {
      name?: string;
      serving?: {
        card?: {
          name?: string;
          description?: string;
          skills?: Record<string, { name?: string; description?: string }>;
        };
      };
    }
  >;
  bots?: Record<string, { name?: string; description?: string }>;
  cluster?: { name?: string; description?: string };
}

// Fleet template display overlay (same change, D5): display fields only —
// structure (members/cadence/kpiSlots keys/edges) is never localized.
export interface FleetLocaleOverrides {
  name?: string;
  members?: Record<string, { title?: string; kpiSlots?: Record<string, { label?: string }> }>;
}

export interface PackManifest {
  name: string;
  visibility?: "public" | "private";
  description?: string;
  // Version note (add-facet-version-history): optional human-readable note,
  // ≤500 chars, immutable with the published version that carries it.
  notes?: string;
  tags?: string[];
  guide?: PackGuide;
  skills?: PackManifestSkill[];
  mcpServers?: PackManifestMcp[];
  agents?: PackManifestAgent[];
  // Install set (unify-harness-capability-domain D4): catalog install ids this
  // pack may be installed into. Absent = every install-capable harness.
  harnesses?: string[];
  // Declarative harness modules (harness-library-modules D5): lesson-style
  // content written into each harness's native landing spot. All optional;
  // absent keeps a manifest byte-identical. hooks/envVars are never valid
  // here — the server rejects them (market trust boundary).
  instructions?: PackManifestInstruction[];
  commands?: PackManifestCommand[];
  rules?: PackManifestRule[];
  subagents?: PackManifestSubagent[];
  // Declared external systems (add-connector-bindings): which of the
  // customer's own systems this pack needs and at what (provider, operation)
  // grain. Machine fields (key/provider/allowOperations/allowActions/
  // optional/connectionHint) are validated at publish; the human fields are
  // prose the pack wrote for the customer and are shown verbatim on the pack
  // detail sheet (before install) and beside live state after install.
  connector_bindings?: PackManifestConnectorBinding[];
  // Bot units (pack-bot-units): generic bot type references with an optional
  // single mounted skill. No credentials, endpoints or platform parameters
  // ever ride the manifest; the cell's operator configures the channel after
  // install.
  bots?: PackManifestBot[];
  // Cluster declaration (agent-cluster-platform): present when the pack
  // composes its agents into a shareable cluster — default vs optional
  // membership and an optional scheduling policy.
  cluster?: {
    name: string;
    description: string;
    defaultAgents: string[];
    optionalAgents?: string[];
    schedulingPolicy?: { maxConcurrentRuns?: number; preferredRunner?: string };
  };
  // Facade profile (add-principal-facade): present when the pack declares
  // itself a principal's conversational front door. The reception role must
  // be one of this pack's serving agents; the corpus names this pack's own
  // skills (versioned with the manifest — the as-of rides the publish time).
  // No identity claims ever ride the manifest: attribution is the platform's
  // author stamp (PackSummary.authorEmail).
  facade?: {
    reception: string;
    corpus: string[];
    delegation?: { kind: "in-pack" | "a2a"; ref: string }[];
    stance?: "hosted";
  };
  // Secondary-language display overrides (add-pack-locale-tracks): absent on
  // every pre-change manifest. Base fields above are the zh main track; the
  // server overlays this block when a locale is requested (the block itself
  // rides along untouched, so author tools can render the multi-locale source).
  i18n?: Record<string, PackLocaleOverrides>;
  // Fleet template section (agent-fleet-templates): display names + the
  // template's own display overlay; structure is validated server-side.
  fleet?: {
    name?: string;
    nameKey?: string;
    // 成员形状与 `lib/team-derivation.js` 的 deriveTeam 一致。此前这里只声明了
    // ref/title，于是编辑器与读面拿到 cadence/kpiSlots/target 时类型上是「不存在」的
    // ——而它们在 manifest 里一直是合法字段。类型窄化也是一种「声明丢失」。
    members?: {
      ref: string;
      title?: string;
      titleKey?: string;
      parentRef?: string | null;
      target?: { kind?: string; presetId?: string; packId?: string; id?: string };
      cadence?: { cron?: string; tz?: string; promptTemplate?: string; turnTimeoutMs?: number };
      kpiSlots?: { key: string; label?: string; unit?: string }[];
    }[];
    orchestration?: { mode?: string; edges?: { kind?: string; from?: string; to?: string }[] };
    i18n?: Record<string, FleetLocaleOverrides>;
  };
  // 记忆四轴（openspec: agent-memory-declaration / pillar-surfaces）。一直是合法
  // manifest 字段，类型里从来没有——所以编辑器往返丢它时，TypeScript 一句话都不说。
  // 记忆四轴的真实形状（实测自 fleet-packs 的 7 份声明）：
  //   {"store":{"home":"member"},"read":{"scope":"own+shared"},
  //    "write":{"authority":"private"},"process":{"distill":"on"}}
  // 是**嵌套对象**，不是点号键。`derivePillars` 输出里把它们摊成 `store.home`
  // 这样的点号键，那是派生结果的形状，不是 manifest 的形状——两者不能混。
  memory?: {
    store?: { home?: string; [k: string]: unknown };
    read?: { scope?: string; budget?: number; [k: string]: unknown };
    write?: { authority?: string; [k: string]: unknown };
    process?: { distill?: string; promote_after?: number; cold_after_days?: number; [k: string]: unknown };
    guidance?: string;
    [axis: string]: unknown;
  };
  // 看板声明（pillar-surfaces）。同上：字段一直合法，类型缺失让丢失无声。
  // 块的形状由 `lib/console-blocks-spec.js` 定义：`{ block, params?, surfaces? }`，
  // `block` 是闭集 id —— 详情页按它取 `console.block.<id>` 的显示名。
  console?: {
    headline?: string;
    blocks?: { block: string; params?: Record<string, unknown>; surfaces?: string[] }[];
    [k: string]: unknown;
  };
  // 产物卡声明（enrich-fleet-template-member-config）。与 `console` 是两件事：
  // board 说「这支队产出什么」，console 说「主人怎么看它」，两者闭集互斥。
  board?: { artifact: "doc" | "dashboard" | "form" | "record-view"; title: string; discipline: string }[];
  // 监控声明（enrich-fleet-template-member-config）：什么算异常、何时升级、通知走哪。
  monitoring?: {
    anomaly_criteria: string[];
    escalate: { threshold: string; severity_default: "low" | "normal" | "high" };
    notify?: string;
  };
  // 验收断言（fleet-team-release）：与 deriveTeam 的 acceptance 投影同源。
  acceptance?: { id?: string; kind?: string; target?: string; expect?: number; rubric?: string }[];
  // Adopted provenance (add-official-adopted-agents D1): present only on a pack
  // whose content was adopted from an upstream third-party skill. A SOURCE
  // annotation, not an authority claim — it never grants official status (the
  // deployment roster does), and the server validator owns the shape.
  provenance?:
    | {
        kind: "official-adopted";
        upstreamUrl: string;
        upstreamName: string;
        license: string;
        revision: string;
        adoptedBy: string;
        reviewedBy: string;
        reviewedAt: string;
        // Fork lineage may ride an adopted record too (optional either way).
        forkOf?: { packId: string; version: number };
      }
    // Lineage-only block (add-agent-fork-lineage D1): a fork stamps WHERE it
    // came from with no kind — never a fabricated adopted record.
    | { forkOf: { packId: string; version: number }; license?: string };
}

// Bot units (pack-bot-units): the pack's third content primitive — a generic
// bot type reference (v1: "channel") with an optional mounted skill from the
// pack's own skills section.
export interface PackManifestBot {
  id: string;
  name: string;
  generic: string;
  description: string;
  skill?: string;
}

/** Server-side honest coverage of the ORG SURFACE for a secondary-track
 *  request (overhaul-market-catalog-presentation 4.11): same denominator as
 *  the publish gate (lib/pack-locale-coverage). Absent on zh requests — the
 *  main track IS the zh text. */
export interface PackLocaleCoverage {
  locale: string;
  total: number;
  covered: number;
  missing: string[];
}

/** 一条能力（capability-layer 的三轴模型）。服务端已把不可见的条目投影成
 *  `opaque: true` 的占位——占位不带 name，所以下面对 name 都是可空处理。 */
export interface PackCapability {
  kind: string;
  /** 值为 null 表示「有这个能力但你看不见」（opaque 占位）。 */
  name: string | null;
  origin?: string | null;
  visibility?: string | null;
  scope?: string | null;
  lineage?: unknown;
  detail?: Record<string, unknown> | null;
  opaque?: boolean;
  note?: string | null;
}

/** One derived deed (surface-abilities-and-deeds). Strictly reading-derived:
 *  an entry exists only because a reading exists, never because a description
 *  said so. `level` sets trust; `kind` sets the phrasing. */
export interface PackDeed {
  kind: "verification" | "report" | "usage" | "adoption";
  level: "verification" | "report" | "usage";
  status?: "passed" | "failed";
  passed?: boolean;
  total?: number;
  at?: number;
  source?: string;
  slotValues?: Record<string, unknown>;
  blockers?: string[];
  postId?: string;
  postTitle?: string;
  turns?: number;
  activeUsers?: number;
  windowDays?: number;
  deployments?: number;
  subscribers?: number;
}

/** The deeds projection for one subject. `mode` separates a template (adoption
 *  / verification only) from a running instance (runtime deeds apply). */
export interface PackDeeds {
  mode: "template" | "instance";
  instanceId: string | null;
  deeds: PackDeed[];
}

/** 一条解析不到的引用。`reason` 是服务端闭集（见 PackDetail.unresolved）。 */
export interface PackUnresolvedRef {
  name: string;
  reason: string;
  memberRef?: string | null;
}

export interface PackDetail extends PackSummary {
  manifest: PackManifest;
  coverage?: PackLocaleCoverage;
  /** Market revenue share: 登录调用者对当前版本的购买权益(付费条目才有键)。 */
  purchased?: boolean;
  /** 三支柱派生（server `derivePillars()` 的唯一派生点）。缺省 = 这次响应没带，
   *  不是「三支柱都未声明」——消费面据此决定渲染与否。 */
  pillars?: SpecPillars | null;
  /** 团队编制派生（server `deriveTeam()`）。同上：缺省 ≠ undeclared。 */
  team?: SpecTeam | null;
  /**
   * 能力条目（server `deriveCapabilities(scope=pack)` 的投影）。缺省 = 这次响应
   * 没带（旧服务端），不是「没有能力」。
   *
   * 与 `pillars` 的关系：pillars 是三个固定面（记忆/工具/看板），capabilities 是
   * 同一份推导拉平后的**条目表**，每条带三轴（origin / visibility / scope）。
   * 两个都在时，能力表用来分组呈现，pillars 用来补细节——不互相推导。
   */
  capabilities?: PackCapability[] | null;
  /**
   * 未解析的引用（server `deriveCapabilities`）。`mcp[].reason` 区分：
   *   · `server-unavailable` = 注册表明确停用（确定缺失）
   *   · `local-unverified`   = 市场读不到用户 cell 的本地 MCP 行，无法确认
   * 缺省 = 这次响应没带，不是「没有未解析项」。
   */
  unresolved?: {
    skills?: PackUnresolvedRef[];
    mcp?: PackUnresolvedRef[];
  } | null;
  /** MCP 解析整体状态；`ok` 表示索引可用，不代表每个引用都存在。 */
  mcpResolution?: "ok" | "unknown" | "unavailable" | null;
  /**
   * 判定段（establish-agent-role-and-fitness-plane 8.3）。
   *
   * **三态，且缺省与 null 不可混同**：
   *   · 缺省（键不存在）  = 这个部署/这份响应不提供判定面 → 界面不渲染这一栏
   *   · null              = 服务端明确说「未判定」 → 渲染「未判定」
   *   · 有值              = 判过，按 verdict 渲染（裁撤/判不出有各自的措辞）
   *
   * 把缺省当成 null 会让一个老服务端看起来像「所有包都未判定」；
   * 把 null 当成缺省会让「确实没判过」这件事从界面上消失。
   */
  fitness?: PackFitness | null;
  /** fix-facet-subscription-ui-honest 2.2: viewer holds an active subscription. */
  subscribed?: boolean;
  subscribedVersion?: number;
}

/** 判定段的呈现形态（裁决闭集与 paas/lib/fitness-verdict.js 同源）。 */
export interface PackFitness {
  ref: string;
  verdict: "retain" | "merge" | "retire" | "redesign" | "inconclusive";
  judgedAt: string;
  installable?: boolean;
  missing?: string[];
  /** 判定方（平台判定 vs 作者自测）——两种结论不得合并成一条。 */
  judgedBy?: "platform" | "author";
}

/**
 * 判定段的三态判词（8.3 的唯一呈现入口）。
 *
 * 返回 `null` = **不渲染这一栏**（响应里根本没有 fitness 键）；
 * 返回对象 = 渲染，`label` 已是用户面终词（不是 retain/retire 这些原语）。
 */
export function fitnessBadge(fitness: PackFitness | null | undefined): { label: string; tone: "muted" | "ok" | "warn" | "danger" } | null {
  if (fitness === undefined) return null; // 服务端不提供 → 这一栏不存在
  if (fitness === null) return { label: "未判定", tone: "muted" };
  switch (fitness.verdict) {
    case "retain":
      return { label: `已判定 · 保留（${fitness.judgedAt}）`, tone: "ok" };
    case "merge":
      return { label: `已判定 · 建议合并岗位（${fitness.judgedAt}）`, tone: "warn" };
    case "redesign":
      return { label: `已判定 · 改设计后重判（${fitness.judgedAt}）`, tone: "warn" };
    case "retire":
      return { label: `已裁撤 · 默认不可新装（${fitness.judgedAt}）`, tone: "danger" };
    case "inconclusive":
      // 判不出 ≠ 已验证更优。措辞必须明确站在这边。
      return { label: `判不出（${fitness.judgedAt}）`, tone: "muted" };
    default:
      return { label: "未判定", tone: "muted" };
  }
}

export type PackPartStatus =
  | "installed"
  | "reused"
  | "replaced"
  | "skipped"
  | "unavailable"
  // Local MCP binding (add-mcp-tool-scoping): the reference resolved to a
  // user-deployed server of the same name, or awaits one — neither is a
  // failure and neither blocks the rest of the pack.
  | "bound"
  | "awaiting-local-binding";

/**
 * One connector binding as the *install gate* reports it (`report.connector`).
 * This is the ledger row's machine contract — `provider`/`operations`/`status`
 * — plus the declaration's `optional` flag; the author-facing prose
 * (`external_system`/`note`/…) is NOT here, it lives on the manifest and is
 * joined by the surfaces that have it (see `PackManifestConnectorBinding`).
 */
export interface PackConnectorBindingReport {
  bindingKey: string;
  provider?: string | null;
  role?: string | null;
  operations?: string[] | null;
  /** `settings.connections.bindings.state.<status>` names this — the same
   *  vocabulary the settings panel uses, so the two surfaces agree. Absent on
   *  `pendingGrant` rows: those are already `satisfied`, they just lack the
   *  one-click grant that makes the token usable. */
  status?: string;
  reason?: string | null;
  optional?: boolean | null;
  connectionId?: string | null;
  connectionName?: string | null;
}

/**
 * Install-time connector gate (add-connector-bindings D7). Present only for a
 * pack whose manifest declares `connector_bindings` — a pack without
 * declarations carries no such key, byte-identical to before.
 *
 * `connected` is false when a non-optional binding is unmet **or** when a
 * satisfied one still has no granted token; the install itself never fails on
 * this (the gate is advisory), so the report is the only place the customer
 * learns the pack is not usable yet.
 */
export interface PackConnectorReport {
  connected: boolean;
  required?: number;
  unresolved?: PackConnectorBindingReport[];
  optionalUnmet?: PackConnectorBindingReport[];
  pendingGrant?: PackConnectorBindingReport[];
  bindings?: PackConnectorBindingReport[];
  /** The gate threw (connector outage, DB error). The install still succeeded;
   *  we do not know the binding states, and must not claim "connected". */
  error?: string;
}

export interface PackReport {
  // add-packaged-skills (task 5.2): tree skills disclose their file count and
  // script file names; legacy single-document rows carry neither.
  skills: { name: string; status: PackPartStatus; reason?: string; fileCount?: number; scriptFiles?: string[] }[];
  mcpServers: { name: string; status: PackPartStatus; reason?: string; code?: string }[];
  agents: { id: string; name: string; status: PackPartStatus; reason?: string }[];
  // Bot units (pack-bot-units): optional because reports persisted before the
  // primitive carry no bots array — render `report.bots ?? []`.
  bots?: { id: string; name: string; status: PackPartStatus; reason?: string; awaitingCredential?: boolean }[];
  /** Upgrade prune (prune-pack-rows-on-upgrade): rows a previous version
   *  owned that the new manifest dropped. Absent on reports written before
   *  the prune existed — render `report.pruned?.skills ?? []`. */
  pruned?: { skills: string[]; bots: string[]; keptModified: string[] };
  /** Declared external systems, resolved per identity at install time. */
  connector?: PackConnectorReport;
}

export interface InstalledPack {
  packId: string;
  name: string;
  version: number;
  manifest: PackManifest;
  report: PackReport;
  installedAt: string;
  updatedAt: string;
  /** Where it came from: market | bundle (offline import / preinstalled
   *  starter). Absent on rows written before the column existed — read it as
   *  "market" and never block on it. */
  source?: string;
}

export interface PackDraft {
  id: string;
  name: string;
  description: string;
  tags: string[];
  entries: {
    skills?: PackManifestSkill[];
    mcpServers?: PackManifestMcp[];
    agents?: PackManifestAgent[];
    // Usage guide draft (add-pack-tutorials-and-wizard): rides the entries
    // JSON. Loose shape pre-validation (steps as authored, partial allowed);
    // the publish path lifts only a COMPLETE guide into the manifest, where
    // the strict three-tuple applies.
    guide?: { steps: { title: string; body: string }[] };
    // Adopted provenance draft (add-official-adopted-agents 1.4): an adoption
    // draft carries its audit trail here so the publish path lifts it into the
    // manifest. Plain authoring drafts never set it → byte-identical manifests.
    provenance?: PackManifest["provenance"];
    // Locale overlay draft (overhaul-market-catalog-presentation 4.7): the
    // workbench saves its en track here; the compiler lifts it verbatim.
    // Absent for plain drafts — byte-identical manifests.
    i18n?: Record<string, Record<string, unknown>>;
    // Domain/audience picks (4.8): vocabulary slugs as authored; out-of-table
    // legacy values ride untouched (保存零静默改写) and are blocked at publish.
    domain?: string[];
    audience?: string[];
    // 三支柱与编制（pillar-surfaces / team-derivation）：这三个一直是合法
    // manifest 字段，compileDraftManifest 也已经搬运它们；类型漏了它们，
    // 于是 typecheck 在搬运处报「Property does not exist」。照 PackManifest
    // 的定义复用，避免两处形状各写一遍。
    memory?: PackManifest["memory"];
    console?: PackManifest["console"];
    fleet?: PackManifest["fleet"];
    // Declarative harness modules (harness-library-modules 3.5): authored in
    // the editor, frozen into the manifest at publish by compileDraftManifest.
    instructions?: PackManifestInstruction[];
    commands?: PackManifestCommand[];
    rules?: PackManifestRule[];
    subagents?: PackManifestSubagent[];
  };
  publishedPackId: string | null;
  createdAt: string;
  updatedAt: string;
}

async function json(res: Response, allow?: { status: number; code: string }) {
  const body = await res.json().catch(() => null);
  if (!res.ok) {
    // A named honest-degrade answer is data, not a failure (fix-facet-
    // subscription-ui-honest 1.1): the caller asked for this exact status+code.
    if (res.status === allow?.status && body?.code === allow?.code) return body;
    const detail = body?.details?.[0]?.error || body?.error || `${res.status}`;
    const err = new Error(detail) as Error & { status?: number; body?: unknown };
    err.status = res.status;
    err.body = body;
    throw err;
  }
  return body;
}

// ── Gateway (marketplace) ────────────────────────────────────────────────────

export function listPacks(
  params: {
    search?: string;
    tag?: string;
    category?: string;
    /** Domain-axis slug (overhaul-market-catalog-presentation P1). */
    domain?: string;
    /** 未归类筛选（polish-facet-read-surfaces D4）：不属于任何已声明线的包。
     *  数量很少但今天没有任何入口能筛到它们。 */
    unlined?: boolean;
    author?: "me";
    page?: number;
    pageSize?: number;
    /** Admin-only widening (overhaul-facet-shell-ia-and-space): the curation
     *  board must reach unlisted packs too — the server ignores the flag for
     *  non-admins, so a caller cannot widen its own visibility. */
    includeUnlisted?: boolean;
  } = {},
) {
  const q = new URLSearchParams();
  if (params.search) q.set("search", params.search);
  if (params.tag) q.set("tag", params.tag);
  if (params.includeUnlisted) q.set("includeUnlisted", "1");
  if (params.category) q.set("category", params.category);
  if (params.domain) q.set("domain", params.domain);
  if (params.unlined) q.set("unlined", "1");
  if (params.author) q.set("author", params.author);
  if (params.page) q.set("page", String(params.page));
  if (params.pageSize) q.set("pageSize", String(params.pageSize));
  return fetch(`/api/packs?${withLocale(q)}`).then(json) as Promise<{
    total: number;
    page: number;
    pageSize: number;
    packs: PackSummary[];
  }>;
}

/** Browse facets (P1 2.4): the DECLARED taxonomy with per-value counts — the
 *  facet chip set is never derived from whatever strings a page of rows carried.
 *  Lines are always the full declared set in declared order (zero-count lines
 *  included); domains list only non-zero values. */
export interface PackFacets {
  /** Optional: a partial facets payload (older server, or a narrowed caller)
   *  may omit it. Every reader uses `?? []` — an absent axis is "no data", not
   *  a crash. */
  lines?: { slug: string; word: string; label: string; count: number }[];
  domains: { slug: string; label: string; count: number }[];
  /** The full selectable vocabulary (including zero-count values) — the
   *  curation surface's picker source. Browse renders `domains` only. */
  vocabulary?: { slug: string; label: string }[];
  /** 领域轴的「未归类」档（pack-domain-taxonomy §3）：保留 slug + 计数。
   *  计数为 0 时服务端返回 null（不呈现空档）。该 slug 不在 `vocabulary` 里
   *  —— 词表是「可声明的领域」，这一档表示「没有声明」。 */
  unclassified?: { slug: string; count: number } | null;
}

// Workbench coverage read (4.7): the SAME server-side denominator as the
// publish gate and the audit — the client never re-derives what "covered"
// means. Pure read; shape-tolerant for half-authored drafts.
export function getPackCoverage(manifest: unknown, locale = "en"): Promise<{ coverage: PackLocaleCoverage }> {
  return fetch(`/api/packs/coverage${localeQuery()}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ manifest, locale }),
  }).then(json) as Promise<{ coverage: PackLocaleCoverage }>;
}

// 5.4 覆盖度看板：运营巡检面（鉴权读——含私有/下架条目的名字，策展板同姿势）。
export interface PackCoverageRow {
  id: string;
  name: string;
  total: number;
  covered: number;
  missing: string[];
}
export function getPackCoverageBoard(locale = "en"): Promise<{ packs: PackCoverageRow[] }> {
  return fetch(`/api/packs/curation/coverage?locale=${encodeURIComponent(locale)}`).then(json) as Promise<{
    packs: PackCoverageRow[];
  }>;
}

/** One pack's display-field reconciliation (surface-display-field-gaps). */
export interface PackDisplayGapRow {
  id: string;
  name: string;
  present: string[];
  missing: string[];
  gapCount: number;
}

/** The optional display fields and each pack's gap against them.
 *
 *  Deliberately a SEPARATE call from `getPackCoverageBoard`: that one's
 *  denominator is the declared org surface (translation coverage), this one's
 *  is the declaration itself. A pack declaring nothing reads 100% covered
 *  there and fully gapped here — merging them would hide one of the two. */
export function getPackDisplayGaps(): Promise<{ fields: string[]; packs: PackDisplayGapRow[] }> {
  return fetch("/api/packs/curation/display-gaps").then(json) as Promise<{
    fields: string[];
    packs: PackDisplayGapRow[];
  }>;
}

export function getPackFacets(locale?: string) {
  // 明确传入 locale 时用它：调用方（详情页）以语言为 effect 触发器，索引依赖必须
  // 真实出现在请求里，否则 lint 会判「多余依赖」，而删掉它又会让切语言不重取。
  const query = locale ? `?locale=${encodeURIComponent(locale)}` : localeQuery();
  return fetch(`/api/packs/facets${query}`).then(json) as Promise<PackFacets>;
}

export function getPack(id: string) {
  return fetch(`/api/packs/${encodeURIComponent(id)}${localeQuery()}`).then(json) as Promise<PackDetail>;
}

// Deeds (surface-abilities-and-deeds). Two hosts answer it differently: the
// 壹座 cell knows the pack's local turns (`/api/mypacks/:id/deeds`), the facet
// market only knows adoption (`/api/packs/:id/deeds`). Any failure resolves to
// an empty projection — a missing reading is "no deed", never an error page.
export function getPackDeeds(id: string, opts: { cell?: boolean } = {}): Promise<PackDeeds> {
  const base = opts.cell
    ? `/api/mypacks/${encodeURIComponent(id)}/deeds`
    : `/api/packs/${encodeURIComponent(id)}/deeds`;
  return fetch(base)
    .then((r) => (r.ok ? (r.json() as Promise<PackDeeds>) : Promise.reject(new Error(String(r.status)))))
    .catch(() => ({ mode: "template" as const, instanceId: null, deeds: [] }));
}

// Deploy the version's serving-contract roles as Agent Services
// (add-a2a-agent-serving 3.2): skills + one a2a agent entry land in the
// registry; the runner picks the bundle up by polling (≤ effectiveWithinSecs).
export interface DeployResult {
  deployed: { agentId: string; agentPath: string; skills: string[] }[];
  effectiveWithinSecs: number;
  // Connector bindings the deploy carried (add-deployment-binding-grant):
  // names and keys only — the token never leaves the platform side. `failed`
  // carries the reason code the deploy surface explains, and `revoked` counts
  // the tokens this deploy retired because the pack stopped declaring them.
  deploymentBindings?: DeployBindingReport;
}

export interface DeployBindingReport {
  granted: { agentId: string; bindingKey: string }[];
  failed: { agentId: string; bindingKey: string; code: string }[];
  revoked?: number;
}

export interface PackDeployment {
  agentId: string;
  version: number;
  agentPath: string;
  skills: string[];
  deployedBy: string;
  deployedAt: number;
  paused?: boolean;
  // Effective harness (surface-deployed-harness-to-callers): registry
  // metadata is the caller-visible surface; null = runner default.
  harness?: string | null;
}

// Billing reads (add-agent-platform-ops D3; revised by
// revise-billing-key-acquisition): the deploy surface's three-state readout —
// accountState "none" = no sub2api account yet (SSO at panelUrl creates it),
// "ok" = resolved (balance meaningful), null = billing unlinked (degraded).
export interface MyBillingState {
  linked: boolean;
  balance: number | null;
  accountState: "none" | "ok" | null;
  panelUrl?: string;
}

export function myBillingState(): Promise<MyBillingState> {
  return fetch("/api/packs/billing/me").then(json) as Promise<MyBillingState>;
}

// Facade matters (add-matter-threads): the principal's escalation queue —
// rows the reception's matter_open tool created, owner-visible only (the
// server filters to the caller's own deployments; strangers get an empty
// list, existence never disclosed). Timeline entries are
// {kind: open|reply|close, by: reception|owner, text, at}.
export interface FacadeMatter {
  id: string;
  packId: string;
  agentId: string;
  deployer: string;
  summary: string;
  visitorHint: string;
  status: "open" | "responded" | "closed";
  timeline: { kind: string; by: string; text: string; at: number }[];
  createdAt: number;
  updatedAt: number;
}

export function getFacadeMatters(id: string): Promise<{ matters: FacadeMatter[] }> {
  return fetch(`/api/packs/${encodeURIComponent(id)}/matters`).then(json) as Promise<{ matters: FacadeMatter[] }>;
}

export function replyFacadeMatter(id: string, matterId: string, text: string): Promise<{ matter: FacadeMatter }> {
  return fetch(`/api/packs/${encodeURIComponent(id)}/matters/${encodeURIComponent(matterId)}/reply`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  }).then(json) as Promise<{ matter: FacadeMatter }>;
}

export function closeFacadeMatter(id: string, matterId: string, note?: string): Promise<{ matter: FacadeMatter }> {
  return fetch(`/api/packs/${encodeURIComponent(id)}/matters/${encodeURIComponent(matterId)}/close`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...(note ? { note } : {}) }),
  }).then(json) as Promise<{ matter: FacadeMatter }>;
}

// Per-pack key binding state: serving agentId → whether a key is bound.
// Booleans only — key values never leave the platform.
export function getBillingBindings(id: string): Promise<Record<string, boolean>> {
  return fetch(`/api/packs/${encodeURIComponent(id)}/billing-bindings`).then(json) as Promise<Record<string, boolean>>;
}

// Serving capability probe (add-selfhost-funnel-guidance, F3.1): false on a
// self-hosted instance without agent serving — the deploy surface renders the
// official-market guidance panel instead of the deploy form.
export function getServingStatus(): Promise<{ configured: boolean }> {
  return fetch("/api/packs/serving-status").then(json) as Promise<{ configured: boolean }>;
}

// Deploy with optional per-agent rhythm overrides (add-agent-residency D7):
// rhythms maps agentId → entry list; the descriptor records the override as
// the effective rhythm, the manifest default otherwise. billingKeys maps
// serving agentId → a pasted panel key ("sk-…"); omitting the field keeps
// existing bindings (the platform never echoes key values back).
// models/budgets (add-deploy-form-model-budget): the deploy-time model choice
// and per-turn budget ceiling per serving agent. Absent = the dimension is
// untouched — the deployment follows its preserved override when redeploying,
// else the contract declaration, else the platform default. The form never
// sends null: clearing an existing override is the serving config surface's
// act, not the deploy form's.
export function deployPack(
  id: string,

  version: number,
  rhythms?: Record<string, unknown>,
  billingKeys?: Record<string, string | null>,
  models?: Record<string, string>,
  budgets?: Record<string, number>,
  harnesses?: Record<string, string>,
) {
  const body: Record<string, unknown> = {};
  if (rhythms && Object.keys(rhythms).length > 0) body.rhythms = rhythms;
  if (billingKeys && Object.keys(billingKeys).length > 0) body.billingKeys = billingKeys;
  if (models && Object.keys(models).length > 0) body.models = models;
  if (budgets && Object.keys(budgets).length > 0) body.budgets = budgets;
  if (harnesses && Object.keys(harnesses).length > 0) body.harnesses = harnesses;
  return fetch(`/api/packs/${encodeURIComponent(id)}/versions/${version}/deploy`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }).then(json) as Promise<DeployResult>;
}

// Pause/resume a deployed agent (add-agent-residency D5): the registry flag
// the runner polls; effective within the same five-minute window as deploy.
export function pauseDeployment(packId: string, agentId: string, paused: boolean) {
  return fetch(
    `/api/packs/${encodeURIComponent(packId)}/deployments/${encodeURIComponent(agentId)}/${paused ? "pause" : "resume"}`,
    { method: "POST" },
  ).then(json) as Promise<{ agentPath: string; paused: boolean; effectiveWithinSecs: number }>;
}

export function getPackDeployments(id: string) {
  return fetch(`/api/packs/${encodeURIComponent(id)}/deployments`).then(json) as Promise<{
    deployments: PackDeployment[];
  }>;
}

export function publishPack(body: { packId?: string | null; manifest: PackManifest }) {
  return fetch("/api/packs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).then(json) as Promise<{ id: string; version: number }>;
}

/** 发布前三支柱 + 编制预览（openspec: pillar-surfaces「发布前即可见」）。
 *  服务端调的是 `derivePillars()` / `deriveTeam()` 本身，所以草稿预览与市场详情
 *  是同一份派生——这正是「预览」有意义的前提。传草稿的 manifest，不需要 packId。 */
/** Mirror of `deriveTeam()`'s output shape (server: lib/team-derivation.js).
 *  Kept structural rather than imported: the web bundle must not pull a Node
 *  module, and these are contract-level facts with no behaviour. */
export interface SpecTeam {
  state: "present" | "undeclared" | "not-instantiated" | "invalid";
  roster?: {
    ref: string;
    title: string;
    parentRef: string | null;
    target: { kind: string | null; presetId: string | null; packId: string | null };
    cadence: { declared: boolean; cron?: string; tz?: string };
    kpiSlots: { key: string | null; label: string | null; unit: string | null }[];
  }[];
  edges?: { kind: string | null; from: string | null; to: string | null }[];
  /** 验收断言（fleet-team-release）：`deriveAcceptance()` 只投影 kind/target/expect，
   *  rubric 正文留在 release 面之后，绝不下发。 */
  acceptance?: { id: string; kind: string; target: string | null; expect: number | null }[];
  errors?: string[];
}
/** Mirror of `derivePillars()` 的输出（server: lib/pack-pillars.js）。
 *  与 SpecTeam 同一条理由保持结构化而不 import：web bundle 不该拉 Node 模块，
 *  而这些是契约级事实、没有行为。
 *
 *  这个镜像必须真的镜像：`dashboard.blocks` 曾写成 `{id, kind}` 而服务端发的是
 *  `{block, params, surfaces}`，于是「块名」在类型上不存在，渲染层就只能报个数
 *  （overhaul-pack-detail-presentation D8）。`scripts/test-pack-pillars-type-mirror.mjs`
 *  钉住两边键集。 */
export interface SpecPillars {
  memory: {
    state: string;
    /** The four declared axes, verbatim (machine-face shape). */
    axes?: Record<string, Record<string, unknown>>;
    /** One row per sub-key: declared vs effective, with the inheritance source. */
    rows?: Record<string, { declared: unknown; inherited_from?: string | null; effective: unknown; executed?: boolean }>;
    /** Per-role chains — only when a role carries its own declaration. */
    roles?: { agentId: string | null; rows: SpecPillars["memory"]["rows"] }[];
    /** Which level carried the block (pack vs role). */
    declaredAt?: { pack: boolean; agent: boolean };
    /** Per-role charters (`agents[].memory.guidance`), each one already scoped
     *  to a role. An array, not a string — the derivation has always returned
     *  one entry per declaring role. */
    guidance?: { agentId: string | null; text: string }[];
    errors?: string[];
  };
  toolkit: {
    state: string;
    servers?: {
      registryName: string;
      allowTools?: string[] | null;
      fullSurface?: boolean;
      fullSurfaceReason?: string;
      totalTools?: number | null;
    }[];
    /** Named tool bundles declared by `manifest.toolkits[]`, with the roles
     *  that bind them. Absent when the pack declares none (old packs unchanged). */
    toolkits?: {
      id: string;
      title: string;
      description: string;
      mcpServers: { registryName: string; allowTools: string[] | null }[];
      roles: (string | null)[];
    }[];
    roles?: {
      agentId: string | null;
      declared: Record<string, string[]> | null;
      /** Effective tools, name + risk. `risk` null = unannotated (unknown ≠ read). */
      effective: Record<string, { name: string; risk: "read" | "write" | "destructive" | null }[]>;
      effectiveServers: string[];
      narrowed: boolean;
      /** Toolkit ids the role binds via `resources.toolkits` (absent = none). */
      toolkits?: string[];
    }[];
    errors?: string[];
  };
  dashboard: {
    state: string;
    headline?: string | null;
    blocks?: { block: string; params?: Record<string, unknown>; surfaces?: string[] }[];
    /** Declared KPI slots from the roster, ordered by member. Absent when the
     *  pack declares none — never an empty array standing in for "declared". */
    slots?: { ref: string; label: string; unit: string | null }[];
    /** Pack-native hosted boards (`dashboard` / `dashboards[]`). Absent when the
     *  pack declares none — a console-only pack keeps its exact old shape. */
    boards?: {
      id: string;
      title: string;
      entry: string;
      height: number | null;
      legacy: boolean;
      fileCount: number;
    }[];
    errors?: string[];
  };
  /** 知验台（本体与尺子）：三档声明与 declared/effective/executed 三列。 */
  bench: {
    state: string;
    mode?: string;
    assets?: string[];
    store?: string | null;
    source?: {
      tier?: string;
      name?: string;
      version?: number;
      digest?: string;
    } | null;
    rows?: Record<string, { declared: unknown; effective: unknown; executed?: boolean }>;
    errors?: string[];
  };
}
export function previewPackPillars(manifest: PackManifest): Promise<{
  pillars: SpecPillars;
  team: SpecTeam;
}> {
  return fetch("/api/packs/preview-pillars", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ manifest }),
  }).then(json) as Promise<{ pillars: SpecPillars; team: SpecTeam }>;
}

// ── Creator console + curation (add-facet-content-management) ────────────────

// Offline authoring (add-offline-pack-authoring): a draft exits as a
// `.yizpack` (base64 in JSON — the client turns it into a download), and a
// bundle comes back as a NEW editable draft. Export is NOT publish: no packId,
// no version freeze, no creator gate.
export function exportPackDraft(
  id: string,
  body: { manifest: PackManifest; packId?: string; version?: number },
): Promise<{ bundle: string; fileName: string; meta: { packId: string; version: number } }> {
  return fetch(`/api/pack-drafts/${encodeURIComponent(id)}/export-bundle`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).then(json) as Promise<{ bundle: string; fileName: string; meta: { packId: string; version: number } }>;
}

export function importPackDraftBundle(body: { bundle: string }): Promise<{
  draft: PackDraft;
  bundle: { packId: string; version: number; origin: string | null };
}> {
  return fetch("/api/pack-drafts/import-bundle", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).then(json) as Promise<{ draft: PackDraft; bundle: { packId: string; version: number; origin: string | null } }>;
}

export function unpublishPack(id: string) {
  return fetch(`/api/packs/${encodeURIComponent(id)}/unpublish`, { method: "POST" }).then(json);
}

export function setPackVisibility(id: string, visibility: "public" | "private") {
  return fetch(`/api/packs/${encodeURIComponent(id)}/visibility`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ visibility }),
  }).then(json);
}

export function setPackCuration(id: string, body: { category?: string; featured?: boolean; domains?: string[] }) {
  return fetch(`/api/packs/${encodeURIComponent(id)}/curation`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).then(json);
}

export interface PackVersionRow {
  version: number;
  publishedAt: number;
  authorEmail: string;
  // The version's note when its manifest carries one (the backend extracts
  // it inline so the list stays one round trip — add-facet-version-history).
  notes?: string;
}

export function listPackVersions(id: string) {
  return fetch(`/api/packs/${encodeURIComponent(id)}/versions`).then(json) as Promise<{
    versions: PackVersionRow[];
  }>;
}

// A stored version is always retrievable under the listing's visibility —
// the row-expansion fetch for that version's skill bodies.
export function getPackVersion(id: string, version: number | string) {
  return fetch(
    `/api/packs/${encodeURIComponent(id)}/versions/${encodeURIComponent(String(version))}`,
  ).then(json) as Promise<{ version: number; manifest: PackManifest }>;
}

export function getPackUsageBoard(days = 7) {
  return fetch(`/api/ops/pack-usage?days=${days}`).then(json) as Promise<{
    windowDays: number;
    cellsSeen: number;
    rows: { packId: string | null; turns: number; activeUsers: number; lastUsedAt: number }[];
  }>;
}

// Union of the chat lane (壹座 pack_usage_events) and the external lane (万星
// A2A + chat `turns7d`). A pack used only externally has chatTurns=0 but a
// non-zero totalTurns — the curation board must not call that "no usage".
export type PackUsageUnionRow = {
  packId: string | null;
  chatTurns: number;
  wanxingTurns7d: number;
  totalTurns: number;
  activeUsers: number;
  lastUsedAt: number;
};

export function getPackUsageUnion(days = 7) {
  return fetch(`/api/ops/usage-union?days=${days}`).then(json) as Promise<{
    windowDays: number;
    wanxingWindowDays: number;
    cells: number;
    wanxingAvailable: boolean;
    rows: PackUsageUnionRow[];
  }>;
}

export function subscribePack(id: string) {
  return fetch(`/api/packs/${encodeURIComponent(id)}/subscribe`, { method: "POST" }).then(
    json,
  ) as Promise<{ packId: string; version: number; manifest: PackManifest }>;
}

export function unsubscribePackRecord(id: string) {
  return fetch(`/api/packs/${encodeURIComponent(id)}/subscribe`, { method: "DELETE" }).then(json);
}

/** The viewer's active subscriptions (fix-facet-subscription-ui-honest 2.1):
 *  the market records them even when the cell refuses install, so facet needs
 *  a read face of its own. `subscribedAt`/`publishedAt` are epoch milliseconds. */
export interface MySubscription {
  packId: string;
  name: string;
  subscribedVersion: number;
  latestVersion: number;
  subscribedAt: number;
  publishedAt: number;
  notes: string | null;
}

export function listMySubscriptions() {
  return fetch("/api/packs/subscriptions/mine").then(json) as Promise<{
    subscriptions: MySubscription[];
  }>;
}

// ── Cell (installed state + materialization) ─────────────────────────────────

export function listInstalledPacks() {
  return fetch(`/api/mypacks${localeQuery()}`).then(json) as Promise<{ packs: InstalledPack[] }>;
}

// Install = materialize the version into this cell. Only {packId, version}
// crosses the wire (pack-install-server-side-manifest): the server retrieves
// the manifest from the market under the caller's identity. Manifest bodies
// must not ride browser POSTs — pack skills legally embed code/SQL and the
// deployment edge WAF resets such requests.
// add-packaged-skills: `confirm` is the script acknowledgment — a pack whose
// skills carry script files installs only with it (server-enforced 400 with
// code "script-confirm-required" otherwise; the dialog maps that to the
// one-time confirm and retries).
//
// fix-facet-subscription-ui-honest 1.1: the facet market records the
// subscription but refuses cell install with 501 INSTALL_IS_A_BASE_SURFACE —
// an honest "install happens in 壹座", not an error. That answer resolves to
// `installNotHere` instead of rejecting, so the caller can render a neutral
// notice and an 已订阅 state instead of the red error path.
export type InstallOutcome =
  | { report: PackReport; installed: InstalledPack }
  | { ok: true; subscribed: true; installNotHere: true; message: string };

export function installPack(packId: string, version: number, confirm = false, force = false) {
  return fetch("/api/mypacks/install", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      packId,
      version,
      ...(confirm ? { confirm: true } : {}),
      // Upgrade prune: force is the only way an edited dropped entry is deleted.
      ...(force ? { force: true } : {}),
    }),
  })
    .then((res) => json(res, { status: 501, code: "INSTALL_IS_A_BASE_SURFACE" }))
    .then((body) =>
      body?.code === "INSTALL_IS_A_BASE_SURFACE"
        ? { ok: true as const, subscribed: true as const, installNotHere: true as const, message: body.error ?? "INSTALL_IS_A_BASE_SURFACE" }
        : body,
    ) as Promise<InstallOutcome>;
}

export function uninstallPreview(packId: string) {
  return fetch(`/api/mypacks/${encodeURIComponent(packId)}/uninstall-preview`).then(json) as Promise<{
    packId: string;
    name: string;
    version: number;
    skills: string[];
    modifiedSkills: string[];
    agents: { id: string; name: string }[];
    mcpServersKept: string[];
  }>;
}

export function uninstallPack(packId: string, force: boolean) {
  return fetch(`/api/mypacks/${encodeURIComponent(packId)}?force=${force ? "1" : "0"}`, {
    method: "DELETE",
  }).then(json);
}

// ── Drafts (creator side, cell-local) ────────────────────────────────────────

export function listPackDrafts() {
  return fetch("/api/pack-drafts").then(json) as Promise<{ drafts: PackDraft[] }>;
}

export function createPackDraft(body: Partial<PackDraft>) {
  return fetch("/api/pack-drafts", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }).then(json) as Promise<{ draft: PackDraft }>;
}

export function updatePackDraft(id: string, patch: Partial<PackDraft>) {
  return fetch(`/api/pack-drafts/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  }).then(json) as Promise<{ draft: PackDraft }>;
}

export function deletePackDraft(id: string) {
  return fetch(`/api/pack-drafts/${encodeURIComponent(id)}`, { method: "DELETE" }).then(json);
}

export function markDraftPublished(id: string, packId: string) {
  return fetch(`/api/pack-drafts/${encodeURIComponent(id)}/published`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ packId }),
  }).then(json) as Promise<{ draft: PackDraft }>;
}

// Dynamic cluster creation (agent-cluster-platform)
export interface CreateDynamicClusterRequest {
  name: string;
  description?: string;
  agents: Array<{
    packId: string;
    agentId: string;
    version?: string;
  }>;
  activateAll?: boolean;
  bindToSession?: boolean;
  /** The session to attach the cluster to (server-side binding key). */
  sessionId?: string;
}

export interface CreateDynamicClusterResponse {
  clusterId: string;
  status: "creating" | "ready" | "loading";
  name?: string;
  agents: Array<{
    packId: string;
    agentId: string;
    status: "active" | "installing";
  }>;
}

export function createDynamicCluster(
  request: CreateDynamicClusterRequest
): Promise<CreateDynamicClusterResponse> {
  return fetch("/api/clusters/dynamic", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(request),
  }).then(json) as Promise<CreateDynamicClusterResponse>;
}

// ── Market revenue share (add-market-revenue-share) ──────────────────────────
// 价格与成交是版本级/服务端字段：免费条目无 pricing 键（落地前 payload
// 逐字节）。purchased 只在详情面（登录调用者）出现。

export interface PackPricing {
  priceUsd: number;
  kind: "once" | "period";
  periodDays?: number;
}

export interface MarketPurchase {
  id: string;
  packId: string;
  version: number;
  kind: "once" | "period";
  periodDays?: number | null;
  priceUsd: number;
  vendorSlug: string | null;
  vendorEarnedUsd: number;
  chargeUsd: number;
  creditUsd: number;
  direction: "purchase" | "refund";
  status: "pending" | "settled" | "failed";
  createdAt: number;
  note: string | null;
}

export interface VendorEarnings {
  earnings: { settledUsd: number; pendingUsd: number; creditSpentUsd: number; availableCreditUsd: number };
  purchases: MarketPurchase[];
}

export function purchasePack(id: string, useCredit = true) {
  return fetch(`/api/packs/${encodeURIComponent(id)}/purchase`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ useCredit }),
  }).then(json) as Promise<{ purchase: MarketPurchase; note?: string }>;
}

export function myMarketPurchases() {
  return fetch("/api/market/purchases/mine").then(json) as Promise<{
    purchases: MarketPurchase[];
    creditPools: { slug: string; settledUsd: number; availableCreditUsd: number }[];
  }>;
}

export function vendorEarnings(slug: string) {
  return fetch(`/api/vendors/${encodeURIComponent(slug)}/earnings`).then(json) as Promise<VendorEarnings>;
}

export function whoamiVendors() {
  return fetch("/api/whoami").then(json) as Promise<{ vendors: { slug: string; displayName: string; role: string }[] }>;
}
