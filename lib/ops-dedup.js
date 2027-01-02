// ── 上报事件的去抖（openspec: establish-tide-ops-capability, us-fleet-ingest-native-per-os）──
//
// 心跳是「我在」，每次都该带；磁盘与服务状态是「现在什么样」，没变化就重复上报只是往
// append-only 账本里灌噪声。接机队时这一点很现实：17 台机器 × 每 90 秒 × 4 条事件
// ≈ 每天六万多行重复记录，真正需要回放时反而更难读。
//
// 去抖在节点侧做（代理自己记住上轮各 subject 的指纹），服务端不动：账本仍然是
// append-only，只是不再记「又过了一轮，磁盘还是 62%」。

import crypto from "node:crypto";

/** 一个 subject 的身份：kind + subject。同一台机器同一个磁盘/服务就是一个 key。 */
export function eventKey(event) {
  return `${event?.kind ?? ""}|${event?.subject ?? ""}`;
}

function fingerprintOf(event) {
  const canonical = JSON.stringify([event?.kind ?? null, event?.subject ?? null, event?.severity ?? null, event?.payload ?? null]);
  return crypto.createHash("sha256").update(canonical).digest("hex").slice(0, 32);
}

/**
 * 过滤掉「与上一轮完全一致」的观测事件；心跳永远保留。
 *
 * @param {Array<object>} events 本轮采集到的事件
 * @param {Record<string,string>} fingerprints 上一轮各 subject 的指纹（代理本地保存）
 * @returns {{events: Array<object>, fingerprints: Record<string,string>, dropped: number}}
 */
export function filterChangedEvents(events, fingerprints = {}) {
  const next = { ...(fingerprints && typeof fingerprints === "object" ? fingerprints : {}) };
  const kept = [];
  let dropped = 0;
  for (const event of Array.isArray(events) ? events : []) {
    if (event?.kind === "heartbeat") {
      kept.push(event);
      continue;
    }
    const key = eventKey(event);
    const hash = fingerprintOf(event);
    if (next[key] === hash) {
      dropped += 1;
      continue;
    }
    next[key] = hash;
    kept.push(event);
  }
  return { events: kept, fingerprints: next, dropped };
}
