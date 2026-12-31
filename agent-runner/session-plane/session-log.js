// 会话事件日志：唯一真相，必须在沙箱之外。
//
// 依据设计 v2 §3 不变式 3（Anthropic：session 不是 context window，是外部 append-only 日志）。
// 沙箱是「手」，可以丢弃；wake(sessionId) 只要能把日志重放出来，会话就活着。
// 这里做成带哈希链的 append-only 结构：seq 单调、prevHash 串联，任何中途改写都能被 verify 抓到。

import { createHash } from "node:crypto";

const hashOf = (prevHash, seq, type, payload) =>
  createHash("sha256").update(`${prevHash}|${seq}|${type}|${JSON.stringify(payload ?? null)}`).digest("hex");

export function createSessionLog({ sessionId, entries = [] } = {}) {
  return { sessionId, entries: [...entries], nextSeq: entries.length };
}

export function append(log, { type, payload = null, at = 0 }) {
  if (!type) throw new Error("事件必须有 type");
  const prev = log.entries[log.entries.length - 1];
  const seq = log.nextSeq;
  const prevHash = prev?.hash ?? "genesis";
  const entry = { seq, at, type, payload, prevHash, hash: hashOf(prevHash, seq, type, payload) };
  log.entries.push(entry);
  log.nextSeq = seq + 1;
  return entry;
}

export function slice(log, { from = 0, to = Number.POSITIVE_INFINITY } = {}) {
  return log.entries.filter((e) => e.seq >= from && e.seq <= to);
}

export function verify(log) {
  let prevHash = "genesis";
  for (let i = 0; i < log.entries.length; i += 1) {
    const e = log.entries[i];
    if (e.seq !== i) return { ok: false, brokenAt: i, reason: "seq-not-monotonic" };
    if (e.prevHash !== prevHash) return { ok: false, brokenAt: i, reason: "prev-hash-mismatch" };
    if (e.hash !== hashOf(e.prevHash, e.seq, e.type, e.payload)) return { ok: false, brokenAt: i, reason: "content-tampered" };
    prevHash = e.hash;
  }
  return { ok: true, length: log.entries.length, head: prevHash };
}

// wake()：把日志重放成「新沙箱需要的状态」。只重放幂等的观察类事件，副作用事件由调用方处理。
export function replay(log) {
  const out = { sessionId: log.sessionId, turns: 0, toolCalls: [], messages: [], lastSeq: -1, lastAt: 0 };
  for (const e of log.entries) {
    out.lastSeq = e.seq;
    out.lastAt = e.at;
    if (e.type === "turn.start") out.turns += 1;
    else if (e.type === "tool.call") out.toolCalls.push(e.payload?.name ?? "unknown");
    else if (e.type === "message") out.messages.push({ role: e.payload?.role, text: e.payload?.text });
  }
  return out;
}
