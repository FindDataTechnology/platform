#!/usr/bin/env node
// probe-continuous-work — 九域持续工作舰队验收探针（四判据，三态退出码）。
//
// WHY (promise-continuous-work-fleets 2.1 / spec `continuous-work-fleet`):
// 宣传口径承诺「多支 AI 团队同时替你工作」。模板存在 ≠ 持续工作；本探针复用
// scripts/probe-morning-brief.mjs 的四判据结构与退出码口径，把领域差异收敛成
// 「九域映射」（DOMAIN_PROFILES：角色岗 / KPI 槽位 / 三类产物标题 / 汇总页标题）：
//   ① 报数：各产出岗在窗口内有 report_status 记录，声明 KPI 槽位非零
//      （数值槽位要求 > 0；非数值槽位如 branch 名称要求非空——不等于零）；
//      任一产出岗被暂停（status=paused / cadence.enabled=false / paused=true）
//      直接判红并点名该岗与缺失槽位；
//   ② 产物：日报 / 异常 / 初稿三类产物在 wire-build 读面可查，source_ref 三元组
//      完整、停在 draft、status_history 无 published；
//   ③ 汇总数字：汇总页存在，且关键数字与各产出岗最近报数逐项一致（数字边界：
//      2 不能命中 20）；
//   ④ decisions：有 ≥1 条本舰队来源的待拍板项。
//
// 退出码（与 morning-brief 同口径，spec 明确禁止把判不出退化成通过）：
//   0 = pass（四判据全达）
//   1 = fail（真不达：缺岗/暂停/无报数/KPI=0/缺产物/已发布/汇总不一致/无 decisions；
//       模板未点火（fleet 404 或无成员）同样 EXIT=1 并点名「未实例化 / 未点火」）
//   2 = undetermined（API 不可达 / 鉴权失败 401·403 / 其他 HTTP 5xx / 读面缺失
//       ——打印真实 HTTP 状态，绝不写 PASS）
//
// 九域映射来源（真数据，不是凭空编）：
//   - 已有 fleet 模板的六域（software-dev / erp / ecommerce / investment-research /
//     legal / industry-monitoring）：产出岗 ref / 岗位名 / KPI 槽位逐项取自
//     fleet-packs/<slug>/template.json 的实际成员定义；
//   - 尚无 fleet 模板的三域（video-creation / education / commitment-market）：
//     按已有监视-合成-产出三岗模板的一般形态给出 provisional 映射，2.3 真点火后按
//     真实输出收敛（design.md 风险节：不硬套晨报文案，先跑一轮再收敛映射）。
//   - artifactKinds / summaryPrefix 为可覆盖的领域映射（--artifact-kinds /
//     --summary-prefix），真跑产出标题不同就按真实输出改这里或传参，不改判据结构。
//
// 用法：
//   node scripts/probe-continuous-work.mjs --selftest       # 判据层红/绿自证（不触网）
//   node scripts/probe-continuous-work.mjs --list-domains   # 打印九域映射
//   node scripts/probe-continuous-work.mjs --domain <id> --fleet <fleetId> --api <base> --token <tok> [--json]
//   node scripts/probe-continuous-work.mjs --domain <id> --from-env
//       环境变量：CONTINUOUS_WORK_API / CONTINUOUS_WORK_TOKEN / CONTINUOUS_WORK_FLEET /
//                 CONTINUOUS_WORK_DOMAIN / CONTINUOUS_WORK_ARTIFACTS
//   可选：--artifacts <file|url> 注入 wire-build 产物清单（缺省走 wire-build MCP 的
//         wire_artifact_list 读面，URL 取 WIRE_MCP_URL，token 取 --wire-token /
//         WIRE_MCP_TOKEN / --token）。
//         --window-hours <n>（默认 26）、--artifact-kinds "a,b,c"、--summary-prefix <p>
//
// 判据纪律：本探针只读不写；每个数字打印真实取值；取不到的数据按 undetermined（2）处理，
// 不按 0 处理（0 是「岗报了 0」，取不到是「不知道」——两者必须分开）。
import process from "node:process";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

// ── 退出码 ──────────────────────────────────────────────────────────────────

export const EXIT_PASS = 0;
export const EXIT_FAIL = 1;
export const EXIT_UNDETERMINED = 2;

// ── 九域映射（spec: continuous-work-fleet「九大领域持续工作覆盖」）──────────────

const freezePost = (ref, title, slots, extra = {}) =>
  Object.freeze({ ref, id: ref, title, slots: Object.freeze(slots), ...extra });

