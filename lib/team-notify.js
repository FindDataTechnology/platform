// ── 建队期逐岗消息通知机制（team-builder us-tb-member-notify-choice）──────────
//
// 团队模板岗位层 `member.notification` 让每个岗位单独选择通知渠道与档位，并
// 声明哪些产出或异常要通知谁：
//   · channel — 部署内置通知通道之一（websocket / sse / inbox / email / webhook / im / zhiyu）
//   · tier    — 通知档位：all（产出+异常）/ outputs（仅产出）/ exceptions（仅异常）/
//               silent（静默，不产生通知）
//   · routes  — 逐事件收件人声明：
//               `[{ on: "output" | "exception", to: { kind: "user" | "agent", id } }]`
//               （省略 routes 或某事件没有 route 时默认通知舰队 owner；显式
//               route 决定该事件只到声明的人/岗位）
//
// 本模块是模板保存 / 建队校验 / 蓝图校验 / 岗位写面 / 运行期投递共用的单一
// 纯函数内核：
//   · normalizeMemberNotification —— 岗位声明形状闸；未知渠道、未知档位或
//     非法收件人 fail-closed 点名拒绝（不静默改走默认渠道）
//   · checkMemberNotificationChannelAvailable —— 对照部署实际启用情况如实
//     报告某渠道不可用（A2：不静默丢通知，也不改成默认渠道）
//   · buildMemberNotifications —— 运行期按档位与 routes 解析本次事件要通知
//     谁，并产出同一种通知形状（`recipient_kind = user | agent`）
//
// 纯函数、零 import：server/fleet-template.js 会在 gateway 进程里 import 它，
// 必须保持 gateway-safe；内置通道 id 与 lib/notification-channels 的一致性由
// 测试对拍钉住。

export const MEMBER_NOTIFY_CHANNELS = Object.freeze(["websocket", "sse", "inbox", "email", "webhook", "im", "zhiyu"]);
export const MEMBER_NOTIFY_TIERS = Object.freeze(["all", "outputs", "exceptions", "silent"]);
export const MEMBER_NOTIFY_EVENTS = Object.freeze(["output", "exception"]);
export const NOTIFY_RECIPIENT_KINDS = Object.freeze(["user", "agent"]);

const MEMBER_NOTIFY_KEYS = Object.freeze(["channel", "tier", "routes"]);
const MAX_ROUTE_COUNT = 16;

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function displayRef(member) {
  if (!member) return "?";
  return member.ref ?? member.title ?? member.id ?? "?";
}

// 收件人声明 `{kind: "user" | "agent", id}`：kind 决定通知形状的
// recipient_kind（用户 vs 智能体岗位），绝不猜默认值。
export function normalizeNotifyRecipient(raw, where = "recipient") {
  if (!isPlainObject(raw)) {
    return { ok: false, error: `${where} must be an object {kind, id}` };
  }
  const extraKeys = Object.keys(raw).filter((k) => k !== "kind" && k !== "id");
  if (extraKeys.length > 0) {
    return { ok: false, error: `${where} has unknown field '${extraKeys[0]}' (allowed: kind, id)` };
  }
  const kind = typeof raw.kind === "string" ? raw.kind.trim() : "";
  if (!NOTIFY_RECIPIENT_KINDS.includes(kind)) {
    return {
      ok: false,
      error: `${where}.kind '${kind}' is invalid (allowed: ${NOTIFY_RECIPIENT_KINDS.join(", ")})`,
    };
  }
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (!id) {
    return { ok: false, error: `${where}.id must be a non-empty string` };
  }
  return { ok: true, recipient: { kind, id } };
}

