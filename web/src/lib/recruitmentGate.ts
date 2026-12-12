// recruitmentGate — 投递按钮 gating 与五态读面文案（recruitment-local-executor §7）。
//
// 按钮只在「设备在线 + write_enabled + 来源开启」三者同时成立时出现；任一不满足都
// 不渲染按钮（离线态额外显示启动命令），由下面纯函数判定，页面只消费结果。
// 文案全部集中在这里：风险提示是硬契约（7.4 判红项），改文案必须过本文件的单测。

/** 按钮可见性：true 才显示「投递」按钮；false 时由 renderAppliedReason 决定怎么解释。 */
export function canShowApplyButton(input: {
  deviceOnline: boolean;
  writeEnabled: boolean;
  sourceEnabled: boolean;
}): boolean {
  return input.deviceOnline && input.writeEnabled && input.sourceEnabled;
}

/** 按钮隐藏时给用户的解释（7.1 的四态之三 + 离线态的启动命令）。 */
export function applyButtonDisabledReason(input: {
  deviceOnline: boolean;
  writeEnabled: boolean;
  sourceEnabled: boolean;
}): { reason: "offline" | "write_disabled" | "source_disabled"; showStartupCommand: boolean } {
  if (!input.deviceOnline) return { reason: "offline", showStartupCommand: true };
  if (!input.writeEnabled) return { reason: "write_disabled", showStartupCommand: false };
  return { reason: "source_disabled", showStartupCommand: false };
}

/** 7.1 四态页面快照：把 gating 输入压成稳定标识，供测试/快照断言页面落点。 */
export function applyButtonSnapshot(input: {
  deviceOnline: boolean;
  writeEnabled: boolean;
  sourceEnabled: boolean;
}): string {
  return canShowApplyButton(input) ? "show" : applyButtonDisabledReason(input).reason;
}

/** 7.4 硬契约：风险提示整句必须一字不差。页面渲染前用 `assertRiskCopy` 自查。 */
export const RISK_DISCLOSURE =
  "本地工具，非官方接入，BOSS/领英用户协议可能禁止自动化，账号可能被限制或封禁，风险由你承担";

/** 7.4 判红词：出现任何一个就是文案违规。 */
export const FORBIDDEN_COPY = ["官方合作", "一键海投", "批量投递", "自动海投", "无人值守"];

export function assertRiskCopy(html: string): string | null {
  if (!html.includes(RISK_DISCLOSURE)) return "missing-risk-disclosure";
  const hit = FORBIDDEN_COPY.find((w) => html.includes(w));
  return hit ? `forbidden-copy:${hit}` : null;
}

/** 答案摘要脱敏：手机号保留 3+4、邮箱保留头尾，中文标签名保留。 */
export function maskAnswerValue(value: string): string {
  if (/^\+?\d{5,}$/.test(value)) return value.replace(/(\d{3})\d+(\d{4})$/, "$1****$2");
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value)) {
    const at = value.indexOf("@");
    const head = value.slice(0, Math.min(2, at));
    return `${head}${"*".repeat(Math.max(1, at - 2))}@${value.slice(at + 1)}`;
  }
  return value;
}

/** 7.3 结果五态 → 页面文案 + unknown 时是否显示核对命令。 */
export function resultView(outcome: string): {
  label: string;
  verifyCommand?: string;
  tone: "success" | "muted" | "warning" | "danger";
} {
  switch (outcome) {
    case "submitted":
      return { label: "已投递", tone: "success" };
    case "already_applied":
      return { label: "已投过", tone: "muted" };
    case "unknown":
      return {
        label: "结果未知，请到 BOSS/领英核对",
        verifyCommand: "BOSS: boss me --section deliver；LinkedIn: get_saved_jobs(stage=\"applied\")",
        tone: "warning",
      };
    case "blocked":
      return { label: "被平台阻断", tone: "danger" };
    case "failed":
      return { label: "失败", tone: "danger" };
    default:
      return { label: "失败", tone: "danger" };
  }
}

/**
 * spec「失败必须给出可执行的恢复动作」：design D10 十种失败 → 页面文案 + 下一步。
 *
 * 执行器回传的是 `{outcome, error_code}` 两个字段（`runtime._result`），例如
 * `outcome=failed, error_code=tool_not_installed`。`resultView` 只负责五态标签，
 * 这里补上「为什么失败 + 用户接下来做什么」，任何一条都不允许暗示自动重试。
 */
export const FAILURE_RECOVERY: Record<string, { label: string; action: string }> = {
  bridge_offline: {
    label: "本机执行器离线",
    action: "在本机运行 fd-recruitment-bridge run，再回来投递",
  },
  device_revoked: {
    label: "设备已撤销，需要重新配对",
    action: "运行 fd-recruitment-bridge pair 重新接入",
  },
  tool_not_installed: {
    label: "未检测到 boss-agent-cli 或 linkedin-mcp-server",
    action: "安装后重试；用 fd-recruitment-bridge status 确认工具版本",
  },
  auth_required: {
    label: "本机登录已过期",
    action: "在本机重新登录（BOSS: boss login；领英: 重新登录后重启 MCP）",
  },
  blocked_risk: {
    label: "平台风控已触发，系统不会绕过",
    action: "按 BOSS/领英官方页面提示处理；确认后运行 boss clean --risk-lock",
  },
  rate_limited: {
    label: "频率超限：每来源 60 秒 1 次、每天 20 次",
    action: "稍后再试，不要连点",
  },
  lease_expired: {
    label: "执行器未在 60 秒内完成，已退回队列",
    action: "等待执行器重新领取；只有没有结果时才会重排",
  },
  unknown: {
    label: "平台结果未知，请到 BOSS/领英核对；系统不会自动重发",
    action: "BOSS: boss me --section deliver；LinkedIn: get_saved_jobs(stage=\"applied\")",
  },
  needs_manual_review: {
    label: "表单未读完，可能有未展示的必填项",
    action: "在领英页面人工检查表单后再决定",
  },
  external_apply_not_supported: {
    label: "该岗位跳转外部站点，本系统不代填",
    action: "到外部站点自行投递",
  },
};

export interface FailureRecovery {
  label: string;
  action: string;
  /** 十种失败都不自动重试；租约重排是云端在没有结果时的动作，不是执行器重试。 */
  autoRetry: false;
}

/** 未知错误码返回 null（页面只显示原始错误码，不编造恢复动作）。 */
export function failureRecovery(code: string | null | undefined): FailureRecovery | null {
  if (!code) return null;
  const entry = FAILURE_RECOVERY[code];
  if (!entry) return null;
  return { label: entry.label, action: entry.action, autoRetry: false };
}

/** §6.6 unknown 核对标记文案：null=未标记，true=已投递，false=未投递。纯展示层标记，不碰 outcome。 */
export function verifyMarkedLabel(applied: boolean | null): string | null {
  if (applied === null) return null;
  return applied ? "已核对：已投递" : "已核对：未投递";
}

/** 7.5 设备状态页：在线/离线判定（心跳超过 10 分钟算离线，与 spec 一致）。 */
export function deviceOnlineAt(heartbeatAt: number | null, now = Date.now()): boolean {
  if (!heartbeatAt) return false;
  return now - heartbeatAt < 10 * 60 * 1000;
}