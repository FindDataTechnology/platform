/**
 * harness-failure-profiles — 「单 Harness 特异化优先，通用分类兜底」
 * （用户 2027-01-02 原则）。
 *
 * 判定一条失败文本（一次 turn 的 stderr / stdout / error）属于哪一类时：
 *   1. 先按 harness 自己的画像（profile）判——命中即采用（source: "harness"）；
 *   2. 没命中才落到通用表 classifySprintFailure（lib/facet-sprint.js，所有
 *      harness 都适用的兜底，优先级最低）。
 *
 * 为什么要有这一层：同一条报错文本在不同 harness 下含义不同。例：
 * `ACP initialize failed: ACP agent exited (code 3)` 在通用表里落到
 * 「systemic（ACP 运行时对所有会话都不健康）」，但对 doubao 来说它是
 * 「豆包 CLI 的共享 js-service 起不来」这一独立故障（见下），处理方式也不同
 * （不在包内原地重试、走 harness 级停顿）。把它写进通用正则就等于让所有
 * harness 一起背这个判断——所以它只属于 doubao 的画像。
 *
 * 画像里只放实测过的事实（日志原文 / 时间），不猜；只有行为确实与通用表
 * 不同的 harness 才建画像。
 *
 * 纯函数、零 IO。
 */

import { facetHarnessName } from "./harness-alias.js";
import { classifySprintFailure } from "./facet-sprint.js";

/**
 * doubao：`doubao acp serve` 是 frontend，要经 Mojo IPC 连本机共享 js-service
 * （backend 角色用 Mach `bootstrap_check_in doubao-cli-<uuid>` 注册）。
 * 实测 2027-01-02 00:04–05:53 本机 native 日志（doubao CLI 2.41.1,
 * ~/Library/Application Support/doubao_cli/logs/native/doubao-20270102.log）：
 *   bootstrap_check_in … Permission denied (1100)  ×426
 *   [ServiceIPC] stage=failed … 连接共享服务超时，请稍后重试  ×404
 *   launch.conflict exit_code=7  ×153（并发时）
 * 于是 initialize 阶段子进程 exit code 3 → facet 看到
 * `ACP initialize failed: ACP agent exited (code 3, signal null)`。
 *
 * 这条签名只在 doubao 上有意义（别的 harness 说 `ACP agent exited (code 3)`
 * 只是普通子进程退出，走通用 transient）。注意 `MCP servers did not become
 * ready in time`（session/new 等 MCP 就绪 15s 超时）**不**归这里：它可能是
 * 机器繁忙时的慢启动，现有契约是包内同会话重试（test「retries transient
 * ACP/MCP failures in the same session」），仍走通用路径。
 */
const DOUBAO_RUNTIME_UNAVAILABLE = /ACP initialize failed: ACP agent exited \(code 3\b|连接共享服务超时/i;

export const HARNESS_FAILURE_PROFILES = Object.freeze({
  doubao: Object.freeze({
    harness: "doubao",
    note: "doubao CLI 共享 js-service 起不来（bootstrap_check_in denied / 连接共享服务超时）→ initialize 阶段 ACP agent exited code 3",
    // 该 harness 的 ACP 初始化并发上限（lib/acp-init-gate.js 跨进程文件锁闸，
    // 由 AcpHarnessAdapter.start() 在真正的 initialize 握手外面 acquire/release）：
    // doubao CLI 的共享 js-service 被并发 initialize 时会起不来（实测 18 个同时
    // initialize → 16 个 code 3，只剩 1–2 个活）。所以一次只放 1 个会话做
    // 「拉起子进程 + initialize 握手」，握手一结束就放行下一个；起来之后并发照旧 18。
    initGate: Object.freeze({ limit: 1 }),
    rules: Object.freeze([
      Object.freeze({
        id: "doubao-runtime-unavailable",
        test: DOUBAO_RUNTIME_UNAVAILABLE,
        kind: "harness_unavailable",
        retryable: true,
        reason: "doubao_runtime_unavailable",
        // 运行时级故障：包内原地重试（3 次 × 15s）白等 ~5 分钟没意义，
        // 直接 requeue 交回 sprint loop 走 harness 级停顿。
        noInPacketRetry: true,
      }),
    ]),
  }),
});

/**
 * harness 名 → 画像键。sprint 里的 harness 是 facet catalog 名（doubao /
 * claude / codex），tide 通道名（doubao-acp / doubao-cdp …）经
 * facetHarnessName 归到同一个 catalog 名。未知/空 → ""。
 */
export function harnessProfileKey(harness) {
  const raw = typeof harness === "string" ? harness.trim() : "";
  if (!raw) return "";
  // facetHarnessName 只做 trim 不做大小写归一，这里先小写再归一。
  const facet = facetHarnessName(raw.toLowerCase());
  return typeof facet === "string" ? facet.trim().toLowerCase() : "";
}

/**
 * 只跑 harness 画像，不落通用表。命中返回
 * { harness, ruleId, kind, retryable, reason, noInPacketRetry }；没有画像或没
 * 命中返回 null。
 */
export function matchHarnessFailureProfile(errorText, harness) {
  const key = harnessProfileKey(harness);
  const profile = key ? HARNESS_FAILURE_PROFILES[key] : null;
  if (!profile) return null;
  const text = String(errorText ?? "");
  if (!text) return null;
  for (const rule of profile.rules) {
    if (rule.test.test(text)) {
      return {
        harness: key,
        ruleId: rule.id,
        kind: rule.kind,
        retryable: rule.retryable !== false,
        reason: rule.reason ?? null,
        noInPacketRetry: rule.noInPacketRetry === true,
      };
    }
  }
  return null;
}

/**
 * 统一入口：harness 画像优先，通用 classifySprintFailure 兜底。
 * 返回 { kind, retryable, reason, ruleId, harness, source, noInPacketRetry }，
 * source ∈ "harness" | "generic"。kind 在通用四个（infra / systemic /
 * transient / candidate）之外多一个 "harness_unavailable"（只可能来自画像）。
 */
export function classifyHarnessFailure(errorText, { harness = null } = {}) {
  const key = harnessProfileKey(harness) || null;
  const hit = matchHarnessFailureProfile(errorText, harness);
  if (hit) return { ...hit, source: "harness" };
  const generic = classifySprintFailure(errorText);
  return {
    kind: generic.kind,
    retryable: Boolean(generic.retryable),
    reason: null,
    ruleId: null,
    harness: key,
    source: "generic",
    noInPacketRetry: false,
  };
}

/**
 * 该 harness 的 ACP 初始化并发上限（画像里的 initGate.limit）。
 * null = 不加闸（没画像 / 画像没声明），所有 harness 都适用通用直通。
 */
export function harnessInitGateLimit(harness) {
  const key = harnessProfileKey(harness);
  const profile = key ? HARNESS_FAILURE_PROFILES[key] : null;
  const limit = Number(profile?.initGate?.limit);
  return Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : null;
}