// 岗位通知声明形状闸。null/undefined 表示未声明（旧模板/旧岗位保持无声明，
// 运行期不投递且不替它猜默认渠道）。声明了就必须是合法对象，所有未知字段/
// 未知渠道/未知档位/非法收件人都点名拒绝。
export function normalizeMemberNotification(value, where = "notification") {
  if (value === undefined || value === null) return { ok: true, notification: null };
  if (!isPlainObject(value)) {
    return {
      ok: false,
      error: `${where} must be an object {channel, tier?, routes?} (got ${Array.isArray(value) ? "array" : typeof value})`,
    };
  }
  const extraKeys = Object.keys(value).filter((k) => !MEMBER_NOTIFY_KEYS.includes(k));
  if (extraKeys.length > 0) {
    return {
      ok: false,
      error: `${where} has unknown field '${extraKeys[0]}' (allowed: ${MEMBER_NOTIFY_KEYS.join(", ")})`,
    };
  }
  const channel = typeof value.channel === "string" ? value.channel.trim() : "";
  if (!channel) {
    return { ok: false, error: `${where}.channel must be a non-empty string` };
  }
  if (!MEMBER_NOTIFY_CHANNELS.includes(channel)) {
    return {
      ok: false,
      error: `${where}.channel has unknown channel '${channel}' (allowed: ${MEMBER_NOTIFY_CHANNELS.join(", ")})`,
    };
  }
  let tier = "all";
  if (value.tier !== undefined && value.tier !== null) {
    if (typeof value.tier !== "string") {
      return { ok: false, error: `${where}.tier must be a string (allowed: ${MEMBER_NOTIFY_TIERS.join(", ")})` };
    }
    tier = value.tier.trim();
    if (!MEMBER_NOTIFY_TIERS.includes(tier)) {
      return {
        ok: false,
        error: `${where}.tier '${tier}' is invalid (allowed: ${MEMBER_NOTIFY_TIERS.join(", ")})`,
      };
    }
  }
  const routes = [];
  if (value.routes !== undefined && value.routes !== null) {
    if (!Array.isArray(value.routes)) {
      return { ok: false, error: `${where}.routes must be an array of {on, to}` };
    }
    if (value.routes.length > MAX_ROUTE_COUNT) {
      return { ok: false, error: `${where}.routes exceeds ${MAX_ROUTE_COUNT} entries` };
    }
    const seen = new Set();
    for (const [index, rawRoute] of value.routes.entries()) {
      const routeWhere = `${where}.routes[${index}]`;
      if (!isPlainObject(rawRoute)) {
        return { ok: false, error: `${routeWhere} must be an object {on, to}` };
      }
      const extraRouteKeys = Object.keys(rawRoute).filter((k) => k !== "on" && k !== "to");
      if (extraRouteKeys.length > 0) {
        return {
          ok: false,
          error: `${routeWhere} has unknown field '${extraRouteKeys[0]}' (allowed: on, to)`,
        };
      }
      const on = typeof rawRoute.on === "string" ? rawRoute.on.trim() : "";
      if (!MEMBER_NOTIFY_EVENTS.includes(on)) {
        return {
          ok: false,
          error: `${routeWhere}.on '${on}' is invalid (allowed: ${MEMBER_NOTIFY_EVENTS.join(", ")})`,
        };
      }
      const checkedRecipient = normalizeNotifyRecipient(rawRoute.to, `${routeWhere}.to`);
      if (!checkedRecipient.ok) return checkedRecipient;
      const key = `${on}|${checkedRecipient.recipient.kind}|${checkedRecipient.recipient.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      routes.push({ on, to: checkedRecipient.recipient });
    }
  }
  return { ok: true, notification: { channel, tier, routes } };
}

// 部署可用性对照。availability 接受多种调用方形状（便于测试注入与 server
// 侧真实布线共用）：
//   · Map / 对象：`{ [channel]: boolean | { available, reason } }`
//   · 数组：已启用的通道 id 列表
//   · 函数：`(channel) => boolean | { available, reason } | undefined`
//   · `{ channels: ... }` 包裹
// 返回 `{ available, reason }`；无法判断（null/undefined）返回 null。
export function channelAvailabilityEntry(availability, channel) {
  if (availability === null || availability === undefined) return null;
  if (typeof availability === "function") {
    return normalizeAvailabilityValue(availability(channel), channel);
  }
  if (Array.isArray(availability)) {
    const available = availability.includes(channel);
    return {
      available,
      reason: available ? null : `channel '${channel}' is not enabled in this deployment`,
    };
  }
  if (isPlainObject(availability)) {
    if (Object.hasOwn(availability, "channels")) {
      return channelAvailabilityEntry(availability.channels, channel);
    }
    if (!Object.hasOwn(availability, channel)) {
      return {
        available: false,
        reason: `channel '${channel}' is not enabled in this deployment`,
      };
    }
    return normalizeAvailabilityValue(availability[channel], channel);
  }
  return null;
}

function normalizeAvailabilityValue(value, channel) {
  if (value === null || value === undefined) {
    return {
      available: false,
      reason: `channel '${channel}' is not enabled in this deployment`,
    };
  }
  if (typeof value === "boolean") {
    return {
      available: value,
      reason: value ? null : `channel '${channel}' is not enabled in this deployment`,
    };
  }
  if (Array.isArray(value)) {
    return channelAvailabilityEntry(value, channel);
  }
  if (isPlainObject(value)) {
    const available = typeof value.available === "boolean"
      ? value.available
      : typeof value.enabled === "boolean"
        ? value.enabled
        : false;
    return {
      available,
      reason: available ? null : (typeof value.reason === "string" && value.reason) || `channel '${channel}' is not enabled in this deployment`,
    };
  }
  return {
    available: false,
    reason: `channel '${channel}' is not enabled in this deployment`,
  };
}

// A2 的判据：声明了部署未启用的渠道时如实报告不可用——点名岗位与渠道，
// 且明确不静默丢通知、不改走默认渠道。
export function checkMemberNotificationChannelAvailable(
  notification,
  availability,
  { memberRef = null } = {},
) {
  if (!notification) return { ok: true };
  const entry = channelAvailabilityEntry(availability, notification.channel);
  if (entry === null) return { ok: true };
  if (entry.available) return { ok: true };
  const who = memberRef ? `member '${memberRef}'` : "member";
  const detail = entry.reason || `channel '${notification.channel}' is not enabled in this deployment`;
  return {
    ok: false,
    channel: notification.channel,
    error: `${who} notification.channel '${notification.channel}' 在本部署不可用（${detail}）— 不静默丢通知，也不改走默认渠道`,
  };
}

export function notificationTierAllows(tier, eventType) {
  const kind = normalizeNotifyEventType(eventType);
  if (!kind) return false;
  if (tier === "silent") return false;
  if (tier === "outputs") return kind === "output";
  if (tier === "exceptions") return kind === "exception";
  return tier === "all";
}

export function normalizeNotifyEventType(type) {
  const t = typeof type === "string" ? type.trim().toLowerCase() : "";
  if (t === "output" || t === "outputs") return "output";
  if (t === "exception" || t === "exceptions" || t === "error" || t === "failure") return "exception";
  return null;
}

// 本次事件通知谁：某事件有显式 routes 就严格只发给 routes 声明的人/岗位；
// 没有声明则默认通知舰队 owner（用户）；没有 owner 时退到岗位自身（agent）。
export function resolveMemberNotificationTargets(
  notification,
  { eventType, fleet = null, member = null, ownerEmail = null } = {},
) {
  const kind = normalizeNotifyEventType(eventType);
  if (!notification || !kind) return [];
  const explicit = (notification.routes ?? []).filter((r) => r.on === kind).map((r) => r.to);
  if (explicit.length > 0) return explicit;
  const owner = typeof ownerEmail === "string" && ownerEmail.trim()
    ? ownerEmail.trim()
    : typeof fleet?.ownerEmail === "string" && fleet.ownerEmail.trim()
      ? fleet.ownerEmail.trim()
      : null;
  if (owner) return [{ kind: "user", id: owner }];
  if (member?.id) return [{ kind: "agent", id: String(member.id) }];
  return [];
}

// 构造岗位通知（统一形状）。两条不同渠道的岗位通知共享同一组键：
//   id / source / type / fleet_id / member_id / member_title / channel /
//   recipient_kind / recipient_id / title / body / ref / action / created_at
// recipient_kind 只可能是 user 或 agent。
export function buildMemberNotifications({
  fleet = null,
  member = null,
  type,
  title = "",
  body = "",
  payload = null,
  ref = null,
  action = null,
  now = Date.now(),
  id = null,
  ownerEmail = null,
} = {}) {
  const eventType = normalizeNotifyEventType(type);
  if (!eventType) {
    return {
      ok: false,
      reason: "unknown_notification_event",
      error: `unknown notification event type '${type}' (allowed: ${MEMBER_NOTIFY_EVENTS.join(", ")})`,
      notifications: [],
    };
  }
  const refLabel = displayRef(member);
  const checked = normalizeMemberNotification(
    member?.notification ?? null,
    `member '${refLabel}' notification`,
  );
  if (!checked.ok) {
    return {
      ok: false,
      reason: "invalid_member_notification",
      error: checked.error,
      notifications: [],
    };
  }
  const notification = checked.notification;
  if (!notification) {
    return {
      ok: false,
      reason: "no_member_notification_declaration",
      error: `member '${refLabel}' has no notification declaration — 不猜默认渠道`,
      notifications: [],
    };
  }
  if (!notificationTierAllows(notification.tier, eventType)) {
    return {
      ok: true,
      skipped: true,
      reason: "tier_excludes_event",
      channel: notification.channel,
      tier: notification.tier,
      notifications: [],
    };
  }
  const targets = resolveMemberNotificationTargets(notification, {
    eventType,
    fleet,
    member,
    ownerEmail,
  });
  if (targets.length === 0) {
    return {
      ok: false,
      reason: "no_notification_recipient",
      error: `member '${refLabel}' notification for '${eventType}' has no resolvable recipient`,
      notifications: [],
    };
  }
  const createdAt = typeof now === "function" ? now() : Number.isFinite(now) ? now : Date.now();
  const baseId = id ?? `mn-${eventType}-${fleet?.id ?? "fleet"}-${member?.id ?? refLabel}-${createdAt}`;
  const payloadTitle = payload && typeof payload.title === "string" ? payload.title : "";
  const payloadBody = payload && typeof payload.body === "string"
    ? payload.body
    : payload && typeof payload.summary === "string"
      ? payload.summary
      : "";
  const notifications = targets.map((to, index) => ({
    id: targets.length > 1 ? `${baseId}-${index}` : baseId,
    source: "member-notify",
    type: eventType,
    fleet_id: fleet?.id ?? null,
    member_id: member?.id ?? member?.ref ?? null,
    member_title: member?.title ?? null,
    channel: notification.channel,
    recipient_kind: to.kind,
    recipient_id: to.id,
    title: String(title || payloadTitle || `${member?.title ?? refLabel} ${eventType}`),
    body: String(body || payloadBody || ""),
    ref: ref ?? (payload && payload.ref) ?? null,
    action: action ?? (payload && payload.action) ?? null,
    created_at: new Date(createdAt).toISOString(),
  }));
  return {
    ok: true,
    skipped: false,
    channel: notification.channel,
    tier: notification.tier,
    notifications,
  };
}

// 渠道投递消息：payload 里同时带 camelCase 与 notification-inbox 形状的
// snake_case（recipient_kind / recipient_id），并内嵌完整统一通知对象，保证
// inbox 落库行与 webhook 请求体读到的是同一种形状。
export function memberNotificationMessage(notification, extraPayload = null) {
  const extra = isPlainObject(extraPayload) ? extraPayload : {};
  return {
    id: notification.id,
    event: notification.type === "exception" ? "member.exception" : "member.output",
    priority: notification.type === "exception" ? "high" : "normal",
    payload: {
      ...extra,
      source: notification.source,
      recipient: notification.recipient_id,
      recipientKind: notification.recipient_kind,
      recipient_kind: notification.recipient_kind,
      recipient_id: notification.recipient_id,
      title: notification.title,
      summary: notification.body,
      body: notification.body,
      ref: notification.ref,
      action: notification.action,
      memberId: notification.member_id,
      fleetId: notification.fleet_id,
      notificationType: notification.type,
      notification,
    },
  };
}
