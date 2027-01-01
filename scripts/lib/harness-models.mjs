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
  // 2026-12-23 巡检：上游网关 192.168.1.3:32080 的 `smart`/`deepseek-flash` 别名
  // 返回 502/503（codex-acp 回合空响应 → facet: ACP Internal error），
  // `deepseek-v4.1-flash` 实测 200；把可用的实名档放在首位供 smartModelOf 兜底。
  codex: Object.freeze({ priority: Object.freeze(["deepseek-v4.1-flash", "smart", "deepseek-flash", "glm-flash"]) }),
  "claude-code": Object.freeze({ priority: Object.freeze(["fable", "opus", "sonnet", "haiku"]) }),
  doubao: Object.freeze({ priority: Object.freeze(["DeepSeek V4.1 Flash", "豆包 2.1 Lite"]) }),
  // tide 通道正名（tide-harness-doubao-cdp）：doubao-cdp = 桌面端 CDP 桥通道（与
  // doubao 同一账号/同一模型面）——进 KNOWN_HARNESSES 后 tasks.yaml/rolePrefs 可声明。
  "doubao-cdp": Object.freeze({ priority: Object.freeze(["DeepSeek V4.1 Flash", "豆包 2.1 Lite"]) }),
  // tide-harness-three-lane-routing（2026-12-20）：三车道拆分——doubao-acp = 官方 ACP CLI
  // （同豆包模型面）；claude-acp = Claude Code ACP（同 claude-code 模型面）。
  "doubao-acp": Object.freeze({ priority: Object.freeze(["DeepSeek V4.1 Flash", "豆包 2.1 Lite"]) }),
  "codex-acp": Object.freeze({ priority: Object.freeze(["deepseek-v4.1-flash", "smart", "deepseek-flash", "glm-flash"]) }),
  "claude-acp": Object.freeze({ priority: Object.freeze(["fable", "opus", "sonnet", "haiku"]) }),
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

/**
 * 该 harness 是否接受这个模型（大小写不敏感，doubao 显示名含空格）。
 *
 * 三态（2026-12-13 事故后的口径）：
 *   · 有模型表 → 只认表内值（跨家族 fable@doubao 拒收，1 秒死的形态）；
 *   · 无模型表但 harness 在 catalog 里（例如新装的 gemini-cli）→ ACCEPT：本表
 *     是「实测过的档位提示」，不是 catalog 的模型目录；新 harness 的模型由
 *     它自己校验。否则「装个新 harness 就能用」会先被我们误拒在这里；
 *   · harness 不在 catalog → 不认识，拒。
 */
export function harnessKnowsModel(harness, model) {
  if (typeof model !== "string" || !model.trim()) return false;
  const row = KNOWN_HARNESS_MODELS[canonical(harness)];
  if (!row) return KNOWN_HARNESSES.includes(canonical(harness));
  const m = model.trim().toLowerCase();
  return row.priority.some((x) => x.toLowerCase() === m);
}
