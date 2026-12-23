// ── 钱 = 整数「分」───────────────────────────────────────────────────────────
//
// 账本里没有 float。所有金额都是整数 USD minor unit（1 美元 = 100），
// 只在「渠道字符串 ↔ 整数」的边界上做一次严格解析：
//   · 渠道给的是 "1.00"（元，字符串）→ parseUsdToMinor → 100；
//   · 推网关给的是 "1.00"（sub2api adjustBalance 的 amountUsd）→ formatMinor。
// 其余任何地方（加、减、对账、分成）都只在整数上运算——0.1+0.2 这类事故在
// 账本层不可表示，而不是靠四舍五入掩盖。
//
// 拒绝规则（宁可红，不猜）：
//   · 只接受字符串（数字字面量的 1.005 已经在调用方丢过精度）；
//   · 最多两位小数；
//   · 必须有限、安全整数（<= 2^53）。
import { paymentsError } from "./errors.js";

export const MINOR_PER_USD = 100;

const USD_PATTERN = /^([0-9]+)(?:\.([0-9]{1,2}))?$/;

/**
 * "1" / "1.5" / "1.05" → 100 / 150 / 105（分）。
 * 非法输入抛 invalid-amount，绝不静默取整。
 * @param {string} input
 * @returns {number}
 */
export function parseUsdToMinor(input) {
  if (typeof input !== "string") {
    throw paymentsError("invalid-amount", `金额必须以字符串表达（收到 ${typeof input}），避免 float 精度丢失`);
  }
  const raw = input.trim();
  const matched = USD_PATTERN.exec(raw);
  if (!matched) throw paymentsError("invalid-amount", `金额格式非法：${JSON.stringify(input)}（只接受最多两位小数的十进制）`);
  const whole = Number(matched[1]);
  const frac = Number((matched[2] ?? "").padEnd(2, "0"));
  const minor = whole * MINOR_PER_USD + frac;
  if (!Number.isSafeInteger(minor)) throw paymentsError("invalid-amount", `金额超出安全整数范围：${raw}`);
  return minor;
}

/** 105 → "1.05"。只用于出站（推网关 / 渠道下单），不参与运算。 */
export function formatMinor(minor) {
  if (!Number.isSafeInteger(minor) || minor < 0) {
    throw paymentsError("invalid-amount", `无法格式化的金额：${minor}`);
  }
  return `${Math.floor(minor / MINOR_PER_USD)}.${String(minor % MINOR_PER_USD).padStart(2, "0")}`;
}

/** 账本入参的唯一校验口：正整数、安全整数。 */
export function assertMinor(amount, label = "amount") {
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    throw paymentsError("invalid-amount", `${label} 必须是正整数「分」（收到 ${JSON.stringify(amount)}）`);
  }
  return amount;
}

/** 分成：整数价格 × 比率（0..1）→ 整数分。比率非法直接拒绝，不 clamp。 */
export function shareOf(totalMinor, rate) {
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) {
    throw paymentsError("invalid-argument", `分成比率必须在 [0,1]，收到 ${rate}`);
  }
  return Math.round(totalMinor * rate);
}

export function sumMinor(amounts) {
  let total = 0;
  for (const n of amounts) total += n;
  if (!Number.isSafeInteger(total)) throw paymentsError("invalid-amount", "金额合计超出安全整数范围");
  return total;
}
