// ── 机队运维看板的行投影（establish-tide-ops-capability）──────────────────────
//
// 这张看板是**本地**看板：随 FACET 进程在 127.0.0.1 上渲染，读面只走
// `tide-ops-capability` 的 ability op，与 `ops-cli` 同一批读函数。
// 本文件只做投影（重排、算年龄、排优先级），不新造查询、不另算数字——
// 同一个问题在 CLI 和看板上必须得到同一个答案。
//
// 形状对齐 workbench-spec/1 的 widget 契约：
//   metric → { data: { label, value, hint }, sources }
//   table  → { data: rows, sources }（rowKey 取第一列）

/** 毫秒 → 人读年龄。看板里"多久没动"比绝对时间戳有用，坏值给 — 而不是 1970。 */
export function fmtAgo(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n < 1000) return `${Math.round(n)}ms`;
  const s = Math.round(n / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

// 采样时间：`Number(null) === 0`、`Number("") === 0`——直接用 isFinite 判会把"没给"
// 当成 1970，于是每条年龄都变成负数、看板上全是「—」。没给或坏值一律按"现在"。
export function sampleAt(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : Date.now();
}

function rowsOf(payload) {
  const rows = payload?.data;
  return Array.isArray(rows) ? rows : [];
}

function unavailable(reason, code = "SOURCE_UNAVAILABLE") {
  return { ok: false, code, reason };
}

/**
 * 总览：判定等级 + 三个数（在线 / 未在线 / 退役在册）。
 *
 * 未在线与退役刻意分开计数：退役是**结案**（有过、已撤、留痕），未在线是**欠账**
 * （该来的没来）。把两件事加成一个数，就是替人做了不该做的判断。
 */
export function boardSummary({ verdict, nodes, retired, sampledAt } = {}) {
  if (!verdict) return unavailable("判定读面没有返回（ops.verdict 不可用）");
  if (!nodes) return unavailable("机队读面没有返回（ops.nodes 不可用）");
  const level = verdict?.data?.level ?? null;
  if (!level) return unavailable("/api/ops/verdict 没有 level 字段");
  const machines = rowsOf(nodes);
  const retiredRows = rowsOf(retired);
  const online = machines.filter((m) => m?.state === "online").length;
  const away = machines.length - online;
  const acknowledged = Array.isArray(verdict?.data?.acknowledged) ? verdict.data.acknowledged.length : 0;
  const at = sampleAt(sampledAt);
  return {
    data: {
      label: "机队判定",
      value: String(level),
      hint: `${machines.length} 台在编 · ${online} 台在线 · ${away} 台未在线 · ${retiredRows.length} 条退役在册 · ${acknowledged} 条链断点已结案（采样于 ${new Date(at).toLocaleTimeString("zh-CN", { hour12: false })}）`,
    },
    sources: [
      { id: "ops.verdict", label: "ability op tide-ops-capability/ops.verdict" },
      { id: "ops.nodes", label: "ability op tide-ops-capability/ops.nodes" },
      { id: "ops.retired", label: "退役机器表 ops_retired_nodes" },
    ],
    sampledAt: sampledAt ?? at,
  };
}

/**
 * 逐台：先看坏的（未在线在前），同组里最久没动静的在前。
 * `last` 带事件年龄，是为了不让 6.7 小时前的旧账和 39 秒前的实时事件并排站着还看着一样新。
 */
export function boardMachines({ nodes, sampledAt } = {}) {
  if (!nodes) return unavailable("机队读面没有返回（ops.nodes 不可用）");
  const machines = rowsOf(nodes);
  const at = sampleAt(sampledAt);
  if (machines.length === 0) {
    return { empty: true, reason: "机队在编清单为空（ops.nodes 返回 0 行）", sources: [{ id: "ops.nodes", label: "ability op ops.nodes" }], sampledAt: sampledAt ?? at };
  }
  // 有事件的行才排得出"多久没动"；没有事件的排在组末尾，而不是当成无限旧抢占第一屏。
  const ageOf = (m) => {
    const ev = m?.lastEvent;
    const raw = Number(ev?.at);
    return Number.isFinite(raw) && raw > 0 ? at - raw : null;
  };
  const ranked = [...machines].sort((a, b) => {
    const aBad = a?.state === "online" ? 1 : 0;
    const bBad = b?.state === "online" ? 1 : 0;
    if (aBad !== bBad) return aBad - bBad;
    const ab = ageOf(a);
    const bb = ageOf(b);
    if (ab === null && bb === null) return 0;
    if (ab === null) return 1;
    if (bb === null) return -1;
    return bb - ab;
  });
  const rows = ranked.map((m) => {
    const ev = m?.lastEvent;
    const kind = ev?.kind ? String(ev.kind) : null;
    const sev = ev?.severity ? `(${ev.severity})` : "";
    const evAt = Number(ev?.at);
    const aged = Number.isFinite(evAt) && evAt > 0 ? `${fmtAgo(at - evAt)}前` : "";
    const notes = [];
    if (m?.evidenceGap) notes.push(String(m.evidenceGap));
    if (m?.identityStatus && m.identityStatus !== "active") notes.push(`凭据 ${m.identityStatus}`);
    if (Array.isArray(m?.notes)) notes.push(...m.notes.map(String));
    return {
      node: String(m?.nodeId ?? "?"),
      state: String(m?.state ?? "unknown"),
      since: fmtAgo(m?.lastHeartbeatAgoMs),
      last: kind ? [kind + sev, aged].filter(Boolean).join(" ") : "—",
      note: notes.length ? notes.join("；") : "",
      platform: String(m?.platform ?? ""),
    };
  });
  return {
    data: rows,
    sources: [{ id: "ops.nodes", label: "ability op tide-ops-capability/ops.nodes（心跳 age 与最近事件由服务端采样）" }],
    sampledAt: sampledAt ?? at,
  };
}

/** 需要处理的信号：只有判定项，不掺"已经结案"的历史。 */
export function boardSignals({ verdict, sampledAt } = {}) {
  if (!verdict) return unavailable("判定读面没有返回（ops.verdict 不可用）");
  const items = verdict?.data?.items;
  if (!Array.isArray(items)) return unavailable("/api/ops/verdict 没有 items 字段");
  const at = sampleAt(sampledAt);
  if (items.length === 0) {
    return { empty: true, reason: "判定没有任何项（既没有全清项，也没有告警项）", sources: [{ id: "ops.verdict", label: "ability op ops.verdict" }], sampledAt: sampledAt ?? at };
  }
  const rank = { fail: 0, warn: 1, ok: 2 };
  const rows = [...items]
    .sort((a, b) => (rank[a?.level] ?? 3) - (rank[b?.level] ?? 3))
    .map((i) => ({
      level: String(i?.level ?? "?"),
      item: String(i?.id ?? "?"),
      evidence: String(i?.evidence ?? ""),
      action: String(i?.action ?? ""),
    }));
  return {
    data: rows,
    sources: [{ id: "ops.verdict", label: "ability op tide-ops-capability/ops.verdict → items" }],
    sampledAt: sampledAt ?? at,
  };
}

/** 退役在册：结案不是删证据，所以这张表永远在，且写明为什么退。 */
export function boardRetired({ retired, sampledAt } = {}) {
  if (!retired) return unavailable("退役表没有返回（listRetiredNodes 不可用）");
  const rowsIn = rowsOf(retired);
  const at = sampleAt(sampledAt);
  if (rowsIn.length === 0) {
    return { empty: true, reason: "没有退役记录（不是读不到）", sources: [{ id: "ops.retired", label: "ops_retired_nodes" }], sampledAt: sampledAt ?? at };
  }
  const rows = [...rowsIn]
    .sort((a, b) => Number(b?.retiredAt ?? 0) - Number(a?.retiredAt ?? 0))
    .map((r) => {
      const raw = Number(r?.retiredAt);
      const ago = Number.isFinite(raw) && raw > 0 ? `${fmtAgo(at - raw)}前` : "—";
      return {
        node: String(r?.nodeId ?? "?"),
        since: ago,
        note: String(r?.note ?? ""),
      };
    });
  return {
    data: rows,
    sources: [{ id: "ops.retired", label: "退役机器表 ops_retired_nodes" }],
    sampledAt: sampledAt ?? at,
  };
}
