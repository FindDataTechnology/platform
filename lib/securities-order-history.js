// ── 证券订单生命周期回查（product-blueprints/securities-trading.yaml us-sec-order-history）──
//
// 读侧视图：不改限价单账本（us-sec-limit-order 的上游），直接以账本流水 journal（原始记录）
// 与订单快照投影出每笔订单的完整生命周期：
//   · 单笔回查：按订单号取生命周期事件（PLACE→PENDING 待成交/挂单，FILL→PARTIAL/FILLED，
//     AMEND 改单，CANCEL→CANCELLED 已撤），每条事件带时间戳与状态，按账本流水顺序（seq）排列；
//     终态（FILLED/CANCELLED）由最后一条事件状态判定，事件顺序在账本侧不可篡改。
//   · 时间范围回查：from/to（闭区间）过滤「有任一生命周期事件落在范围内」的订单，
//     **按订单聚合后再稳定排序分页**（不是按事件切片）——总量 total 可见，跨页订单 id 不重复；
//     返回的每笔订单仍带完整生命周期（含时间范围外的早期事件）与 matched_events（范围内事件数）。
//
// 排序口径：最近有动态（最后一条生命周期事件时间戳）的订单在前；同时间戳按 order_id 升序，
// 保证同一查询重复执行、跨页切片顺序确定。
//
// 错误具名：ORDER_NOT_FOUND（订单不存在）、INVALID_TIME_RANGE（from/to 缺失、非法或倒序）、
// INVALID_QUERY（page / page_size 非正整数或越界）。不依赖系统时钟与随机数。

import { normalizeTs } from "./securities-fill-receipt.js";
import { ORDER_STATUS_LABELS } from "./securities-limit-order.js";

export const SCHEMA = "securities-order-history/1";

export const LIFECYCLE_TYPE_LABELS = Object.freeze({
  PLACE: "提交",
  FILL: "成交",
  AMEND: "改单",
  CANCEL: "撤单",
});

export const TERMINAL_ORDER_STATUSES = Object.freeze(["FILLED", "CANCELLED"]);

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 100;

export class OrderHistoryError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "OrderHistoryError";
    this.code = code;
    Object.assign(this, extra);
  }

  toJSON() {
    return {
      code: this.code,
      message: this.message,
      ...(this.field ? { field: this.field } : {}),
      ...(this.order_id ? { order_id: this.order_id } : {}),
    };
  }
}

const isBlank = (value) => value === undefined || value === null || String(value).trim() === "";

function parseBound(value, field) {
  if (isBlank(value)) {
    throw new OrderHistoryError("INVALID_TIME_RANGE", `时间范围查询必须提供 ${field}（ISO 时间）`, { field });
  }
  let iso;
  try {
    iso = normalizeTs(value, { strict: true, field });
  } catch {
    throw new OrderHistoryError("INVALID_TIME_RANGE", `${field} 不是有效时间：${JSON.stringify(value)}`, { field });
  }
  return { iso, ms: Date.parse(iso) };
}

function parsePositiveInt(value, { field, fallback, max }) {
  if (isBlank(value)) return fallback;
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) {
    throw new OrderHistoryError("INVALID_QUERY", `${field} 必须是正整数：${JSON.stringify(value)}`, { field });
  }
  const n = Number(text);
  if (!Number.isSafeInteger(n) || n < 1 || n > max) {
    throw new OrderHistoryError("INVALID_QUERY", `${field} 必须在 1..${max} 之间：${JSON.stringify(value)}`, { field });
  }
  return n;
}

function detailOf(entry) {
  switch (entry.type) {
    case "PLACE":
      return {
        price: entry.price ?? null,
        quantity: entry.quantity ?? null,
        fee: entry.fee ?? null,
        reserved_cash_delta: entry.reserved_cash_delta ?? null,
        reserved_quantity_delta: entry.reserved_quantity_delta ?? null,
      };
    case "FILL":
      return {
        fill_id: entry.fill_id ?? null,
        quantity: entry.quantity ?? null,
        price: entry.price ?? null,
        fee: entry.fee ?? null,
        notional: entry.notional ?? null,
        cash_delta: entry.cash_delta ?? null,
        reserved_cash_delta: entry.reserved_cash_delta ?? null,
        reserved_quantity_delta: entry.reserved_quantity_delta ?? null,
      };
    case "AMEND":
      return {
        previous: entry.previous ? { ...entry.previous } : null,
        next: entry.next ? { ...entry.next } : null,
        reserved_cash_delta: entry.reserved_cash_delta ?? null,
        reserved_quantity_delta: entry.reserved_quantity_delta ?? null,
      };
    case "CANCEL":
      return {
        cancelled_quantity: entry.cancelled_quantity ?? null,
        released_cash: entry.released_cash ?? null,
        released_quantity: entry.released_quantity ?? null,
        reserved_cash_delta: entry.reserved_cash_delta ?? null,
        reserved_quantity_delta: entry.reserved_quantity_delta ?? null,
      };
    default:
      return {};
  }
}