export const DOMAIN_PROFILES = Object.freeze([
  Object.freeze({
    id: "software-dev",
    label: "软件研发",
    pack: "tide/tide-coding-fleet",
    producers: Object.freeze([
      freezePost("tide-proposer", "提案岗", ["changes_proposed", "strict_passed", "external_evidence_cited"]),
      freezePost("tide-implementer", "实施岗", ["changes_done"]),
      freezePost("tide-verifier", "验证岗", ["changes_verified", "evidence_items"]),
    ]),
    artifactKinds: Object.freeze(["研发日报", "异常报告", "变更初稿"]),
    summaryPrefix: "研发汇总",
  }),
  Object.freeze({
    id: "erp",
    label: "ERP",
    pack: "erp/erp-billing-fleet",
    producers: Object.freeze([
      freezePost("watcher", "巡检岗", ["fees_examined", "rules_scanned"]),
      freezePost("reconciler", "核对岗", ["bills_recomputed", "diffs_classified", "rules_drafted"]),
      freezePost("decider", "拍板岗", ["rules_approved", "fees_reversed"]),
    ]),
    artifactKinds: Object.freeze(["对账日报", "异常报告", "规则初稿"]),
    summaryPrefix: "对账汇总",
  }),
  Object.freeze({
    id: "ecommerce",
    label: "电商",
    pack: "crossborder/compliance-triage-fleet",
    producers: Object.freeze([
      freezePost("scout", "监视位", ["triage_items", "escalations"]),
      freezePost("chief", "合成位", ["queue_digest", "queue_states"]),
      freezePost("poster", "产出位", ["drafts_done"]),
    ]),
    artifactKinds: Object.freeze(["合规日报", "异常清单", "合规初稿"]),
    summaryPrefix: "合规汇总",
  }),
  Object.freeze({
    id: "investment-research",
    label: "投研",
    pack: "invest/invest-team-forge",
    producers: Object.freeze([
      freezePost("scout", "巡检岗", ["teams_scanned", "market_gaps"]),
      freezePost("designer", "设计岗", ["drafts_saved", "console_gaps"]),
      freezePost("decider", "拍板岗", ["proposals_submitted", "packs_blocked"]),
    ]),
    artifactKinds: Object.freeze(["投研日报", "异常清单", "投研初稿"]),
    summaryPrefix: "投研汇总",
  }),
  Object.freeze({
    id: "video-creation",
    label: "视频",
    pack: "marketing/content-studio",
    provisional: true,
    producers: Object.freeze([
      freezePost("content-producer", "视频制作岗", ["drafts_done"]),
    ]),
    artifactKinds: Object.freeze(["视频日报", "异常清单", "视频初稿"]),
    summaryPrefix: "视频汇总",
  }),
  Object.freeze({
    id: "legal",
    label: "法律",
    pack: "lex/statute-update-fleet",
    producers: Object.freeze([
      freezePost("patrol", "监视位", ["new_statutes", "amended", "repealed"]),
      freezePost("chief", "合成位", ["brief_digest"]),
      freezePost("poster", "产出位", ["drafts_done"]),
    ]),
    artifactKinds: Object.freeze(["法规日报", "异常提示", "法规初稿"]),
    summaryPrefix: "法规汇总",
  }),
  Object.freeze({
    id: "industry-monitoring",
    label: "行业监测",
    pack: "crossborder/industry-monitor-fleet",
    producers: Object.freeze([
      freezePost("scout", "监视位", ["flows_checked", "anomalies"]),
      freezePost("chief", "合成位", ["weekly_digest", "flows_covered"]),
      freezePost("poster", "产出位", ["drafts_done"]),
    ]),
    artifactKinds: Object.freeze(["监测日报", "异常清单", "监测初稿"]),
    summaryPrefix: "监测汇总",
  }),
  Object.freeze({
    id: "education",
    label: "教育",
    pack: "qicai/edu-watch-fleet",
    provisional: true,
    producers: Object.freeze([
      freezePost("scout", "监视位", ["items_checked", "anomalies"]),
      freezePost("chief", "合成位", ["digest", "sources_covered"]),
      freezePost("poster", "产出位", ["drafts_done"]),
    ]),
    artifactKinds: Object.freeze(["教育日报", "异常清单", "教育初稿"]),
    summaryPrefix: "教育汇总",
  }),
  Object.freeze({
    id: "commitment-market",
    label: "承诺市场",
    pack: "commitment/commitment-market-owner",
    provisional: true,
    producers: Object.freeze([
      freezePost("scout", "监视位", ["items_checked", "anomalies"]),
      freezePost("chief", "合成位", ["digest", "sources_covered"]),
      freezePost("poster", "产出位", ["drafts_done"]),
    ]),
    artifactKinds: Object.freeze(["承诺日报", "异常清单", "承诺初稿"]),
    summaryPrefix: "承诺汇总",
  }),
]);

/** 按 id 或中文名取领域映射；找不到返回 null（调用方判 EXIT=2，不猜）。 */
export function getDomainProfile(idOrLabel) {
  const key = String(idOrLabel ?? "").trim();
  if (!key) return null;
  return DOMAIN_PROFILES.find((p) => p.id === key || p.label === key) ?? null;
}

// ── 纯判据层（--selftest 直接打这层；真跑只负责喂数据）──────────────────────

/** 是否命中某个产出岗：模板 ref / preset id / member id / 标题任意一个对上即可。 */
export function findPostMember(members, post) {
  const ids = new Set([post?.ref, post?.id].filter((v) => typeof v === "string" && v));
  const title = typeof post?.title === "string" ? post.title.trim() : "";
  return (members ?? []).find((m) => {
    if (!m || typeof m !== "object") return false;
    if ([m.ref, m.presetId, m.id].some((v) => typeof v === "string" && ids.has(v))) return true;
    if (title && typeof m.title === "string" && m.title.trim() === title) return true;
    return false;
  });
}

/** 岗位被暂停的真形态（server/fleet-reconcile.js deriveMemberStatus：status=paused /
 *  cadence.enabled=false；也兼容 paused=true 的显式标记）。 */
export function memberIsPaused(member) {
  if (!member || typeof member !== "object") return false;
  const status = String(member.status ?? member.state ?? "").trim().toLowerCase();
  if (status === "paused") return true;
  if (member.paused === true) return true;
  if (member.cadence && member.cadence.enabled === false) return true;
  return false;
}

export function metricValueOf(raw) {
  if (raw && typeof raw === "object" && "value" in raw) return raw.value;
  return raw;
}

export function metricNumber(raw) {
  const v = metricValueOf(raw);
  if (typeof v === "number") return v;
  if (typeof v === "string" && v.trim() !== "") return Number(v);
  return NaN;
}

/**
 * 槽位是否满足「非零」：
 *   - 数值（number 或数值串）：有限且 > 0；
 *   - 非数值非空串（如 tide 模板的 branch 分支名）：视为已报（非零）；
 *   - null/undefined/空串/0/负数：不满足。
 */
export function metricIsSatisfied(raw) {
  const v = metricValueOf(raw);
  if (v === null || v === undefined) return { ok: false, reason: "missing" };
  if (typeof v === "number") return { ok: Number.isFinite(v) && v > 0, value: v };
  if (typeof v === "string") {
    const s = v.trim();
    if (!s) return { ok: false, reason: "empty" };
    const n = Number(s);
    if (Number.isFinite(n)) return { ok: n > 0, value: n };
    return { ok: true, value: s, nonNumeric: true };
  }
  if (typeof v === "boolean") return { ok: v, value: v };
  return { ok: false, reason: "unsupported" };
}

