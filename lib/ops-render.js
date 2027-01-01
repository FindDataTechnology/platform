// ── 运维读面的文本渲染（纯函数，可单测）──────────────────────────────────
// 为什么单独抽出来：ops-cli 的输出是「运维岗回答用户」的实际载体，
// 它必须可被测试断言（表头、状态词、判据行），否则格式会随改动漂移而没人发现。

export function ago(ms) {
  if (ms === null || ms === undefined) return "—";
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m`;
  if (ms < 86_400_000) return `${(ms / 3_600_000).toFixed(1)}h`;
  return `${(ms / 86_400_000).toFixed(1)}d`;
}

/** 节点表：一屏看清「谁在、静默多久、最近经历什么、缺什么证据」。 */
export function renderNodes(envelope, nowMs = Date.now()) {
  if (envelope.ok === false) return [`不可读：${envelope.reason ?? envelope.code}`];
  if (envelope.empty) return [`空：${envelope.reason ?? "没有节点"}`];
  const head = ["NODE", "STATE", "SINCE", "LAST EVENT", "GAP"].join("\t");
  const rows = envelope.data.map((n) =>
    [
      n.nodeId,
      n.state,
      ago(n.lastHeartbeatAgoMs),
      n.lastEvent ? `${n.lastEvent.kind}@${ago(nowMs - n.lastEvent.at)}` : "—",
      n.evidenceGap ?? "",
    ].join("\t"),
  );
  return [head, ...rows];
}

/** 判定：等级 + 每条判据的出处与下一步动作。 */
export function renderVerdict(envelope) {
  if (envelope.ok === false) return [`不可读：${envelope.reason ?? envelope.code}`];
  const d = envelope.data ?? {};
  const lines = [`LEVEL: ${d.level}${envelope.reason ? `  (${envelope.reason})` : ""}`];
  for (const i of d.items ?? []) {
    lines.push(`  [${i.level}] ${i.id}: ${i.evidence}${i.action ? ` → ${i.action}` : ""}`);
  }
  return lines;
}

/** 事件回放：时间正序，一行一条。 */
export function renderEvents(envelope) {
  if (envelope.ok === false) return [`不可读：${envelope.reason ?? envelope.code}`];
  if (envelope.empty) return [`空：${envelope.reason ?? "该窗口没有事件"}`];
  return envelope.data.map(
    (e) => `${new Date(e.at).toISOString()}  ${String(e.kind).padEnd(20)} ${e.subject ?? ""}  ${e.payload ? JSON.stringify(e.payload) : ""}`,
  );
}

/** 身份清单：谁登记了、还能用多久、指纹是什么。 */
export function renderIdentities(envelope) {
  if (envelope.ok === false) return [`不可读：${envelope.reason ?? envelope.code}`];
  if (envelope.empty) return [`空：${envelope.reason ?? "没有登记"}`];
  const head = ["NODE", "STATUS", "SCOPES", "FP", "EXPIRES IN"].join("\t");
  const rows = envelope.data.map((i) =>
    [
      i.nodeId,
      i.status,
      (i.scopes || []).join(","),
      i.holderFingerprint,
      i.credentialExpiresAt ? ago(i.credentialExpiresAt - Date.now()) : "—",
    ].join("\t"),
  );
  return [head, ...rows];
}
