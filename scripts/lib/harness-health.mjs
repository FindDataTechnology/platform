// ── harness-health: 通道健康闸门 + 环境级失败归类（2026-12-23 巡检）───────────
// 用户会手动换号：Doubao CDP / ACP 会因风控、额度耗尽或桌面端重启短暂不可用。
// 这些是「环境不可用」而非卡片质量失败：
//   · 探测 Doubao CDP（默认 127.0.0.1:9225/json/version），不可用即写短冷却
//     `harness-429.json`（reason=cdp_unavailable），探测恢复自动清除健康类冷却；
//   · 429 冷却保留 reason=rate_limit，默认 5min（用户换号后不必等 30min）；
//   · 所有冷却读写统一走 canonical 通道名，避免旧别名（doubao/claude）分桶。
// 纯决策函数可 node --test；网络探测仅 refreshDoubaoCDPHealth 做 IO。
import http from "node:http";
import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { homedir } from "node:os";
import { canonicalHarnessName } from "../../lib/harness-alias.js";

/** 默认 429 冷却：5 分钟（原 30min 在用户手动换号后仍长时间不恢复）。 */
export const HARNESS_429_COOLDOWN_MS_DEFAULT = 5 * 60 * 1000;
/** 健康类冷却：2 分钟，且探测恢复后可立即清除。 */
export const HARNESS_HEALTH_COOLDOWN_MS_DEFAULT = 2 * 60 * 1000;
export const DEFAULT_DOUBAO_CDP_URL = "http://127.0.0.1:9225/json/version";
export const HEALTH_COOLDOWN_REASONS = Object.freeze(["cdp_unavailable", "doubao_runtime_unavailable", "env_unavailable"]);

export function defaultHarnessCooldownFile(env = process.env) {
  if (env.TIDE_HARNESS_COOLDOWN_FILE) return env.TIDE_HARNESS_COOLDOWN_FILE;
  return path.join(env.HOME || homedir(), ".facet", "dispatch", "harness-429.json");
}