/** 把 report 的时间（ISO 串 / epoch ms / epoch s）归一成毫秒。 */
export function reportAtMs(r) {
  const raw = r?.at ?? r?.createdAt ?? r?.created_at ?? 0;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
  if (typeof raw === "string") {
    const n = Number(raw);
    if (Number.isFinite(n) && raw.trim() !== "") return n;
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function slotKeyOf(slot) {
  if (typeof slot === "string") return slot;
  if (slot && typeof slot === "object" && typeof slot.key === "string") return slot.key;
  return null;
}

/** 判据①：各产出岗窗口内有报数且 KPI 槽位非零；暂停的产出岗必红并点名到岗与缺失槽位。 */
export function judgeReports({ profile, members, reportsByMember, slotsByMember, windowStartMs }) {
  const problems = [];
  const observed = [];
  const producers = profile?.producers ?? [];
  if (producers.length === 0) {
    return { ok: false, problems: ["领域映射无产出岗（无法判报数）"], observed: "producers=0" };
  }
  for (const post of producers) {
    const postId = post.id ?? post.ref;
    const member = findPostMember(members, post);
    if (!member) {
      problems.push(`缺岗 ${postId}（编队里没有）`);
      observed.push(`${postId}=缺岗`);
      continue;
    }
    const declaredRaw = post.slots?.length
      ? post.slots
      : (slotsByMember?.[member.id] ?? member.kpiSlots ?? []);
    const declared = declaredRaw.map(slotKeyOf).filter(Boolean);
    if (memberIsPaused(member)) {
      const slotsText = declared.length ? `，缺槽位：${declared.join(",")}` : "";
      problems.push(`产出岗 ${postId} 已暂停（paused）${slotsText}`);
      observed.push(`${postId}=已暂停`);
      continue;
    }
    const reports = (reportsByMember?.[member.id] ?? []).filter((r) => reportAtMs(r) >= windowStartMs);
    if (reports.length === 0) {
      problems.push(`${postId} 无报数（窗口内没有 report_status 记录）`);
      observed.push(`${postId}=无报数`);
      continue;
    }
    if (declared.length === 0) {
      problems.push(`${postId} 未声明 KPI 槽位（无法判 KPI 非零）`);
      observed.push(`${postId}=未声明槽位`);
      continue;
    }
    const latest = [...reports].sort((a, b) => reportAtMs(b) - reportAtMs(a))[0];
    const metrics = latest.metrics ?? latest.metricsMap ?? {};
    const parts = [];
    for (const key of declared) {
      const raw = metrics?.[key];
      const m = metricIsSatisfied(raw);
      const value = metricValueOf(raw);
      const shown = JSON.stringify(value ?? null);
      parts.push(`${key}=${m.ok ? (m.nonNumeric ? shown : value) : shown}`);
      if (!m.ok) {
        problems.push(`${postId} 的 KPI 槽位 ${key} = ${shown}（要求非零 > 0）`);
      }
    }
    observed.push(`${postId}(${parts.join(",")})`);
  }
  return { ok: problems.length === 0, problems, observed: observed.join("; ") };
}

/** 解析 wire-build 的 source_ref：既收对象三元组，也收 `fleet=<id>;post=<id>;title=<t>` 串。 */
export function parseSourceRef(sr) {
  if (!sr) return null;
  if (typeof sr === "string") {
    const fields = {};
    for (const part of sr.split(";")) {
      const i = part.indexOf("=");
      if (i > 0) fields[part.slice(0, i).trim()] = part.slice(i + 1).trim();
    }
    if (Object.keys(fields).length === 0) return null;
    return {
      fleet: fields.fleet ?? fields.deployment ?? null,
      post: fields.post ?? fields.persona ?? null,
      turn: fields.turn ?? fields.title ?? null,
    };
  }
  if (typeof sr === "object") {
    return {
      fleet: sr.fleet ?? sr.deployment ?? sr.deploymentId ?? null,
      post: sr.post ?? sr.persona ?? sr.personaId ?? null,
      turn: sr.turn ?? sr.turnId ?? sr.title ?? null,
    };
  }
  return null;
}

export function sourceRefComplete(sr) {
  const p = parseSourceRef(sr);
  return !!(p && p.fleet && p.post && p.turn);
}

/** 产物状态集合（status / state / status_history 归一化为小写串）。 */
export function artifactStates(a) {
  const out = new Set();
  const push = (v) => {
    if (typeof v === "string" && v.trim()) out.add(v.trim().toLowerCase());
    else if (v && typeof v === "object") {
      for (const k of ["status", "state"]) {
        if (typeof v[k] === "string" && v[k].trim()) out.add(v[k].trim().toLowerCase());
      }
    }
  };
  push(a?.status);
  push(a?.state);
  push(a?.current_status);
  push(a?.version);
  for (const h of a?.status_history ?? a?.statusHistory ?? []) push(h);
  return out;
}

/** 只保留本舰队的产物（source_ref 带 fleet 标记且不匹配的剔除；缺失 source_ref 的留到判据里点名）。 */
export function filterFleetArtifacts(artifacts, fleetId) {
  if (!fleetId) return artifacts ?? [];
  return (artifacts ?? []).filter((a) => {
    const p = parseSourceRef(a?.source_ref ?? a?.sourceRef);
    if (!p?.fleet) return true;
    return String(p.fleet).includes(String(fleetId));
  });
}

/** 判据②：三类产物（domain.artifactKinds）可查且是 draft、source_ref 完整、无 published。 */
export function judgeArtifacts({ artifacts, fleetId, kinds }) {
  const problems = [];
  const observed = [];
  const rows = filterFleetArtifacts(artifacts, fleetId);
  const list = Array.isArray(kinds) && kinds.length ? kinds : ["日报", "异常", "初稿"];
  for (const kind of list) {
    const hit = rows.filter((a) => String(a?.title ?? "").startsWith(kind));
    if (hit.length === 0) {
      problems.push(`产物「${kind}」不存在（wire-build 读面按标题前缀未命中）`);
      observed.push(`${kind}=0`);
      continue;
    }
    observed.push(`${kind}=${hit.length}`);
    for (const a of hit) {
      const sr = a.source_ref ?? a.sourceRef;
      if (!sourceRefComplete(sr)) {
        problems.push(`产物「${a.title}」的 source_ref 三元组不完整：${JSON.stringify(sr ?? null)}`);
      }
      const states = artifactStates(a);
      if (states.has("published")) {
        problems.push(`产物「${a.title}」已 published（要求只停在 draft 等拍板）`);
      } else if (!states.has("draft")) {
        const seen = [...states].join(",") || "无状态字段";
        problems.push(`产物「${a.title}」缺 draft 状态证据（实际：${seen}）`);
      }
    }
  }
  return { ok: problems.length === 0, problems, observed: observed.join("; ") };
}

/** 从产物清单里找本舰队的汇总页（kind=summary/brief 或标题前缀命中 summaryPrefix）。 */
export function findSummaryArtifact(artifacts, fleetId, summaryPrefix) {
  const rows = filterFleetArtifacts(artifacts, fleetId);
  const prefix = String(summaryPrefix ?? "汇总");
  return rows.find(
    (a) => a?.kind === "summary" || a?.kind === "brief" || String(a?.title ?? "").startsWith(prefix),
  ) ?? null;
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 判据③：汇总页存在且关键数字与各产出岗最近报数一致（数字边界：2 不能命中 20）。 */
export function judgeSummaryNumbers({ summaryArtifact, latestMetricsBySlot }) {
  if (!summaryArtifact) {
    return { ok: false, problems: ["汇总页不存在"], observed: "汇总页=missing" };
  }
  const entries = Object.entries(latestMetricsBySlot ?? {});
  if (entries.length === 0) {
    return { ok: false, problems: ["无可核对的关键数字（产出岗无有效报数）"], observed: "无可核对数字" };
  }
  const body = String(
    summaryArtifact.body ?? summaryArtifact.text ?? summaryArtifact.content ?? summaryArtifact.markdown ?? summaryArtifact.summary ?? "",
  );
  const problems = [];
  const observed = [];
  for (const [slotKey, value] of entries) {
    const re = new RegExp(`${escapeRe(slotKey)}[^0-9]{0,24}${escapeRe(String(value))}(?![0-9])`);
    const hit = re.test(body);
    observed.push(`${slotKey}=${value}:${hit ? "✓" : "✗"}`);
    if (!hit) problems.push(`汇总页未体现 ${slotKey}=${value}（正文与报数不一致）`);
  }
  return { ok: problems.length === 0, problems, observed: observed.join(", ") };
}

/** 从各产出岗最近报数里汇总数值 KPI 槽位（只取产出岗，汇总岗/拍板岗自身槽位不算「各岗报数」）。 */
export function collectLatestMetrics(profile, members, reportsByMember) {
  const out = {};
  for (const post of profile?.producers ?? []) {
    const member = findPostMember(members, post);
    if (!member) continue;
    const latest = [...(reportsByMember?.[member.id] ?? [])]
      .sort((a, b) => reportAtMs(b) - reportAtMs(a))[0];
    for (const [key, raw] of Object.entries(latest?.metrics ?? {})) {
      const v = metricNumber(raw);
      if (Number.isFinite(v)) out[key] = v;
    }
  }
  return out;
}

/** 判据④：decisions 有 ≥1 条本舰队来源待拍板项。 */
export function judgeDecisions({ decisions, fleetId }) {
  const CLOSED = new Set(["approved", "rejected", "expired", "delivered", "decided", "resolved"]);
  const rows = (decisions ?? []).filter((d) => {
    const fid = d?.fleetId ?? d?.fleet_id;
    if (fleetId && fid && fid !== fleetId) return false;
    const state = String(d?.state ?? d?.status ?? "open").toLowerCase();
    return !CLOSED.has(state);
  });
  return rows.length > 0
    ? { ok: true, problems: [], observed: `待拍板 ${rows.length} 条` }
    : { ok: false, problems: ["decisions 无待拍板项（产出岗应把需拍板事项 escalate）"], observed: "待拍板 0 条" };
}

/** 实例化闸：只有模板 / 无成员岗位 → EXIT=1 点名「未实例化 / 未点火」，不因模板存在而判绿。 */
export function judgeInstantiated({ fleetView }) {
  const members = Array.isArray(fleetView?.members) ? fleetView.members : [];
  const fleetId = fleetView?.fleet?.id ?? fleetView?.id ?? null;
  if (!fleetId && members.length === 0) {
    return { ok: false, problems: ["未实例化 / 未点火（无舰队实例，只有模板不算持续工作）"], observed: "未实例化" };
  }
  if (members.length === 0) {
    return { ok: false, problems: ["未实例化 / 未点火（舰队无成员岗位，只有模板不算持续工作）"], observed: "无成员岗位" };
  }
  return { ok: true, problems: [], observed: `成员 ${members.length} 岗` };
}

/** 四判据合并（真跑与自证共用同一口径）。 */
export function judgeAll({
  profile,
  fleetId,
  members,
  reportsByMember,
  slotsByMember,
  windowStartMs,
  artifacts,
  decisions,
  fleetView,
}) {
  const inst = judgeInstantiated({
    fleetView: fleetView ?? { fleet: { id: fleetId ?? "fleet" }, members },
  });
  if (!inst.ok) {
    return { ok: false, failed: 1, results: [["⓪实例化", inst]] };
  }
  const j1 = judgeReports({ profile, members, reportsByMember, slotsByMember, windowStartMs });
  const j2 = judgeArtifacts({ artifacts, fleetId, kinds: profile?.artifactKinds });
  const j3 = judgeSummaryNumbers({
    summaryArtifact: findSummaryArtifact(artifacts, fleetId, profile?.summaryPrefix),
    latestMetricsBySlot: collectLatestMetrics(profile, members, reportsByMember),
  });
  const j4 = judgeDecisions({ decisions, fleetId });
  const results = [
    ["①报数", j1],
    ["②产物", j2],
    ["③汇总数字", j3],
    ["④decisions", j4],
  ];
  const failed = results.filter(([, j]) => !j.ok);
  return { ok: failed.length === 0, failed: failed.length, results };
}

/** verdict → 退出码（0 pass / 1 fail；2 由基础设施失败路径显式给出）。 */
export function exitCodeForVerdict(verdict) {
  return verdict?.ok ? EXIT_PASS : EXIT_FAIL;
}

/**
 * HTTP 失败判类：404 = fleet 不存在 → 未实例化/未点火（EXIT=1）；
 * 401/403 = 鉴权失败 → EXIT=2；其它（5xx/429/…）→ 读面不可达 → EXIT=2。
 */
export function classifyHttpFailure(status, context = "") {
  const code = Number(status);
  const prefix = context ? `${context} ` : "";
  if (code === 404) {
    return {
      exit: EXIT_FAIL,
      kind: "not-instantiated",
      message: `${prefix}HTTP 404 → 未实例化 / 未点火（fleet 不存在，模板存在不算持续工作）`,
    };
  }
  const reason = code === 401 || code === 403 ? "鉴权失败" : "读面不可达";
  return {
    exit: EXIT_UNDETERMINED,
    kind: "undetermined",
    message: `${prefix}HTTP ${Number.isFinite(code) ? code : "?"} → ${reason}`,
  };
}

export function classifyFetchError(err, context = "") {
  const status = err?.status;
  if (Number.isFinite(Number(status)) && Number(status) > 0) {
    return classifyHttpFailure(Number(status), context);
  }
  return {
    exit: EXIT_UNDETERMINED,
    kind: "undetermined",
    message: `${context ? `${context} ` : ""}不可达（${err?.message ?? String(err)}）`,
  };
}

// ── 真跑层（只读；读面口径与 probe-morning-brief.mjs 一致）──────────────────

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] ?? fallback : fallback;
}

function opt(name, envName) {
  if (process.argv.includes("--from-env")) return process.env[envName] ?? null;
  return arg(name, process.env[envName] ?? null);
}

async function getJson(base, pathname, token) {
  const r = await fetch(`${base.replace(/\/+$/, "")}${pathname}`, {
    headers: { accept: "application/json", authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) {
    const err = new Error(`${pathname} → HTTP ${r.status}`);
    err.status = r.status;
    throw err;
  }
  return r.json();
}

const MCP_PROTOCOL_VERSION = "2025-06-18";

function parseMaybeSse(text) {
  const t = String(text ?? "").trim();
  if (t.startsWith("{") || t.startsWith("[")) return JSON.parse(t);
  const dataLines = t.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim());
  for (let i = dataLines.length - 1; i >= 0; i--) {
    try { return JSON.parse(dataLines[i]); } catch { /* keep walking back */ }
  }
  throw new Error("unparsable MCP response body");
}

async function mcpRpc(url, headers, body) {
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...headers },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (!r.ok) {
    const err = new Error(`HTTP ${r.status}`);
    err.status = r.status;
    throw err;
  }
  return { headers: r.headers, body: parseMaybeSse(await r.text()) };
}

/** 走 wire-build MCP 的 wire_artifact_list 读面取产物清单。 */
async function fetchWireArtifacts({ url, token, fleetId }) {
  const auth = { Authorization: `Bearer ${token}` };
  const init = await mcpRpc(url, auth, {
    jsonrpc: "2.0", id: 1, method: "initialize",
    params: { protocolVersion: MCP_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "probe-continuous-work", version: "1.0" } },
  });
  const sid = init.headers.get("mcp-session-id");
  const headers = { ...auth, ...(sid ? { "Mcp-Session-Id": sid } : {}) };
  try {
    await mcpRpc(url, headers, { jsonrpc: "2.0", method: "notifications/initialized" });
  } catch { /* stateless 服务可能不收通知；不挡主调用 */ }
  const called = await mcpRpc(url, headers, {
    jsonrpc: "2.0", id: 2, method: "tools/call",
    params: { name: "wire_artifact_list", arguments: { limit: 100 } },
  });
  if (called.body?.error) {
    throw new Error(`wire_artifact_list: ${called.body.error.message ?? JSON.stringify(called.body.error)}`);
  }
  const result = called.body?.result;
  if (result?.isError) {
    throw new Error(`wire_artifact_list 返回错误：${JSON.stringify(result.content ?? null).slice(0, 300)}`);
  }
  const payloads = [];
  for (const c of result?.content ?? []) {
    if (c?.type === "text" && typeof c.text === "string") {
      try { payloads.push(JSON.parse(c.text)); } catch { /* 非 JSON 文本忽略 */ }
    }
  }
  const structured = result?.structuredContent ?? (payloads.length ? payloads[payloads.length - 1] : null);
  const rows = Array.isArray(structured)
    ? structured
    : structured?.artifacts ?? structured?.items ?? structured?.data ?? structured?.results ?? null;
  if (!Array.isArray(rows)) throw new Error("wire_artifact_list 响应里找不到产物数组");
  return filterFleetArtifacts(rows, fleetId);
}

