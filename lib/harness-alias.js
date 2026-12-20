/**
 * harness-alias — tide 通道名规范（tide-harness-doubao-cdp 2026-12-20 15:10 /
 * tide-harness-three-lane-routing 2026-12-20 15:5x）。
 *
 * 命名规范：tide 的 harness 通道名 = `<产品>-<接入面>`（小写 kebab），三条车道：
 *   · doubao-cdp   豆包桌面端 CDP 桥通道：`scripts/acp-cdp-bridge.mjs`
 *                  （facet 侧 catalog 名仍是 `doubao`，桥经 FACET_ACP_BIN 注入）—— 大任务主力
 *   · doubao-acp   豆包官方 ACP CLI：`doubao acp serve`（facet catalog 名 `doubao`，不注入桥）—— 小任务主力
 *   · codex-acp    Codex ACP（facet catalog 名 `codex`，二进制 `codex-acp`）—— 兜底（换人阶梯终点）
 *   · claude-acp   Claude Code ACP（facet catalog 名 `claude`）—— 旧兜底通道，保留兼容
 *
 * 旧名是迁移期别名，在解析边界归一（一个通道只落一个桶：限额 / 429 冷却 /
 * 健康读数 / 记账 / 换人阶梯都按规范名分桶）：
 *   doubao → doubao-cdp（改名前 `doubao` 车道 14:35 起跑的已是 CDP 桥）
 *   claude → claude-acp
 *
 * 纯函数、零 IO。
 */

/** 旧名 → 规范名。 */
export const HARNESS_ALIASES = Object.freeze({ doubao: "doubao-cdp", claude: "claude-acp" });

/** tide 通道名 → `facet chat --harness` 用名（facet 只认 catalog harness 名）。 */
export const FACET_HARNESS_OF = Object.freeze({
  "doubao-cdp": "doubao",
  "doubao-acp": "doubao",
  "codex-acp": "codex",
  "claude-acp": "claude",
});

/** tide 通道名归一：旧别名 → 规范名；未知/空/非字符串原样返回（语义不变）。 */
export function canonicalHarnessName(name) {
  if (typeof name !== "string") return name;
  const n = name.trim();
  if (!n) return n;
  return HARNESS_ALIASES[n.toLowerCase()] ?? n;
}

/** 列表逐项归一（保序；丢掉空值）。 */
export function canonicalHarnessList(list) {
  return (Array.isArray(list) ? list : []).map(canonicalHarnessName).filter(Boolean);
}

/** 通道名 → facet chat 的 --harness 值。未知名字原样返回。 */
export function facetHarnessName(name) {
  const n = canonicalHarnessName(name);
  return FACET_HARNESS_OF[n] ?? n;
}

/** 该通道名曾用过的旧名（env 覆盖 / 429 旧键等向后兼容查找用）：
 *  doubao-cdp → ["doubao"]；claude-acp → ["claude"]；doubao-acp → []。 */
export function legacyHarnessNames(name) {
  const n = canonicalHarnessName(name);
  return Object.keys(HARNESS_ALIASES).filter((old) => HARNESS_ALIASES[old] === n);
}