export function cooldownMsFromEnv(env = process.env) {
  const raw = Number(env.TIDE_HARNESS_429_COOLDOWN_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : HARNESS_429_COOLDOWN_MS_DEFAULT;
}

export function readHarnessCooldownState({ file = defaultHarnessCooldownFile() } = {}) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** 该 canonical harness 的统一冷却条目（合并旧别名，取最晚 until）。 */
export function harnessCooldownInfo(harness, { now = Date.now(), file = defaultHarnessCooldownFile() } = {}) {
  const target = canonicalHarnessName(harness);
  if (!target) return null;
  const state = readHarnessCooldownState({ file });
  let best = null;
  for (const [key, raw] of Object.entries(state)) {
    if (canonicalHarnessName(key) !== target) continue;
    const until = Number(raw?.until ?? 0);
    if (!Number.isFinite(until) || until <= now) continue;
    if (!best || until > best.until) best = { ...raw, until };
  }
  if (!best) return null;
  return { ...best, leftMs: best.until - now };
}

export function harnessCooldownLeftMs(harness, { now = Date.now(), file = defaultHarnessCooldownFile() } = {}) {
  return harnessCooldownInfo(harness, { now, file })?.leftMs ?? 0;
}

function writeCooldownState(file, state) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now().toString(36)}`;
  writeFileSync(tmp, JSON.stringify(state, null, 2));
  try {
    renameSync(tmp, file);
  } catch (err) {
    try { unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

/**
 * 写冷却。若同一 canonical 通道已有更长的冷却，则不缩短（避免 2min 健康冷却
 * 覆盖 5min 限流冷却）；同/更短时覆盖并更新 reason/at/taskId。
 */
export function noteHarnessCooldown(harness, {
  taskId = null,
  reason = "rate_limit",
  ms = HARNESS_429_COOLDOWN_MS_DEFAULT,
  now = Date.now(),
  file = defaultHarnessCooldownFile(),
} = {}) {
  const target = canonicalHarnessName(harness);
  if (!target) return null;
  try {
    const state = readHarnessCooldownState({ file });
    const existingKeys = Object.keys(state).filter((k) => canonicalHarnessName(k) === target);
    let existingUntil = 0;
    for (const k of existingKeys) existingUntil = Math.max(existingUntil, Number(state[k]?.until ?? 0));
    const nextUntil = now + Math.max(0, Number(ms) || 0);
    if (existingUntil >= nextUntil) {
      return { ...state[existingKeys.find((k) => Number(state[k]?.until ?? 0) === existingUntil)], until: existingUntil };
    }
    for (const k of existingKeys) delete state[k];
    state[target] = { until: nextUntil, at: now, taskId: taskId ?? null, reason };
    writeCooldownState(file, state);
    return state[target];
  } catch {
    return null; /* 冷却落盘失败不阻塞本轮 */
  }
}

/** 清除冷却；reasons 传入时仅清匹配 reason 的条目（健康闸门只清健康类，保留 429）。 */
export function clearHarnessCooldown(harness, {
  now = Date.now(),
  file = defaultHarnessCooldownFile(),
  reasons = null,
} = {}) {
  const target = canonicalHarnessName(harness);
  if (!target) return false;
  try {
    const state = readHarnessCooldownState({ file });
    const keys = Object.keys(state).filter((k) => canonicalHarnessName(k) === target);
    if (!keys.length) return false;
    let changed = false;
    for (const k of keys) {
      const entry = state[k] ?? {};
      const expired = Number(entry.until ?? 0) <= now;
      const reasonOk = !Array.isArray(reasons) || reasons.includes(entry.reason);
      if (expired || reasonOk) { delete state[k]; changed = true; }
    }
    if (changed) writeCooldownState(file, state);
    return changed;
  } catch {
    return false;
  }
}

/** 旧接口兼容：扣 429 冷却（写 rate_limit 标记）。 */
export function noteHarness429(harness, taskId, cooldownMs = HARNESS_429_COOLDOWN_MS_DEFAULT, opts = {}) {
  return noteHarnessCooldown(harness, { ...opts, taskId, reason: "rate_limit", ms: cooldownMs });
}

/** 从错误文本判环境级故障原因；非环境级返回 null。 */
export function environmentFailureReason(text) {
  const s = String(text ?? "");
  if (!s) return null;
  if (/Too many requests|710022004|HTTP\s*429/i.test(s)) return "rate_limit";
  if (/Doubao CDP is unavailable|CDP is unavailable/i.test(s)) return "cdp_unavailable";
  if (/Doubao local runtime is not ready|local runtime is not ready|MCP servers did not become ready/i.test(s)) return "doubao_runtime_unavailable";
  if (/ACP\s+\S+\s+transport failed|ACP agent error|ACP agent exited|ACP initialize|ACP Internal error|ACP (Internal|Transport) error|initialize (failed|timed out)|ECONNRESET|EPIPE|spawn failed|SIGTERM|SIGKILL|exited SIG|未配置 provider|provider.*not configured/i.test(s)) return "env_unavailable";
  return null;
}

export function isEnvironmentInfraError(text) {
  return environmentFailureReason(text) !== null;
}

/** 需要立即冷却、不再做进程内 30s×2 重试的环境故障（换号可快速恢复）。 */
export function isOutageReason(reason) {
  return reason === "rate_limit" || reason === "cdp_unavailable" || reason === "doubao_runtime_unavailable";
}

// tide-acp-rate-limit-backoff 1.1：一次回合失败是否属于「环境级 outage」以及
// 应如何收口。命中 429/限流或 CDP/运行时不可用时不做进程内 30s 重试（换号前
// 重试白烧额度），直接短冷却并落 interrupted→ready（ENV_INFRA_ERROR），
// 不消耗 steward 尝试预算、不把卡打成 failed 终态。返回 null 表示走普通路径。
export function envOutageDecision(text, { rateLimitCooldownMs = HARNESS_429_COOLDOWN_MS_DEFAULT, healthCooldownMs = HARNESS_HEALTH_COOLDOWN_MS_DEFAULT } = {}) {
  const reason = environmentFailureReason(text);
  if (!isOutageReason(reason)) return null;
  return {
    reason,
    cooldownMs: reason === "rate_limit" ? rateLimitCooldownMs : healthCooldownMs,
    code: "ENV_INFRA_ERROR",
    settle: "interrupted→ready",
    retriesInProcess: false,
    consumesStewardBudget: false,
  };
}

/** 探测 Doubao 桌面端 CDP 是否可达；不得抛出。 */
export function probeDoubaoCDP({ url = DEFAULT_DOUBAO_CDP_URL, timeoutMs = 900 } = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    let req;
    try {
      req = http.get(url, { timeout: timeoutMs }, (res) => {
        const status = res.statusCode ?? 0;
        res.resume();
        res.on("end", () => done({ ok: status >= 200 && status < 400, status }));
        res.on("error", (err) => done({ ok: false, error: String(err?.message ?? err) }));
      });
    } catch (err) {
      done({ ok: false, error: String(err?.message ?? err) });
      return;
    }
    req.on("timeout", () => {
      req.destroy(new Error("timeout"));
    });
    req.on("error", (err) => done({ ok: false, error: String(err?.message ?? err) }));
  });
}

const probeCache = new Map();

/**
 * 刷新 Doubao CDP 健康：探测失败写 2min 健康冷却（cdp_unavailable）；
 * 探测恢复清除 cdp_unavailable 等健康类冷却（保留 rate_limit）。
 * 返回 { ok, probed, cached, error? }。
 */
export async function refreshDoubaoCDPHealth({
  file = defaultHarnessCooldownFile(),
  now = Date.now(),
  probe = probeDoubaoCDP,
  url = DEFAULT_DOUBAO_CDP_URL,
  timeoutMs = 900,
  healthCooldownMs = HARNESS_HEALTH_COOLDOWN_MS_DEFAULT,
  minProbeIntervalMs = 10_000,
  force = false,
  cache = probeCache,
} = {}) {
  const cacheKey = `${file}|${url}`;
  const cached = cache.get(cacheKey);
  let result;
  let touchedProbe = false;
  if (!force && cached && now - cached.at < minProbeIntervalMs) {
    result = cached.result;
  } else {
    touchedProbe = true;
    result = await probe({ url, timeoutMs });
    if (!result || typeof result.ok !== "boolean") result = { ok: false, error: "invalid_probe_result" };
    cache.set(cacheKey, { at: now, result });
  }
  if (result.ok) {
    clearHarnessCooldown("doubao-cdp", { file, now, reasons: HEALTH_COOLDOWN_REASONS });
  } else {
    noteHarnessCooldown("doubao-cdp", {
      file,
      now,
      reason: "cdp_unavailable",
      ms: healthCooldownMs,
      taskId: null,
    });
  }
  return { ...result, probed: touchedProbe, cached: !touchedProbe };
}

/** 测试用：清空探测缓存。 */
export function resetProbeCache() {
  probeCache.clear();
}