/** --artifacts <file|url> 注入产物（离线验证/本地读面）。 */
async function loadArtifacts(source, fleetId, token) {
  let data;
  if (/^https?:\/\//i.test(source)) {
    const r = await fetch(source, {
      headers: { accept: "application/json", authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) {
      const err = new Error(`${source} → HTTP ${r.status}`);
      err.status = r.status;
      throw err;
    }
    data = await r.json();
  } else {
    data = JSON.parse(await readFile(source, "utf8"));
  }
  const rows = Array.isArray(data) ? data : data?.artifacts ?? data?.items;
  if (!Array.isArray(rows)) throw new Error("artifacts 来源里找不到产物数组");
  return filterFleetArtifacts(rows, fleetId);
}

function describeErr(e) {
  return e?.status ? `HTTP ${e.status}` : e?.message ?? String(e);
}

function undetermined(why) {
  console.error(`EXIT=2 判不出：${why}`);
  return EXIT_UNDETERMINED;
}

async function runReal() {
  const domainArg = opt("domain", "CONTINUOUS_WORK_DOMAIN");
  if (!domainArg) {
    return undetermined(
      "用法: node scripts/probe-continuous-work.mjs --domain <九域id> --fleet <fleetId> --api <base> --token <tok>（或 --from-env；--list-domains 看九域）",
    );
  }
  const profile = getDomainProfile(domainArg);
  if (!profile) {
    return undetermined(`未知 domain「${domainArg}」；可用：${DOMAIN_PROFILES.map((p) => p.id).join(", ")}`);
  }
  const base = opt("api", "CONTINUOUS_WORK_API");
  const token = opt("token", "CONTINUOUS_WORK_TOKEN");
  const fleetId = opt("fleet", "CONTINUOUS_WORK_FLEET");
  if (!base || !token || !fleetId) {
    return undetermined("缺 --api / --token / --fleet（或 --from-env + CONTINUOUS_WORK_API/TOKEN/FLEET）");
  }
  const kindsRaw = opt("artifact-kinds", "CONTINUOUS_WORK_ARTIFACT_KINDS");
  const artifactKinds = kindsRaw
    ? kindsRaw.split(",").map((s) => s.trim()).filter(Boolean)
    : [...profile.artifactKinds];
  const summaryPrefix = opt("summary-prefix", "CONTINUOUS_WORK_SUMMARY_PREFIX") ?? profile.summaryPrefix;
  const effectiveProfile = { ...profile, artifactKinds, summaryPrefix };
  const windowStartMs = Date.now() - Number(arg("window-hours", "26")) * 3600 * 1000;
  const fleetPath = `/api/fleets/${encodeURIComponent(fleetId)}`;

  // 读面 1：舰队与成员（GET /api/fleets/:id）
  let fleetView;
  try {
    fleetView = await getJson(base, fleetPath, token);
  } catch (e) {
    const c = classifyFetchError(e, `舰队读面不可达（GET ${fleetPath}）`);
    if (c.exit === EXIT_FAIL) {
      console.error(`EXIT=1 FAIL：${c.message}`);
      return EXIT_FAIL;
    }
    return undetermined(c.message);
  }
  const members = Array.isArray(fleetView?.members) ? fleetView.members : [];
  const inst = judgeInstantiated({ fleetView });
  if (!inst.ok) {
    for (const p of inst.problems) console.log(`✗ ⓪实例化 — ${p}`);
    console.log("FAIL 未实例化 / 未点火");
    return EXIT_FAIL;
  }

  // 读面 2：各产出岗报数（GET /api/fleets/:id/members/:mid/reports）
  const reportsByMember = {};
  const slotsByMember = {};
  const wanted = new Map();
  for (const post of effectiveProfile.producers) {
    const m = findPostMember(members, post);
    if (m) wanted.set(m.id, m);
  }
  for (const m of wanted.values()) {
    slotsByMember[m.id] = m.kpiSlots ?? [];
    const reportsPath = `${fleetPath}/members/${encodeURIComponent(m.id)}/reports?limit=50`;
    try {
      const page = await getJson(base, reportsPath, token);
      reportsByMember[m.id] = Array.isArray(page?.reports) ? page.reports : [];
    } catch (e) {
      return undetermined(`成员 ${m.ref ?? m.title ?? m.id} 的报数读面不可达（GET ${reportsPath}：${describeErr(e)}）`);
    }
  }

  // 读面 3：decisions（GET /api/fleets/:id/decisions?state=all）
  let decisions;
  try {
    const payload = await getJson(base, `${fleetPath}/decisions?state=all`, token);
    decisions = Array.isArray(payload?.decisions) ? payload.decisions : [];
  } catch (e) {
    return undetermined(`decisions 读面不可达（${describeErr(e)}）`);
  }

  // 读面 4：wire-build 产物（--artifacts 注入 或 wire-build MCP wire_artifact_list）
  let artifacts;
  const artifactsSource = opt("artifacts", "CONTINUOUS_WORK_ARTIFACTS");
  try {
    if (artifactsSource) {
      artifacts = await loadArtifacts(artifactsSource, fleetId, token);
    } else {
      const wireUrl = process.env.WIRE_MCP_URL || "https://mcp.finddatatech.cloud/wire-build-mcp/mcp";
      const wireToken = arg("wire-token", process.env.WIRE_MCP_TOKEN || token);
      artifacts = await fetchWireArtifacts({ url: wireUrl, token: wireToken, fleetId });
    }
  } catch (e) {
    return undetermined(`wire-build 产物读面不可达（${describeErr(e)}）`);
  }

  const verdict = judgeAll({
    profile: effectiveProfile,
    fleetId,
    members,
    reportsByMember,
    slotsByMember,
    windowStartMs,
    artifacts,
    decisions,
    fleetView,
  });
  for (const [name, j] of verdict.results) {
    console.log(`${j.ok ? "✓" : "✗"} ${name}${j.observed ? ` [${j.observed}]` : ""}${j.ok ? "" : ` — ${j.problems.join("；")}`}`);
  }
  if (process.argv.includes("--json")) {
    console.log(
      JSON.stringify({
        domain: effectiveProfile.id,
        fleetId,
        ok: verdict.ok,
        results: Object.fromEntries(verdict.results.map(([n, j]) => [n, j])),
      }),
    );
  }
  console.log(verdict.ok ? "PASS" : `FAIL ${verdict.failed}/${verdict.results.length}`);
  return exitCodeForVerdict(verdict);
}

// ── selftest：判据层的红/绿自证（不触网、不依赖平台；真形状夹具）──────────────

function greenFixture(profile, now) {
  const windowStartMs = now - 3600_000;
  const members = [];
  const reportsByMember = {};
  const slotsByMember = {};
  const latestMetrics = {};
  profile.producers.forEach((post, i) => {
    const memberId = `m_${profile.id}_${i}`;
    const slots = post.slots ?? [];
    members.push({
      id: memberId,
      ref: post.ref,
      title: post.title,
      status: "on_duty",
      kpiSlots: slots.map((key) => ({ key })),
    });
    const metrics = {};
    slots.forEach((slot, j) => {
      const value = j + 1;
      metrics[slot] = { value };
      latestMetrics[slot] = value;
    });
    reportsByMember[memberId] = [
      { id: `r_${memberId}`, at: new Date(now - 60_000).toISOString(), metrics },
    ];
    slotsByMember[memberId] = slots.map((key) => ({ key }));
  });
  const fleetId = `fleet_${profile.id}`;
  const firstPost = profile.producers[0].ref;
  const artifacts = profile.artifactKinds.map((kind, i) => ({
    id: `art_${profile.id}_${i}`,
    kind: "doc",
    title: `${kind} · ${profile.id}`,
    status: "draft",
    source_ref: { fleet: fleetId, post: firstPost, turn: `turn_${i}` },
    status_history: [{ status: "draft" }],
  }));
  const summaryBody = Object.entries(latestMetrics).map(([k, v]) => `${k} ${v}`).join("；");
  artifacts.push({
    id: `summary_${profile.id}`,
    kind: "doc",
    title: `${profile.summaryPrefix} · ${profile.id}`,
    status: "draft",
    body: summaryBody,
    source_ref: { fleet: fleetId, post: firstPost, turn: "turn_summary" },
    status_history: [{ status: "draft" }],
  });
  const decisions = [{ id: `d_${profile.id}`, state: "open", fleetId }];
  return { windowStartMs, members, reportsByMember, slotsByMember, artifacts, decisions, fleetId };
}

export function selftest() {
  const checks = [];
  const check = (name, ok, detail = "") => {
    checks.push({ name, ok: Boolean(ok) });
    console.log(`${ok ? "✓" : "✗"} ${name}${!ok && detail ? ` — ${detail}` : ""}`);
  };
  const now = Date.now();
  const expectedDomainIds = [
    "software-dev",
    "erp",
    "ecommerce",
    "investment-research",
    "video-creation",
    "legal",
    "industry-monitoring",
    "education",
    "commitment-market",
  ];

  // ① 九域映射完整性（spec: 九大领域持续工作覆盖）
  check(
    "九域映射覆盖 spec 九域",
    DOMAIN_PROFILES.length === 9 && expectedDomainIds.every((id) => DOMAIN_PROFILES.some((p) => p.id === id)),
    DOMAIN_PROFILES.map((p) => p.id).join(","),
  );
  check(
    "九域 id 唯一且每域有 pack / 产出岗 / 三类产物 / 汇总前缀 / 槽位",
    new Set(DOMAIN_PROFILES.map((p) => p.id)).size === 9 &&
      DOMAIN_PROFILES.every(
        (p) =>
          p.label &&
          p.pack &&
          p.producers.length >= 1 &&
          p.artifactKinds.length === 3 &&
          p.summaryPrefix &&
          p.producers.every((pr) => pr.ref && pr.title && Array.isArray(pr.slots) && pr.slots.length > 0),
      ),
  );
  check("领域映射可按 id 与中文名查找；未知域返回 null", getDomainProfile("erp")?.label === "ERP" && getDomainProfile("法律")?.id === "legal" && getDomainProfile("nope") === null);

  // ② 九域各自全绿（四判据）
  for (const profile of DOMAIN_PROFILES) {
    const f = greenFixture(profile, now);
    const v = judgeAll({ profile, ...f });
    check(
      `九域绿：${profile.label}（${profile.id}）四判据全绿 EXIT=0`,
      v.ok && v.results.length === 4 && exitCodeForVerdict(v) === EXIT_PASS,
      JSON.stringify(v.results.map(([n, j]) => [n, j.problems])),
    );
  }

  // ③ 负例：每域暂停一岗必红，点名该岗与缺失槽位（spec: 暂停一岗必判红）
  for (const profile of DOMAIN_PROFILES) {
    const f = greenFixture(profile, now);
    const pausedPost = profile.producers[0];
    const pausedMember = findPostMember(f.members, pausedPost);
    pausedMember.status = "paused";
    const v = judgeAll({ profile, ...f });
    const r1 = v.results.find(([n]) => n === "①报数")?.[1];
    const namedPost = (r1?.problems ?? []).some((p) => p.includes(pausedPost.ref));
    const namedSlot = (pausedPost.slots ?? []).some((s) => (r1?.problems ?? []).some((p) => p.includes(s)));
    check(
      `负例暂停一岗必红：${profile.label} 点名 ${pausedPost.ref} 与缺失槽位`,
      !v.ok && v.failed === 1 && exitCodeForVerdict(v) === EXIT_FAIL && namedPost && namedSlot,
      JSON.stringify(r1?.problems ?? []),
    );
  }

  // ④ 判据①细节（用真实形状）
  const p0 = DOMAIN_PROFILES[0];
  {
    // cadence.enabled=false（server deriveMemberStatus 的另一个暂停层）也必红
    const f = greenFixture(p0, now);
    const m = findPostMember(f.members, p0.producers[1]);
    m.cadence = { cron: "0 9 * * *", tz: "Asia/Shanghai", enabled: false };
    const j = judgeReports({ profile: p0, members: f.members, reportsByMember: f.reportsByMember, slotsByMember: f.slotsByMember, windowStartMs: f.windowStartMs });
    check("① cadence.enabled=false 必红且点名该岗", !j.ok && j.problems.some((p) => p.includes(p0.producers[1].ref) && p.includes("已暂停")));
  }
  {
    // 缺岗必红
    const f = greenFixture(p0, now);
    const missing = f.members.filter((m) => m.ref !== p0.producers[0].ref);
    const j = judgeReports({ profile: p0, members: missing, reportsByMember: f.reportsByMember, slotsByMember: f.slotsByMember, windowStartMs: f.windowStartMs });
    check("① 缺岗必红且点名该岗", !j.ok && j.problems.some((p) => p.includes(`缺岗 ${p0.producers[0].ref}`)));
  }
  {
    // 无报数必红
    const f = greenFixture(p0, now);
    const m = findPostMember(f.members, p0.producers[0]);
    const j = judgeReports({ profile: p0, members: f.members, reportsByMember: { ...f.reportsByMember, [m.id]: [] }, slotsByMember: f.slotsByMember, windowStartMs: f.windowStartMs });
    check("① 无报数必红且点名该岗", !j.ok && j.problems.some((p) => p.includes(p0.producers[0].ref) && p.includes("无报数")));
  }
  {
    // 窗口外旧报数不算（ISO 时间与 epoch ms 两种真形态）
    const f = greenFixture(p0, now);
    const m = findPostMember(f.members, p0.producers[0]);
    const old = { id: "old", at: new Date(now - 48 * 3600_000).toISOString(), metrics: { changes_proposed: { value: 2 }, strict_passed: { value: 1 }, external_evidence_cited: { value: 1 } } };
    const j = judgeReports({ profile: p0, members: f.members, reportsByMember: { ...f.reportsByMember, [m.id]: [old] }, slotsByMember: f.slotsByMember, windowStartMs: f.windowStartMs });
    check("① 窗口外旧报数必红", !j.ok && j.problems.some((p) => p.includes(p0.producers[0].ref)));
  }
  {
    // KPI=0 必红点名槽位
    const f = greenFixture(p0, now);
    const m = findPostMember(f.members, p0.producers[0]);
    const zero = { id: "z", at: new Date(now - 60_000).toISOString(), metrics: { changes_proposed: { value: 0 }, strict_passed: { value: 1 }, external_evidence_cited: { value: 1 } } };
    const j = judgeReports({ profile: p0, members: f.members, reportsByMember: { ...f.reportsByMember, [m.id]: [zero] }, slotsByMember: f.slotsByMember, windowStartMs: f.windowStartMs });
    check("① KPI=0 必红且点名槽位", !j.ok && j.problems.some((p) => p.includes("changes_proposed")));
  }
  check("① 非数值槽位（branch 名称）视为已报，不算零", metricIsSatisfied({ value: "drive/x" }).ok && metricIsSatisfied({ value: 0 }).ok === false && metricIsSatisfied({ value: "0" }).ok === false);

  // ⑤ 判据②产物
  {
    const kinds = p0.artifactKinds;
    const f = greenFixture(p0, now);
    check("② 三类产物 draft + 对象 source_ref 全绿", judgeArtifacts({ artifacts: f.artifacts, fleetId: f.fleetId, kinds }).ok);
    const strRef = f.artifacts.map((a) => ({ ...a, source_ref: `fleet=${f.fleetId};post=${p0.producers[0].ref};title=日报位` }));
    check("② 串式 source_ref 全绿", judgeArtifacts({ artifacts: strRef, fleetId: f.fleetId, kinds }).ok);
    const missingKind = judgeArtifacts({ artifacts: f.artifacts.filter((a) => !String(a.title).startsWith(kinds[2])), fleetId: f.fleetId, kinds });
    check("② 缺一类产物必红且点名", !missingKind.ok && missingKind.problems.some((p) => p.includes(kinds[2])));
    const published = judgeArtifacts({ artifacts: [...f.artifacts, { id: "pub", kind: "doc", title: `${kinds[0]} · 追加`, status: "published", source_ref: { fleet: f.fleetId, post: p0.producers[0].ref, turn: "t" }, status_history: [{ status: "published" }] }], fleetId: f.fleetId, kinds });
    check("② published 必红", !published.ok && published.problems.some((p) => p.includes("published")));
    const noDraft = judgeArtifacts({ artifacts: f.artifacts.map((a) => (String(a.title).startsWith(kinds[1]) ? { ...a, status: "saved", status_history: [{ status: "saved" }] } : a)), fleetId: f.fleetId, kinds });
    check("② 缺 draft 状态证据必红", !noDraft.ok && noDraft.problems.some((p) => p.includes("draft")));
    const incomplete = judgeArtifacts({ artifacts: f.artifacts.map((a) => (String(a.title).startsWith(kinds[1]) ? { ...a, source_ref: { fleet: f.fleetId, post: p0.producers[0].ref } } : a)), fleetId: f.fleetId, kinds });
    check("② source_ref 三元组不完整必红", !incomplete.ok && incomplete.problems.some((p) => p.includes("source_ref")));
    const otherFleet = judgeArtifacts({ artifacts: f.artifacts.map((a) => ({ ...a, source_ref: { fleet: "other", post: "p", turn: "t" } })), fleetId: f.fleetId, kinds });
    check("② 他队产物不冒充本队", !otherFleet.ok);
  }

  // ⑥ 判据③汇总数字
  {
    const f = greenFixture(p0, now);
    const summary = findSummaryArtifact(f.artifacts, f.fleetId, p0.summaryPrefix);
    const latest = collectLatestMetrics(p0, f.members, f.reportsByMember);
    check("③ 汇总页存在且数字一致绿", judgeSummaryNumbers({ summaryArtifact: summary, latestMetricsBySlot: latest }).ok && Object.keys(latest).length > 0);
    check("③ 汇总页缺失必红", !judgeSummaryNumbers({ summaryArtifact: null, latestMetricsBySlot: { changes_proposed: 2 } }).ok);
    check("③ 数字不一致必红", !judgeSummaryNumbers({ summaryArtifact: { body: "changes_proposed 5" }, latestMetricsBySlot: { changes_proposed: 2 } }).ok);
    check("③ 数字边界 20≠2 必红", !judgeSummaryNumbers({ summaryArtifact: { body: "changes_proposed 20" }, latestMetricsBySlot: { changes_proposed: 2 } }).ok);
    check("③ 无可核对数字必红（不空绿）", !judgeSummaryNumbers({ summaryArtifact: { body: "空" }, latestMetricsBySlot: {} }).ok);
  }

  // ⑦ 判据④decisions（真实字段是 state，兼容 status）
  check("④ 有待拍板项绿", judgeDecisions({ decisions: [{ state: "open" }, { state: "approved" }], fleetId: "f" }).ok);
  check("④ 无待拍板项红", !judgeDecisions({ decisions: [{ state: "approved" }, { state: "rejected" }], fleetId: "f" }).ok);
  check("④ 他队 decision 不算", !judgeDecisions({ decisions: [{ state: "open", fleetId: "other" }], fleetId: "f" }).ok);

  // ⑧ 模板未点火不算持续工作（spec: 模板未点火不算持续工作）
  {
    const f = greenFixture(p0, now);
    const emptyView = { fleet: { id: f.fleetId }, members: [] };
    const inst = judgeInstantiated({ fleetView: emptyView });
    check("⑧ 模板未点火（无成员岗位）判红点名未实例化 / 未点火", !inst.ok && inst.problems.some((p) => p.includes("未实例化") && p.includes("未点火")));
    const v = judgeAll({ profile: p0, fleetId: f.fleetId, members: [], reportsByMember: {}, slotsByMember: {}, windowStartMs: f.windowStartMs, artifacts: [], decisions: [], fleetView: emptyView });
    check("⑧ 未实例化整判 EXIT=1（不退 0）", !v.ok && exitCodeForVerdict(v) === EXIT_FAIL && v.results[0][0].includes("实例化"));
    const okView = judgeInstantiated({ fleetView: { fleet: { id: f.fleetId }, members: f.members } });
    check("⑧ 有成员岗位的实例通过实例化闸", okView.ok);
  }

  // ⑨ 基础设施不可达判不出（EXIT=2；404=未实例化 EXIT=1）
  {
    const c401 = classifyHttpFailure(401, "GET /api/fleets/x");
    check("⑨ HTTP 401 鉴权失败 → EXIT=2 且打印真实状态", c401.exit === EXIT_UNDETERMINED && c401.message.includes("401") && c401.message.includes("鉴权失败"));
    const c403 = classifyHttpFailure(403, "GET /api/fleets/x");
    check("⑨ HTTP 403 鉴权失败 → EXIT=2", c403.exit === EXIT_UNDETERMINED && c403.message.includes("403"));
    const c500 = classifyHttpFailure(500, "GET /api/fleets/x");
    check("⑨ HTTP 500 读面不可达 → EXIT=2", c500.exit === EXIT_UNDETERMINED && c500.message.includes("500"));
    const c404 = classifyHttpFailure(404, "GET /api/fleets/x");
    check("⑨ HTTP 404 fleet 不存在 → EXIT=1 点名未实例化 / 未点火", c404.exit === EXIT_FAIL && c404.message.includes("404") && c404.message.includes("未实例化"));
    const net = classifyFetchError(new TypeError("fetch failed"), "GET /api/fleets/x");
    check("⑨ 网络不可达 → EXIT=2（不写 PASS）", net.exit === EXIT_UNDETERMINED && net.message.includes("不可达"));
    const httpErr = Object.assign(new Error("boom"), { status: 503 });
    check("⑨ 带 status 的读面错误 → EXIT=2 并带真实状态", classifyFetchError(httpErr, "读面").exit === EXIT_UNDETERMINED && classifyFetchError(httpErr, "读面").message.includes("503"));
  }

  // ⑩ 汇总全绿 / 全红（沿用 morning-brief 口径）
  {
    const f = greenFixture(p0, now);
    const all = judgeAll({ profile: p0, ...f });
    check("汇总 四类全绿 EXIT=0", all.ok && all.failed === 0 && exitCodeForVerdict(all) === EXIT_PASS);
    const paused = greenFixture(p0, now);
    findPostMember(paused.members, p0.producers[0]).status = "paused";
    paused.decisions = [];
    const allRed = judgeAll({ profile: p0, ...paused });
    check("汇总 暂停一岗 + 无 decision 必红且 failed=2", !allRed.ok && allRed.failed === 2 && exitCodeForVerdict(allRed) === EXIT_FAIL);
  }

  const failed = checks.filter((c) => !c.ok);
  console.log(failed.length === 0 ? `\nSELFTEST PASS (${checks.length}/${checks.length})` : `\nSELFTEST FAIL (${checks.length - failed.length}/${checks.length})`);
  return failed.length === 0 ? EXIT_PASS : EXIT_FAIL;
}

function listDomains() {
  console.log("domain | label | pack | producers | artifactKinds | summaryPrefix | provisional");
  console.log("---|---|---|---|---|---|---");
  for (const p of DOMAIN_PROFILES) {
    const producers = p.producers.map((x) => `${x.ref}(${x.title}):${x.slots.join(",")}`).join(" ; ");
    console.log(
      `${p.id} | ${p.label} | ${p.pack} | ${producers} | ${p.artifactKinds.join("/")} | ${p.summaryPrefix} | ${p.provisional ? "yes" : "no"}`,
    );
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  if (process.argv.includes("--selftest")) {
    console.log("EXIT=2 口径：API 不可达 / 鉴权失败 / 读面缺失时打印真实状态并返回 2（判不出≠通过）");
    process.exit(selftest());
  }
  if (process.argv.includes("--list-domains")) {
    listDomains();
    process.exit(0);
  }
  process.exit(await runReal());
}