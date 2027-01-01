// ── 逐岗消息通知运行期（team-builder us-tb-member-notify-choice）─────────────
//
// 岗位声明 `member.notification` 的运行期视图与投递：
//   · memberNotificationView —— 读面：声明 + 归一化结果 + 本部署渠道可用性
//   · deliverMemberNotification —— 触发一条岗位通知（产出 output / 异常 exception）：
//       1) 形状闸复用 lib/team-notify.js；未声明或声明非法 → 如实拒绝，不猜默认渠道
//       2) 档位过滤（silent / outputs / exceptions）
//       3) 对照部署渠道可用性；声明的渠道不可用 → 如实报告并拒绝投递，
//          不静默丢、不改走默认渠道（A2）
//       4) 只调用声明的那一个渠道，通知形状按 recipient_kind=user|agent 统一
//
// 渠道投递走真实的 lib/notification-channels/index.js（inbox 落真实通知库，
// webhook 发真实 POST），测试可注入 availability/deliverFn。

import { channelAvailability, deliver as deliverChannels } from "../lib/notification-channels/index.js";
import {
  buildMemberNotifications,
  channelAvailabilityEntry,
  checkMemberNotificationChannelAvailable,
  memberNotificationMessage,
  normalizeMemberNotification,
} from "../lib/team-notify.js";

function memberRef(member) {
  return member?.ref ?? member?.title ?? member?.id ?? null;
}

export function memberNotificationView({ fleet = null, member = null, availability = null } = {}) {
  const declared = member?.notification ?? null;
  const checked = normalizeMemberNotification(declared, `member '${memberRef(member) ?? "?"}' notification`);
  const effective = checked.ok ? checked.notification : null;
  const avail = availability ?? channelAvailability();
  const channel = effective?.channel ?? null;
  const channelEntry = channel ? channelAvailabilityEntry(avail, channel) : null;
  const channelCheck = effective
    ? checkMemberNotificationChannelAvailable(effective, avail, { memberRef: memberRef(member) })
    : { ok: true };
  return {
    declared,
    effective,
    error: checked.ok ? null : checked.error,
    legacy: declared === null || declared === undefined,
    channel,
    channelAvailable: channelEntry ? channelEntry.available : null,
    channelReason: channelEntry ? channelEntry.reason ?? null : null,
    channelError: channelCheck.ok ? null : channelCheck.error,
    availability: avail,
    ...(fleet?.id ? { fleetId: fleet.id } : {}),
    ...(member?.id ? { memberId: member.id } : {}),
  };
}

export async function deliverMemberNotification({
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
  availability = null,
  deliverFn = deliverChannels,
} = {}) {
  const built = buildMemberNotifications({
    fleet,
    member,
    type,
    title,
    body,
    payload,
    ref,
    action,
    now,
    id,
    ownerEmail,
  });
  if (!built.ok) {
    return {
      ok: false,
      sent: false,
      reason: built.reason,
      error: built.error ?? null,
      notifications: [],
      delivery: [],
    };
  }
  if (built.skipped) {
    return {
      ok: true,
      sent: false,
      skipped: true,
      reason: built.reason,
      channel: built.channel,
      tier: built.tier,
      notifications: [],
      delivery: [],
    };
  }
  const avail = availability ?? channelAvailability();
  const channelCheck = checkMemberNotificationChannelAvailable(
    { channel: built.channel },
    avail,
    { memberRef: memberRef(member) },
  );
  if (!channelCheck.ok) {
    return {
      ok: false,
      sent: false,
      reason: "channel_unavailable",
      channel: built.channel,
      error: channelCheck.error,
      notifications: built.notifications,
      delivery: [],
    };
  }
  const results = [];
  for (const notification of built.notifications) {
    const message = memberNotificationMessage(notification, payload);
    let delivery;
    try {
      delivery = await deliverFn(message, [built.channel]);
    } catch (err) {
      delivery = {
        overallSuccess: false,
        results: [{
          success: false,
          channelId: built.channel,
          messageId: notification.id,
          error: { code: "deliver_threw", message: String(err?.message ?? err) },
        }],
      };
    }
    results.push({ notification, delivery });
  }
  const ok = results.every((entry) => entry.delivery?.overallSuccess === true);
  return {
    ok,
    sent: true,
    channel: built.channel,
    tier: built.tier,
    notifications: built.notifications,
    delivery: results.flatMap((entry) => entry.delivery?.results ?? []),
    results,
  };
}
