// ── Workbench view (agent-fleet-workbench-dashboard §2) ─────────────────────
//
// 一页回答四个问题：几个波次在跑 / 每簇谁在做 / 卡在哪 / 做成了什么。
// 外加岗位实时态（谁在线、在哪个簇、跑了多久、烧了多少 token）。
//
// 纪律（来自 change 的 spec，逐条有对应 Scenario）：
//  · **单次聚合**：一次把全部读数取完，不是每卡片一查（15s 轮询 × 多卡片会打爆 DB）。
//  · **诚实空态**：没有 open 波次就明确说「无波次在跑」，不渲染空表格、不补零。
//  · **每个数字可追源**：返回值里带 `sources`，逐项写清它是从哪张表算出来的。
//  · **只读**：本模块不写任何表。

import {
  listWaves,
  getWaveLedger,
  listWaveClusters,
  listWaveClaims,
  listOpenEscalations,
  listReviews,
} from "../../lib/wave-ledger.js";

const HOUR_MS = 3600_000;

function getStaleMs() {
  return Number(process.env.TIDE_WAVE_STALE_MS) || 2 * HOUR_MS;
}

function safeArr(raw) {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

/**
 * 计算 wave 的 stale 状态。
 * lastActivityMs 取最新的 turn 回合活动时间；无回合则回退到 wave.startedAt。
 * isStale = now - lastActivityMs > STALE_MS。
 */
export function computeStale({ wave, turnEvents, now }) {
  let lastActivityMs = Date.parse(wave.startedAt);
  if (turnEvents && turnEvents.length > 0) {
    for (const e of turnEvents) {
      const t = e.startedAt ?? e.started_at;
      if (t && t > lastActivityMs) lastActivityMs = t;
    }
  }
  return {
    lastActivityMs,
    isStale: now - lastActivityMs > getStaleMs(),
  };
}

/**
 * 按 fleetId（或全局）聚合单个波次的视图。
 *
 * @param {object} opts
 *   - fleetId: string|null  舰队 ID；null 表示全局模式（取最近一个 open 波次）
 *   - now: number           时间戳（默认 Date.now()）
 *   - db: object            fleet DB handle（提供 listMembers / spendProjection / listRunningTurnEvents）
 *   - turnEvents: array     可选，直接注入的回合事件（测试用）
 *   - waveId: string        可选，显式指定波次 ID（优先于 fleetId/全局查找）
 * @returns {object} 同 buildWorkbenchView 的返回结构，额外包含 wave.stale
 */
export function buildWaveView({
  fleetId = null,
  now = Date.now(),
  db = null,
  turnEvents = null,
  waveId = null,
} = {}) {
  // ── 选波次：显式给 waveId 就用它；否则按 fleetId 找该舰队的 open 波次；再否则全局找最近 open ──
  let chosen = null;
  if (waveId) {
    const l = getWaveLedger(waveId);
    if (l) chosen = l;
  } else if (fleetId) {
    for (const wid of listWaves({ fleetId })) {
      const l = getWaveLedger(wid);
      if (l && l.status === "open") {
        chosen = l;
        break;
      }
    }
  } else {
    for (const wid of listWaves()) {
      const l = getWaveLedger(wid);
      if (l && l.status === "open") {
        chosen = l;
        break;
      }
    }
  }

  // 没有波次 → 诚实空态
  if (!chosen) {
    return {
      v: 1,
      generatedAt: now,
      wave: null,
      clusters: [],
      escalations: [],
      completed: [],
      posts: [],
      empty: { reason: "no_open_wave", hint: "当前没有波次在跑。" },
      sources: { wave: null },
    };
  }

  const clusterRows = listWaveClusters(chosen.waveId);
  const claimRows = listWaveClaims(chosen.waveId);
  const escRows = listOpenEscalations(chosen.waveId);
  const reviewRows = listReviews(chosen.waveId);

  // 每条 change 的打回轮次（页面显示「第 N 轮打回」用）
  const reviewsByChange = new Map();
  for (const r of reviewRows) {
    if (!reviewsByChange.has(r.changeId)) reviewsByChange.set(r.changeId, []);
    reviewsByChange.get(r.changeId).push(r);
  }

  // ── 簇泳道 ──
  const activeByCluster = new Map();
  for (const c of claimRows) {
    if (c.status === "active") activeByCluster.set(c.cluster_id, c);
  }

  const clusters = clusterRows.map((c) => {
    const holder = activeByCluster.get(c.cluster_id) ?? null;
    const changeIds = safeArr(c.change_ids);
    return {
      clusterId: c.cluster_id,
      changeIds,
      sharedFiles: safeArr(c.shared_files),
      width: c.width,
      status: c.status,
      holder: holder
        ? {
            agent: holder.agent,
            role: holder.role,
            branch: holder.branch ?? null,
            startedAt: holder.started_at,
            runningMs: Math.max(0, now - holder.started_at),
          }
        : null,
      reviews: changeIds
        .flatMap((id) => (reviewsByChange.get(id) ?? []).map((r) => ({ ...r, changeId: id })))
        .sort((a, b) => a.round - b.round),
    };
  });

  // ── 完成列表（status=merged 的簇）──
  const completed = clusters
    .filter((c) => c.status === "merged")
    .map((c) => ({
      clusterId: c.clusterId,
      changeIds: c.changeIds,
      // CI 结论不在这批表里——取不到就如实说「未取得」，不猜绿
      ci: { status: "unknown", note: "CI 结论不在波次台账；需从 CI 读面单独取" },
    }));

  // ── 升级收件箱 ──
  const escalations = escRows.map((e) => ({
    id: e.id,
    category: e.category,
    severity: e.severity,
    clusterId: e.cluster_id ?? null,
    changeId: e.change_id ?? null,
    onEscalation: e.on_escalation,
    needsHuman: e.on_escalation === "block-until-human",
    createdAt: new Date(e.created_at).toISOString(),
  }));

  // ── 岗位实时态 ──
  const posts = buildPosts(db, { claimRows, turnEvents, now });

  // ── 打回分布（metrics）──
  const roundsByChange = {};
  for (const [cid, rs] of reviewsByChange) {
    roundsByChange[cid] = rs.filter((r) => r.verdict === "block").length;
  }
  const distribution = { zero: 0, one: 0, twoPlus: 0 };
  for (const cid of new Set(clusters.flatMap((c) => c.changeIds))) {
    const n = roundsByChange[cid] ?? 0;
    if (n === 0) distribution.zero += 1;
    else if (n === 1) distribution.one += 1;
    else distribution.twoPlus += 1;
  }

  const wipUsed = claimRows.filter((c) => c.status === "active").length;

  // ── wave 对象（含 stale）──
  const staleInfo = computeStale({ wave: chosen, turnEvents, now });
  const wave = {
    waveId: chosen.waveId,
    status: chosen.status,
    capacity: chosen.capacity,
    wipLimit: chosen.wipLimit,
    wipUsed,
    clusterCount: clusters.length,
    mergedCount: completed.length,
    openEscalations: escalations.length,
    blockingEscalations: escalations.filter((e) => e.needsHuman).length,
    startedAt: chosen.startedAt,
    runningMs: Math.max(0, now - Date.parse(chosen.startedAt)),
    stale: {
      lastActivityMs: staleInfo.lastActivityMs,
      isStale: staleInfo.isStale,
    },
  };

  return {
    v: 1,
    generatedAt: now,
    wave,
    clusters,
    escalations,
    completed,
    posts,
    metrics: {
      reviewRounds: distribution,
      // 分布之和必须等于本波 change 总数（spec: 打回分布覆盖全部 change）
      reviewRoundsTotal: distribution.zero + distribution.one + distribution.twoPlus,
    },
    sources: {
      wave: "wave_ledger",
      clusters: "wave_clusters + wave_claims(active)",
      escalations: "wave_escalations(status=open)",
      reviews: "wave_reviews",
      posts: "member_turn_events + member_reports + spendProjection",
    },
  };
}

/**
 * 兼容层：全局模式的薄别名，保持原有签名与行为完全一致。
 * 既有测试全部走这个入口，不应有任何行为差异。
 */
export function buildWorkbenchView(db, { now = Date.now(), waveId = null, turnEvents = null } = {}) {
  return buildWaveView({ fleetId: null, now, db, turnEvents, waveId });
}

/**
 * 岗位实时态：谁在线、在哪个簇、跑了多久、烧了多少 token。
 *
 * 数据来源与诚实口径：
 *  · running 回合来自 `member_turn_events`（调用方传入或经 db 取）
 *  · token 来自 spendProjection——**取不到就标 unknown，不补零**
 */
function buildPosts(db, { claimRows, turnEvents, now }) {
  let members = [];
  try {
    members = typeof db?.listMembers === "function" ? db.listMembers() : [];
  } catch {
    members = [];
  }

  // 簇持有者反查：agent → clusterId
  const clusterByAgent = new Map();
  for (const c of claimRows) {
    if (c.status === "active") clusterByAgent.set(c.agent, c.cluster_id);
  }

  // 真实回合：优先用调用方注入的（测试可直接喂），否则尝试从 db 取
  let events = turnEvents;
  if (events == null) {
    try {
      events = typeof db?.listRunningTurnEvents === "function" ? db.listRunningTurnEvents() : [];
    } catch {
      events = [];
    }
  }

  const runningByMember = new Map();
  for (const e of events ?? []) {
    if (e?.status === "running" || e?.state === "running") {
      runningByMember.set(e.memberId ?? e.member_id, e);
    }
  }

  // token：spendProjection 是全队级；岗位级拿不到时标 unknown（诚实）
  let tokensKnown = null;
  try {
    if (typeof db?.spendProjection === "function") {
      const p = db.spendProjection(undefined, { now });
      const rows = p?.allTime;
      if (rows && (rows.turns > 0 || rows.runs > 0)) {
        tokensKnown = { input: rows.usageInput ?? null, output: rows.usageOutput ?? null };
      }
    }
  } catch {
    tokensKnown = null;
  }

  return members.map((m) => {
    const mid = m.id ?? m.memberId;
    const running = runningByMember.get(mid) ?? null;
    return {
      memberId: mid,
      title: m.title ?? m.name ?? mid,
      harness: m.harness ?? null,
      state: running ? "running" : "idle",
      clusterId: clusterByAgent.get(mid) ?? null,
      runningMs: running ? Math.max(0, now - (running.startedAt ?? running.started_at ?? now)) : null,
      lastActiveAt: running ? (running.startedAt ?? running.started_at ?? null) : (m.lastActiveAt ?? null),
      tokens: tokensKnown ?? { status: "unknown", note: "回合未记录用量" },
    };
  });
}

export { HOUR_MS };
