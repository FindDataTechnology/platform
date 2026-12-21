import { canonicalHarnessName } from "../../lib/harness-alias.js";

/**
 * tierHarnessForCard — pure harness-tiering selector (add-harness-tiering D1；
 * 2026-12-20 tide-harness-three-lane-routing 改去向：大卡 → doubao-cdp（桌面 CDP 桥，
 * 无 429）；小卡 → doubao-acp（官方 ACP CLI）；claude-acp 是换人阶梯终点兜底）。
 *
 * declared wins unconditionally；否则 a card is "big" when
 * acceptance.length >= 3 or files.length >= 4（与 dynamic-deadline.sizeOf 同判据）。
 *
 * No IO, no process state — zero-side-effect for node --test coverage.
 */
export const SIZE_TIER_HARNESS = Object.freeze({ big: "doubao-cdp", small: "doubao-acp" });

/** 体量 → 车道（纯函数；declared 不在此判）。 */
export function tieredHarnessBySize({ acceptance, files } = {}) {
  const acc = Array.isArray(acceptance) ? acceptance.length : 0;
  const f = Array.isArray(files) ? files.length : 0;
  return { harness: acc >= 3 || f >= 4 ? SIZE_TIER_HARNESS.big : SIZE_TIER_HARNESS.small, via: "tiered" };
}

/** 体量判定（不受 declared 影响）：acc>=3 或 files>=4 = 大卡。 */
export function isBigCardTask(task) {
  return tieredHarnessBySize(cardTierInputOf(task)).harness === SIZE_TIER_HARNESS.big;
}

/** 429 降档候选（纯函数）：大卡从 doubao-cdp 掉下来时优先 codex-acp（旧配置含 claude-acp 时兼容）；小卡保持阶梯序。 */
export function choose429FallbackHarness({ current, ladder = [], available = null, big = false } = {}) {
  const list = Array.isArray(ladder) ? ladder : [];
  const ok = Array.isArray(available) ? list.filter((h) => available.includes(h)) : list;
  const cands = ok.filter((h) => typeof h === "string" && h && h !== current);
  if (cands.length === 0) return null;
  if (big && current === SIZE_TIER_HARNESS.big) {
    const preferred = cands.find((h) => h === "codex-acp") ?? cands.find((h) => h === "claude-acp");
    if (preferred) return preferred;
  }
  return cands[0];
}

export const BIG_CARD_FALLBACK_POOL_ID = "big-card-fallback";
export const BIG_CARD_FALLBACK_POOL_DEFAULT = Object.freeze({
  id: BIG_CARD_FALLBACK_POOL_ID,
  members: Object.freeze(["codex-acp", "claude-acp"]),
  maxLive: 8,
});

const positiveFinite = (v) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
};

function hourWindowNearFull(harness, openedInWindow, perHourFor) {
  const cap = positiveFinite(perHourFor?.[harness]);
  if (!cap) return false;
  const opened = Number(openedInWindow?.[harness]) || 0;
  return opened >= (cap > 2 ? cap - 2 : cap);
}

function hourWindowFull(harness, openedInWindow, perHourFor) {
  const cap = positiveFinite(perHourFor?.[harness]);
  if (!cap) return false;
  return (Number(openedInWindow?.[harness]) || 0) >= cap;
}

/**
 * 大卡容量兜底（用户 2026-12-21 裁决）：大卡落 doubao-cdp 且 cdp 小时窗 nearFull
 * 或 live 并发达到 perHarness["doubao-cdp"] 时，溢出到兜底池（默认 codex-acp →
 * claude-acp），池成员合计 live 不超过 pool.maxLive（默认 8）。小卡 / 非 cdp /
 * 未饱和 / 池满 / 无可用候选 → 原样返回（不造半截决策）。
 */
