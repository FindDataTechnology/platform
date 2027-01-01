// ── doubao ACP 额度耗尽后的同会话续跑（tide-quota-auto-continue）────────────
//
// 豆包 ACP 在免费额度用完时常常不是进程错误：它把「本月额度已用完…」当作普通
// assistant 文本以 end_turn 收尾（也有 provider 会用 quota/rate_limited 等
// stopReason）。用户实测：在同一个 ACP 会话里再发一句「继续」就能接着做。
// 这里只做纯判定与配置读取，实际的同会话 `--resume <sid> --prompt 继续` 由
// scripts/tide-run-backlog.mjs 的 facet-chat runner 执行。

export const QUOTA_CONTINUE_PROMPT = "继续";

const QUOTA_STOP_REASONS = new Set([
  "quota_exhausted",
  "quota_exceeded",
  "rate_limited",
  "usage_limit",
  "resource_exhausted",
  "429",
]);

// 与 packages/facet-kernel/src/work.js 的额度提示模式保持同一语义；文本判定
// 只扫短文本，避免把长篇技术回答里顺带提到的 quota 误判成额度耗尽。
const QUOTA_NOTICE_PATTERNS = [
  /(?:今日|本月|当前|您的|免费)?(?:额度|配额|用量|余额)(?:已经?|已)?(?:用完|耗尽|不足|超限|达到上限)/,
  /(?:额度|配额).{0,12}(?:用完|耗尽|不足|超限)/,
  /(?:quota|usage limit|credit(?:s)?)[^\n]{0,32}(?:exceeded|exhausted|reached|used up)/i,
  /out of (?:credits?|quota)/i,
  /\b429 too many requests\b/i,
  /rate[ _-]?limit[^\n]{0,24}(?:exceeded|reached)/i,
  /resource[ _-]?exhausted/i,
  /\b710022004\b/,
  /(?:total_quota_limit|answer_quota_limit)/i,
];

// Doubao quota pages arrive as a single long query URL, sometimes URL-encoded
// (`trigger_scene%22%3A%22total_quota_limit`). Decode them before matching and
// allow an error-URL-shaped result past the short-text guard used for normal
// assistant prose.
function decodeQuotaText(raw) {
  let text = raw;
  for (let i = 0; i < 2 && /%[0-9a-f]{2}/i.test(text); i += 1) {
    try {
      const next = decodeURIComponent(text);
      if (next === text) break;
      text = next;
    } catch {
      break;
    }
  }
  return text;
}

function isQuotaErrorUrl(raw) {
  if (raw.length > 12000) return false;
  return /^https?:\/\//i.test(raw) || raw.includes("trigger_scene=") || raw.includes("enter_method=");
}

function firstQuotaMatch(text, maxLen = 1200) {
  const raw = String(text ?? "").trim();
  if (!raw) return null;
  const errorUrl = isQuotaErrorUrl(raw);
  if (!errorUrl && raw.length > maxLen) return null;
  const scan = decodeQuotaText(errorUrl ? raw : raw.slice(0, maxLen));
  for (const re of QUOTA_NOTICE_PATTERNS) {
    const m = scan.match(re);
    if (m) return m[0].slice(0, 120);
  }
  return null;
}

/** ACP 回合结果（`facet chat --json` 的最后一行）是否在说额度用完。 */
export function quotaNoticeOf(result = {}) {
  if (!result || typeof result !== "object") return null;
  const stop = String(result.stopReason ?? "").trim().toLowerCase();
  if (stop && QUOTA_STOP_REASONS.has(stop)) return `stopReason=${stop}`;
  const hit = firstQuotaMatch(result.text);
  return hit ? `text=${hit}` : null;
}

/** 失败输出 / stderr 里的额度文本判定（非零退出时的兜底分类）。 */
export function quotaNoticeInText(text, maxLen = 4000) {
  const hit = firstQuotaMatch(text, maxLen);
  return hit ? `text=${hit}` : null;
}

/** 每张卡同会话续跑的次数与间隔；都可用环境变量覆盖，0 表示关闭/不等待。 */
export function quotaContinueConfig(env = {}) {
  const readInt = (value, fallback) => {
    const n = Number.parseInt(String(value ?? ""), 10);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  return {
    // 10 而不是 4：2026-12-31 实测——一张卡里 4 次续跑各跑了几分钟真活，最后才撞上
    // 「本月额度已用完」。续跑是接着干活，不是空转，配额给足才不会把「干到一半的活」
    // 当成回合失败丢掉上下文。
    max: readInt(env.TIDE_QUOTA_CONTINUE_MAX, 10),
    delayMs: readInt(env.TIDE_QUOTA_CONTINUE_DELAY_MS, 5000),
  };
}

/**
 * 额度耗尽后的通道冷却时长。
 *
 * 与 429（限流，5 分钟窗口）不同：额度用完是账号级事实，续跑也越不过去，立刻让泵
 * 重拍只会再白烧一整轮续跑配额。默认 30 分钟——够覆盖「手动充值/换号」的操作周期，
 * 又不像「本月」那样把通道锁死一整天（用户 2026-12-31：额度耗尽后发「继续」仍能
 * 继续做，所以这不是死路，只是需要人介入一次）。
 */
export const QUOTA_EXHAUSTED_COOLDOWN_MS_DEFAULT = 30 * 60 * 1000;

export function quotaExhaustedCooldownMs(env = {}) {
  const n = Number.parseInt(String(env.TIDE_QUOTA_EXHAUSTED_COOLDOWN_MS ?? ""), 10);
  return Number.isFinite(n) && n > 0 ? n : QUOTA_EXHAUSTED_COOLDOWN_MS_DEFAULT;
}