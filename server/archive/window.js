// ── 5-day window & cursor discipline ────────────────────────────────────────
//
// 腾讯只保留 5 天会话内容（官方 FAQ 91552 / 91774：拉取不能超过 5 天，需要全量就必须定期拉）。
// 于是"拉取器是否活着"不是运维细节，是产品指标：
//
//   滞后 > 3 天  → 告警
//   滞后 > 5 天  → 永久丢失，且**不得**因为后续拉取成功而被改写回"正常"
//
// 这个模块只做三件纯计算，不碰 DB、不碰网络，所以可以逐格断言：
//   1. 游标只进不退（`advanceCursor`）；
//   2. "最后检查时间"与"最新消息时间"是两个字段，不能混用（`evaluateLag`）；
//   3. 丢失区间一旦产生就留在账上（`recordLoss` 的语义由调用方持久化）。

export const MS_PER_DAY = 24 * 60 * 60 * 1000;
export const WARN_DAYS = 3;
export const HARD_LIMIT_DAYS = 5;

/**
 * 推进游标。**只增不减**：乱序或重放都不能把 seq 拉回去，
 * 否则会重复入库或漏掉区间。
 */
export function advanceCursor(state, { seq, now, pulled }) {
  const next = { ...state };
  const incoming = Number(seq);
  const current = Number(state?.seq ?? 0);
  next.seq = Number.isFinite(incoming) ? Math.max(current, incoming) : current;

  // 检查时间永远前进：断流期间也要推进，否则恢复后无法判断"停了多久"。
  next.lastCheckedAt = Math.max(Number(state?.lastCheckedAt ?? 0), Number(now ?? 0));

  if (Number(pulled) > 0) {
    next.lastMessageAt = Math.max(Number(state?.lastMessageAt ?? 0), Number(now ?? 0));
  } else {
    next.lastMessageAt = Number(state?.lastMessageAt ?? 0);
  }
  return next;
}

/**
 * 滞后判定。
 *
 * 关键区别：`lastMessageAt` 是**数据**水位，`lastCheckedAt` 是**采样**水位。
 * 用采样水位算滞后会永远显示"健康"（因为它一直前进），这正是要避免的假绿。
 *
 * 窗口长度必须可传：会话存档保留 5 天，微信客服只保留 3 天。两个通道复用同一个判定，
 * 阈值各自传（`warnDays` / `hardLimitDays`），默认值保持存档通道的 3 / 5 不变。
 */
export function evaluateLag({
  lastMessageAt,
  lastCheckedAt,
  now,
  warnDays = WARN_DAYS,
  hardLimitDays = HARD_LIMIT_DAYS,
}) {
  const t = Number(now);
  const msg = Number(lastMessageAt ?? 0);
  const checked = Number(lastCheckedAt ?? 0);

  const hoursSinceCheck =
    checked > 0 ? Math.max(0, (t - checked) / 3_600_000) : null;
  // 从未拉到过任何消息：滞后不可计算，但"从没拉过"本身是不健康。
  const hoursSinceMessage = msg > 0 ? Math.max(0, (t - msg) / 3_600_000) : null;

  let level = "ok";
  let reason = "数据水位在窗口内";

  if (!checked) {
    level = "never_checked";
    reason = "从未成功检查：通道未运行或未就绪";
  } else if (hoursSinceCheck !== null && hoursSinceCheck > 24) {
    level = "stalled";
    reason = `拉取器已 ${hoursSinceCheck.toFixed(1)} 小时没有成功检查`;
  }

  if (hoursSinceMessage !== null) {
    const days = hoursSinceMessage / 24;
    if (days > hardLimitDays) {
      level = "lost";
      reason = `滞后 ${days.toFixed(1)} 天，超过官方 ${hardLimitDays} 天保留窗口，缺口感不可补偿`;
    } else if (days > warnDays && level !== "lost") {
      level = level === "ok" ? "warn" : level;
      reason = `滞后 ${days.toFixed(1)} 天，超过 ${warnDays} 天告警线`;
    }
  }

  return {
    level,
    reason,
    hoursSinceMessage,
    hoursSinceCheck,
    days: hoursSinceMessage === null ? null : hoursSinceMessage / 24,
  };
}

/**
 * 记录一段不可补偿的丢失。
 *
 * 语义是"记账"，不是"状态"：后续拉取成功**不得**删除这条记录。
 * 规格里的原话是「MUST NOT 被后续成功拉取清除」，这里把这条约束做成数据结构——
 * 调用方每次只能 append，没有 delete 路径。
 */
export function recordLoss(losses, { fromTs, toTs, seats = [], detectedAt }) {
  const list = Array.isArray(losses) ? losses.slice() : [];
  const from = Number(fromTs);
  const to = Number(toTs);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
    throw new Error(`丢失区间非法：from=${fromTs} to=${toTs}`);
  }
  // 与既有区间合并，避免同一次断流产生几十条相邻碎片。
  for (const item of list) {
    if (to >= item.fromTs && from <= item.toTs) {
      item.fromTs = Math.min(item.fromTs, from);
      item.toTs = Math.max(item.toTs, to);
      item.seats = [...new Set([...(item.seats || []), ...seats])];
      item.detectedAt = Math.min(item.detectedAt || detectedAt, detectedAt);
      return list;
    }
  }
  list.push({ fromTs: from, toTs: to, seats: [...seats], detectedAt: Number(detectedAt ?? Date.now()) });
  return list;
}

/** 汇总给巡检面：丢失区间总时长与条数，永不因新数据而缩小。 */
export function lossSummary(losses) {
  const list = Array.isArray(losses) ? losses : [];
  let ms = 0;
  for (const item of list) ms += Math.max(0, Number(item.toTs) - Number(item.fromTs));
  return { count: list.length, totalHours: ms / 3_600_000, unrecoverable: list.length > 0 };
}
