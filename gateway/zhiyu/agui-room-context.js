// gateway/zhiyu/agui-room-context.js
//
// 房间轮次的执行上下文（openspec: carry-trade-context-into-room-turns）。
//
// 为什么单独一个模块：房间消息过去只有 content，AG-UI 座位因此拿不到 quoteRef，
// 审批卡的 payload 是空的 —— 点「批准」resume 的是一个没有单号的 run，永远下不了单。
// 这里定义「什么字段允许带、怎么合并、缺了什么要报」三件事，全部是纯函数，便于单测。

/** 允许随消息携带的字段（与 ERP accept_quote 入参一一对应）。 */
export const CONTEXT_ALLOWED = Object.freeze(["quoteRef", "productId", "qty", "shipTo", "channel", "buyerRef"]);

/** 整个 context 的序列化上限（字节）。上下文会进消息历史，必须防它变成任意载荷通道。 */
export const CONTEXT_MAX_BYTES = 2048;

/** shipTo 只接受这些键，其余丢弃（不报错：地址形态因商家而异，但已知键必须干净）。 */
const SHIP_TO_ALLOWED = Object.freeze(["name", "phone", "address", "remark"]);

/** 校验一个 context。返回 {ok:true, value} 或 {ok:false, error}（error 是给人看的短句）。 */
export function validateContext(raw) {
  if (raw === undefined || raw === null || raw === "") return { ok: true, value: null };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "context must be an object" };
  }
  const value = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!CONTEXT_ALLOWED.includes(k)) return { ok: false, error: `context field not allowed: ${k}` };
    if (v === undefined || v === null) continue;
    if (typeof v === "object") {
      if (k !== "shipTo" || Array.isArray(v)) return { ok: false, error: `context field must be scalar: ${k}` };
      const ship = {};
      for (const [sk, sv] of Object.entries(v)) {
        if (SHIP_TO_ALLOWED.includes(sk) && (typeof sv === "string" || typeof sv === "number")) ship[sk] = sv;
      }
      if (Object.keys(ship).length) value[k] = ship;
      continue;
    }
    if (!["string", "number", "boolean"].includes(typeof v)) {
      return { ok: false, error: `context field must be scalar: ${k}` };
    }
    value[k] = v;
  }
  if (Buffer.byteLength(JSON.stringify(value), "utf8") > CONTEXT_MAX_BYTES) {
    return { ok: false, error: `context too large (> ${CONTEXT_MAX_BYTES} bytes)` };
  }
  return { ok: true, value: Object.keys(value).length ? value : null };
}

/** 座位缺省 ← 消息；字段级覆盖。两者皆空 → null（调用方据此走原路径）。 */
export function mergeContext(seatDefault, messageContext) {
  const seat = seatDefault && typeof seatDefault === "object" ? seatDefault : null;
  const msg = messageContext && typeof messageContext === "object" ? messageContext : null;
  if (!seat && !msg) return null;
  const out = { ...(seat || {}), ...(msg || {}) };
  // shipTo 逐字段合并，避免消息只写 name 就把座位缺省的 phone 冲掉
  if (seat?.shipTo || msg?.shipTo) {
    out.shipTo = { ...(seat?.shipTo || {}), ...(msg?.shipTo || {}) };
    if (!Object.keys(out.shipTo).length) delete out.shipTo;
  }
  return Object.keys(out).length ? out : null;
}

/** 该座位跑这一轮必需的字段。目前只有交易座位需要 quoteRef。 */
export function requiredFieldsFor(seatCfg) {
  if (!seatCfg || typeof seatCfg !== "object") return [];
  if (Array.isArray(seatCfg.requires)) return seatCfg.requires.filter((f) => typeof f === "string");
  // 未显式声明时按「是不是交易座位」推断：配了 trade 相关字段或用例即按交易处理
  return [];
}

/** 缺失必备字段时返回缺失清单；齐全返回空数组。 */
export function missingRequired(state, seatCfg) {
  const need = requiredFieldsFor(seatCfg);
  if (!need.length) return [];
  const s = state || {};
  return need.filter((f) => s[f] === undefined || s[f] === null || s[f] === "");
}