function lifecycleEventOf(entry, index, previousStatus = null) {
  const type = String(entry.type ?? "");
  const status = entry.status_after ?? null;
  return Object.freeze({
    index,
    journal_seq: entry.seq,
    ts: entry.ts,
    type,
    type_label: LIFECYCLE_TYPE_LABELS[type] ?? type,
    // 账本 FILL 流水只记 status_after：status_before 取上一条生命周期事件的 status（状态链）。
    status_before: entry.status_before ?? (index > 1 ? previousStatus : null),
    status,
    status_label: status ? ORDER_STATUS_LABELS[status] ?? status : null,
    detail: Object.freeze(detailOf(entry)),
  });
}

function journalEntriesFor(ledger, orderId) {
  if (typeof ledger?.journal !== "function") return [];
  return ledger
    .journal({ order_id: orderId })
    .slice()
    .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
}

/**
 * 单笔订单的完整生命周期：账本流水按 seq 升序映射为状态事件（带时间戳与状态），
 * 末条事件即当前/终态；不存在该订单（无快照且无流水）抛 ORDER_NOT_FOUND。
 */
export function orderLifecycleFor(ledger, orderId) {
  const key = typeof orderId === "string" ? orderId.trim() : String(orderId ?? "").trim();
  const snapshot = key && typeof ledger?.orderFor === "function" ? ledger.orderFor(key) : null;
  const entries = key ? journalEntriesFor(ledger, key) : [];
  if (!snapshot && entries.length === 0) {
    throw new OrderHistoryError("ORDER_NOT_FOUND", `订单不存在：${key || "<empty>"}`, {
      field: "order_id",
      ...(key ? { order_id: key } : {}),
    });
  }
  const lifecycle = [];
  let previousStatus = null;
  for (let i = 0; i < entries.length; i += 1) {
    const event = lifecycleEventOf(entries[i], i + 1, previousStatus);
    lifecycle.push(event);
    previousStatus = event.status ?? previousStatus;
  }
  const lastEvent = lifecycle.length ? lifecycle[lifecycle.length - 1] : null;
  const status = snapshot?.status ?? lastEvent?.status ?? null;
  const terminal = TERMINAL_ORDER_STATUSES.includes(status);
  return Object.freeze({
    schema: SCHEMA,
    order_id: key,
    account_id: snapshot?.account_id ?? ledger?.accountId ?? null,
    order_type: snapshot?.order_type ?? "LIMIT",
    symbol: snapshot?.symbol ?? null,
    side: snapshot?.side ?? null,
    price: snapshot?.price ?? null,
    quantity: snapshot?.quantity ?? null,
    fee: snapshot?.fee ?? null,
    status,
    status_label: status ? ORDER_STATUS_LABELS[status] ?? status : null,
    terminal,
    terminal_status: terminal ? status : null,
    created_at: snapshot?.created_at ?? lifecycle[0]?.ts ?? null,
    updated_at: snapshot?.updated_at ?? lastEvent?.ts ?? null,
    lifecycle,
  });
}

/**
 * 时间范围回查（from/to 闭区间，必填）：按订单聚合后稳定排序并分页。
 * 返回 { from, to, page, page_size, total, total_pages, has_more, orders }；
 * orders 每项为完整生命周期 + matched_events（范围内事件数）+ last_event_at（排序键）。
 */
export function queryOrderHistory(ledger, options = {}) {
  const from = parseBound(options?.from, "from");
  const to = parseBound(options?.to, "to");
  if (from.ms > to.ms) {
    throw new OrderHistoryError(
      "INVALID_TIME_RANGE",
      `时间范围倒序：from ${from.iso} 晚于 to ${to.iso}`,
      { field: "from" },
    );
  }
  const page = parsePositiveInt(options?.page, { field: "page", fallback: 1, max: Number.MAX_SAFE_INTEGER });
  const pageSize = parsePositiveInt(options?.page_size ?? options?.pageSize, {
    field: "page_size",
    fallback: DEFAULT_PAGE_SIZE,
    max: MAX_PAGE_SIZE,
  });

  const entries = typeof ledger?.journal === "function" ? ledger.journal() : [];
  const matchedCounts = new Map();
  for (const entry of entries) {
    const ms = Date.parse(entry?.ts);
    if (!Number.isFinite(ms) || ms < from.ms || ms > to.ms) continue;
    const id = typeof entry.order_id === "string" ? entry.order_id.trim() : "";
    if (!id) continue;
    matchedCounts.set(id, (matchedCounts.get(id) ?? 0) + 1);
  }

  const records = [];
  for (const [orderId, matchedEvents] of matchedCounts) {
    const record = orderLifecycleFor(ledger, orderId);
    records.push(
      Object.freeze({
        ...record,
        matched_events: matchedEvents,
        last_event_at: record.lifecycle.length ? record.lifecycle[record.lifecycle.length - 1].ts : null,
      }),
    );
  }
  records.sort((a, b) => {
    const am = Date.parse(a.last_event_at);
    const bm = Date.parse(b.last_event_at);
    if (am !== bm) return bm - am;
    return a.order_id < b.order_id ? -1 : a.order_id > b.order_id ? 1 : 0;
  });

  const total = records.length;
  const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);
  const start = (page - 1) * pageSize;
  const orders = records.slice(start, start + pageSize);
  return Object.freeze({
    schema: SCHEMA,
    from: from.iso,
    to: to.iso,
    page,
    page_size: pageSize,
    total,
    total_pages: totalPages,
    has_more: start + orders.length < total,
    orders: Object.freeze(orders),
  });
}

export default { SCHEMA, OrderHistoryError, orderLifecycleFor, queryOrderHistory };