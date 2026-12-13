import { HARNESSES } from "../../lib/harness-catalog.js";

// Catalog id ↔ the friendly names tide lanes/configs speak.
const ID_ALIASES = Object.freeze({ claude: "claude-code", acp: "claude-code" });
const canonical = (h) => ID_ALIASES[h] ?? h;
/** Friendly name → catalog id ("claude" → "claude-code"). Plans/configs speak
 * both; validation must judge ONE spelling or a rename becomes a false red. */
export const canonicalHarness = canonical;

/**
 * KNOWN_HARNESS_MODELS — 每个 harness 实测可用、且「大概率强」的模型 slug 表
 * （2026-12-13 探测；user 的「smart 模型」即各家的高能力档）。
 *
 * 为什么需要它：harness 换名后 model 不跟着换 = ACP 「--model 参数非法」1 秒死
 * （12-13 已两次实证：fable 发给 doubao、person-* 旧 id 发给新版 doubao）。岗位
 * 偏好允许「跑 A 家、模型写 B 家」，加载时按本表回退到目标家自己的高档模型。
 *
 * 模型值是 PROBE 出来的（codex debug models / claude-acp 别名 / doubao 显示名），
 * 不是从 catalog 派生的——catalog 只声明 harness 的形状，不声明模型目录。但
 * harness 的「存在」从 catalog 派生，所以装了一个 ACP harness 就自动可声明，
 * 不会因为这张表没跟上而拒掉合法声明。
 */
export const KNOWN_HARNESS_MODELS = Object.freeze({
  codex: Object.freeze({ priority: Object.freeze(["smart", "deepseek-flash", "glm-flash"]) }),
  "claude-code": Object.freeze({ priority: Object.freeze(["fable", "opus", "sonnet", "haiku"]) }),
  doubao: Object.freeze({ priority: Object.freeze(["DeepSeek V4.1 Flash", "豆包 2.1 Lite"]) }),
  dsh: Object.freeze({ priority: Object.freeze([]) }),
});

/** 目录里所有 adapter=acp 的 harness 都可声明（不看本机是否装了入口——装是运行时的事）。 */
export const KNOWN_HARNESSES = Object.freeze([
  ...new Set([
    ...HARNESSES.filter((h) => h.execute?.adapter === "acp").map((h) => h.id),
    ...Object.keys(KNOWN_HARNESS_MODELS).map(canonical),
  ]),
]);

/** 该 harness 的 smart 档模型；未知 harness / 无模型表 → null。 */
export function smartModelOf(harness) {
  const row = KNOWN_HARNESS_MODELS[canonical(harness)];
  return row?.priority?.[0] ?? null;
}

/** 该 harness 是否认识这个模型（大小写不敏感，doubao 显示名含空格）。 */
export function harnessKnowsModel(harness, model) {
  const row = KNOWN_HARNESS_MODELS[canonical(harness)];
  if (!row || typeof model !== "string" || !model.trim()) return false;
  const m = model.trim().toLowerCase();
  return row.priority.some((x) => x.toLowerCase() === m);
}