export function applyBigCardCapacityFallback(resolved, {
  big = false,
  snapshot = null,
  perHourFor = {},
  perHarness = {},
  pool = null,
  available = null,
} = {}) {
  const current = resolved?.harness ?? null;
  if (!big || current !== SIZE_TIER_HARNESS.big) return resolved;
  const liveByHarness = snapshot?.liveByHarness ?? {};
  const openedInWindow = snapshot?.openedInWindow ?? {};
  const cdpHourNearFull = hourWindowNearFull(current, openedInWindow, perHourFor);
  const cdpLiveCap = positiveFinite(perHarness?.[current]);
  const cdpLiveFull = cdpLiveCap ? (Number(liveByHarness[current]) || 0) >= cdpLiveCap : false;
  if (!cdpHourNearFull && !cdpLiveFull) return resolved;

  const poolSpec = {
    id: typeof pool?.id === "string" && pool.id.trim() ? pool.id.trim() : BIG_CARD_FALLBACK_POOL_DEFAULT.id,
    members: [...new Set(
      (Array.isArray(pool?.members) && pool.members.length ? pool.members : BIG_CARD_FALLBACK_POOL_DEFAULT.members)
        .map((m) => canonicalHarnessName(m))
        .filter(Boolean),
    )],
    maxLive: positiveFinite(pool?.maxLive) ?? BIG_CARD_FALLBACK_POOL_DEFAULT.maxLive,
  };
  if (poolSpec.members.length === 0) return resolved;
  const poolLive = poolSpec.members.reduce((sum, m) => sum + (Number(liveByHarness[m]) || 0), 0);
  if (poolLive >= poolSpec.maxLive) return resolved;

  const isAvailable = (member) => {
    if (Array.isArray(available)) return available.includes(member);
    if (available && typeof available === "object") return available[member] !== false;
    return true;
  };
  for (const member of poolSpec.members) {
    if (member === current || !isAvailable(member)) continue;
    if (hourWindowFull(member, openedInWindow, perHourFor)) continue;
    const memberLiveCap = positiveFinite(perHarness?.[member]);
    if (memberLiveCap && (Number(liveByHarness[member]) || 0) >= memberLiveCap) continue;
    return {
      ...resolved,
      harness: member,
      capacityFallbackFrom: current,
      capacityFallbackReason: cdpHourNearFull ? "hour-window" : "live-concurrency",
      capacityFallbackPool: { id: poolSpec.id, live: poolLive, maxLive: poolSpec.maxLive },
    };
  }
  return resolved;
}

export function tierHarnessForCard({ acceptance, files, declared }) {
  if (typeof declared === "string" && declared.trim()) {
    return { harness: canonicalHarnessName(declared.trim()), via: "declared" };
  }
  return tieredHarnessBySize({ acceptance, files });
}

/**
 * Turn deadline per生效 harness (add-harness-tiering D4): claude 40min, doubao
 * 20min. Two call sites used to hand-roll this map — the pool/admit path read
 * the RUN-level harness for the deadline while the accounting row read the
 * CARD-level one, so a tiered claude card died on doubao's 20min clock (spec
 * Requirement「预算归因与回合死线跟随卡生效 harness」).
 */
export const TURN_DEADLINE_MS = { claude: 40 * 60 * 1000, "claude-acp": 40 * 60 * 1000, "codex-acp": 40 * 60 * 1000, doubao: 20 * 60 * 1000, "doubao-cdp": 20 * 60 * 1000, "doubao-acp": 20 * 60 * 1000 };
const DEFAULT_TURN_MS = TURN_DEADLINE_MS.doubao;

/**
 * The card→tier inputs, extracted once so the dispatch resolver and its tests
 * read the SAME fields. buildTideTaskCard puts acceptance on card.acceptance
 * (not source.tide); plan cards carry files on source.tide.files.
 */
export function cardTierInputOf(task) {
  const tide = task?.card?.source?.tide ?? {};
  return {
    acceptance: Array.isArray(tide.acceptance) ? tide.acceptance : (task?.card?.acceptance ?? []),
    files: Array.isArray(tide.files) ? tide.files : (task?.fileWhitelist ?? []),
    declared: typeof tide.harness === "string" && tide.harness.trim() ? tide.harness.trim() : null,
  };
}

/**
 * explicitMs (the operator's --turn-deadline-ms) wins when it is a positive
 * finite number; otherwise the fallback follows the harness that will really
 * run the card.
 *
 * Pure: env overrides (`TIDE_TURN_DEADLINE_MS_<HARNESS>`) live in
 * dynamicDeadlineMsFor — the real dispatch clock. Reading process.env here made
 * the unit tests depend on whatever the launch shell exported (tide-launch.sh
 * exports TIDE_TURN_DEADLINE_MS_DOUBAO=2100000), so "doubao gets the 20-minute
 * clock" failed under the runner while passing in a bare shell. The optional
 * `env` argument keeps the override testable without hidden process state.
 */
export function turnDeadlineMsFor(harness, explicitMs, env = null) {
  const envOverride = env && typeof env === "object"
    ? Number(env[`TIDE_TURN_DEADLINE_MS_${String(harness ?? "").toUpperCase()}`])
    : NaN;
  const fallback = Number.isFinite(envOverride) && envOverride > 0
    ? envOverride
    : (TURN_DEADLINE_MS[harness] ?? DEFAULT_TURN_MS);
  const n = Number(explicitMs);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}