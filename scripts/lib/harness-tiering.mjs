/**
 * tierHarnessForCard — pure harness-tiering selector (add-harness-tiering D1).
 *
 * declared wins unconditionally; otherwise a card is "big" when
 * acceptance.length >= 3 or files.length >= 4 → claude (40min deadline, no
 * hourly cap); small → doubao (20min, ≤30/h).
 *
 * No IO, no process state — zero-side-effect for node --test coverage.
 */
export function tierHarnessForCard({ acceptance, files, declared }) {
  if (typeof declared === "string" && declared.trim()) {
    return { harness: declared.trim(), via: "declared" };
  }
  const acc = Array.isArray(acceptance) ? acceptance.length : 0;
  const f = Array.isArray(files) ? files.length : 0;
  if (acc >= 3 || f >= 4) return { harness: "claude", via: "tiered" };
  return { harness: "doubao", via: "tiered" };
}

/**
 * Turn deadline per生效 harness (add-harness-tiering D4): claude 40min, doubao
 * 20min. Two call sites used to hand-roll this map — the pool/admit path read
 * the RUN-level harness for the deadline while the accounting row read the
 * CARD-level one, so a tiered claude card died on doubao's 20min clock (spec
 * Requirement「预算归因与回合死线跟随卡生效 harness」).
 */
export const TURN_DEADLINE_MS = { claude: 40 * 60 * 1000, doubao: 20 * 60 * 1000 };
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
 */
export function turnDeadlineMsFor(harness, explicitMs) {
  // 12-15 用户点问（豆包 ACP 高峰排队）：峰时模型侧排队 10-15min 吃掉回合
  // 预算 → 到点被砍 → burn → 换轮再排——实测 doubao turn_timeout 卡墙钟
  // 平均 25.9min（死线 20min + 开销）。TIDE_TURN_DEADLINE_MS_DOUBAO /
  // _CLAUDE 覆盖配置死线（正数才生效），忙时运维抬高一档即可。
  const envOverride = Number(process.env[`TIDE_TURN_DEADLINE_MS_${String(harness ?? "").toUpperCase()}`]);
  const fallback = Number.isFinite(envOverride) && envOverride > 0
    ? envOverride
    : (TURN_DEADLINE_MS[harness] ?? DEFAULT_TURN_MS);
  const n = Number(explicitMs);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}