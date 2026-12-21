// ── Harness availability / credential probe（纯读取，无副作用）──────────────
//
// push 轮级 (`tide-drive.harnessForRound`) 与 pull 槽位 (`tide-slot-worker
// .harnessForSpawn`) 都需要回答同一个问题：某个 priority harness 现在能不能
// 被选作备胎。以前 drive 只传 `{ claude: ... }`，codex-acp 永远缺 creds；
// 这里统一口径，避免再漏通道。
//
// 判定：
//   · doubao-cdp / doubao-acp：本机主力通道，始终视为可选（真失败由 admit /
//     facet 回合报错，不在这里前置拦截）。
//   · codex-acp：`codex-acp` 在 PATH 上，且有 ~/.codex/config.toml 或
//     auth.json 或环境里有 codex 凭据文件/变量。
//   · claude-acp：`claude-agent-acp`/`claude` 在 PATH 上（若传入 PATH 可探测），
//     且 settings.json 或 env 有 ANTHROPIC_BASE_URL + token/key。
//   · 未知 harness：返回 true（别把自定义通道挡死在选路层）。
import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { canonicalHarnessName } from "./harness-alias.js";

function onPath(command, env = process.env) {
  const raw = String(env.PATH ?? "");
  for (const dir of raw.split(path.delimiter)) {
    if (!dir) continue;
    try { if (existsSync(path.join(dir, command))) return true; } catch { /* ignore */ }
  }
  return false;
}

export function claudeCredentialsVisible({ env = process.env, home = os.homedir() } = {}) {
  try {
    const settings = JSON.parse(readFileSync(path.join(home, ".claude", "settings.json"), "utf8"));
    const e = settings?.env ?? {};
    if (e.ANTHROPIC_BASE_URL && (e.ANTHROPIC_AUTH_TOKEN || e.ANTHROPIC_API_KEY)) return true;
  } catch { /* fall through to env */ }
  return Boolean(env.ANTHROPIC_BASE_URL && (env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY));
}

export function codexCredentialsVisible({ env = process.env, home = os.homedir() } = {}) {
  const codexRoot = path.join(env.CODEX_HOME || path.join(home, ".codex"));
  const configVisible = existsSync(path.join(codexRoot, "config.toml"));
  const authVisible = existsSync(path.join(codexRoot, "auth.json")) || existsSync(path.join(codexRoot, ".env"));
  const envVisible = Boolean(env.OPENAI_API_KEY || env.CODEX_API_KEY || env.CC_LOCAL_API_KEY);
  const binary = onPath(env.CODEX_ACP_BIN || "codex-acp", env) || Boolean(env.CODEX_ACP_BIN && existsSync(env.CODEX_ACP_BIN));
  return binary && (configVisible || authVisible || envVisible);
}

export function harnessAvailable(name, { env = process.env, home = os.homedir() } = {}) {
  const n = canonicalHarnessName(name);
  if (n === "doubao-cdp" || n === "doubao-acp" || n === "doubao") return true;
  if (n === "codex-acp" || n === "codex") return codexCredentialsVisible({ env, home });
  if (n === "claude-acp" || n === "claude") {
    const binary = onPath("claude-agent-acp", env) || onPath("claude", env) || Boolean(env.CLAUDE_CODE_EXECUTABLE && existsSync(env.CLAUDE_CODE_EXECUTABLE));
    return binary && claudeCredentialsVisible({ env, home });
  }
  return true;
}

/** Build `{rawName: boolean}` for pickHarnessForWindow / roundHarnessChoice. */
export function harnessCredsMap(names = [], opts = {}) {
  const out = {};
  for (const raw of Array.isArray(names) ? names : []) {
    if (typeof raw !== "string" || !raw.trim()) continue;
    const name = raw.trim();
    out[name] = harnessAvailable(name, opts);
  }
  return out;
}