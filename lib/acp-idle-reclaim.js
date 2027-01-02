// ACP 会话的「不常驻」守门人（acp-idle-reclaim/1）。
//
// 为什么需要它：`autoParkAfterTurn` 只解决「跑完一轮就挂起」。真正让机器被白占的是另外两种：
//   ① warm 过的会话——用户点了 `/warm`（为了 `/` 命令、为了首字延迟），然后走了，进程一直活着；
//   ② 并发上限——同时驻留的 ACP 进程数没人管，十个会话一起开就是十个进程 + 十份内存。
// 这两种都不属于「一轮结束」，所以不能靠 after-turn 兜，得有独立的回收判据。
//
// 判据只有两条，且都必须是**纯函数**能算出来的：
//   · 空闲超时：非 busy、非 starting、进程真的在，且空闲时长 ≥ 上限 → 收；
//   · 容量超限：驻留数 > 上限 → 按「最久没动」收割，收到不超为止。
//
// busy/starting 的一律不碰：正在跑一轮的会话被 park 掉等于把用户的回合杀掉，
// 这不是"省钱"，是"数据丢失"。

export const ACP_IDLE_RECLAIM_SCHEMA = "acp-idle-reclaim/1";

export const DEFAULT_IDLE_PARK_MS = 10 * 60_000;
export const DEFAULT_RESIDENT_CAP = 8;

function num(v, fallback) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 读环境里的两个旋钮。`0` 表示关掉该条判据（显式关，不是"忘了配"）。
 * @param {Record<string, string|undefined>} env
 */
export function idleReclaimConfig(env = {}) {
  const rawIdle = env.FACET_ACP_IDLE_PARK_MS;
  const rawCap = env.FACET_ACP_RESIDENT_CAP;
  const idleRaw = rawIdle === undefined || rawIdle === "" ? DEFAULT_IDLE_PARK_MS : num(rawIdle, DEFAULT_IDLE_PARK_MS);
  const capRaw = rawCap === undefined || rawCap === "" ? DEFAULT_RESIDENT_CAP : num(rawCap, DEFAULT_RESIDENT_CAP);
  return {
    idleParkMs: idleRaw > 0 ? idleRaw : 0,
    residentCap: capRaw > 0 ? Math.floor(capRaw) : 0,
  };
}

/**
 * 算出这一轮该收哪些会话。
 *
 * 入参里每个条目都是「可观测事实」的快照，不是 session 对象本身：
 * 这样才能单测、也才能在不持锁的情况下先算后收。
 *
 * @param {object} opts
 * @param {Array<{id:string, resident:boolean, busy:boolean, starting:boolean, idleMs:number}>} opts.sessions
 * @param {number} [opts.idleParkMs] 0 = 关
 * @param {number} [opts.residentCap] 0 = 关
 * @returns {{schema:string, park:{id:string,reason:string,idleMs:number}[], counts:{resident:number,idleEligible:number}, disabled:string[]}}
 */
export function planIdleReclaim({ sessions = [], idleParkMs = 0, residentCap = 0 } = {}) {
  const rows = (Array.isArray(sessions) ? sessions : [])
    .filter((s) => s && typeof s.id === "string")
    .map((s) => ({
      id: s.id,
      resident: Boolean(s.resident),
      busy: Boolean(s.busy),
      starting: Boolean(s.starting),
      idleMs: Math.max(0, num(s.idleMs, 0)),
    }));

  const resident = rows.filter((s) => s.resident);
  const park = [];
  const parked = new Set();
  const disabled = [];
  if (!idleParkMs) disabled.push("idle");
  if (!residentCap) disabled.push("cap");

  // 1) 空闲超时。只收"闲着且在"的：busy 的回合不能被杀，starting 的还在握手。
  if (idleParkMs > 0) {
    for (const s of resident) {
      if (s.busy || s.starting) continue;
      if (s.idleMs < idleParkMs) continue;
      park.push({ id: s.id, reason: "idle_timeout", idleMs: s.idleMs });
      parked.add(s.id);
    }
  }

  // 2) 容量。在"收完之后"的驻留集合上判断，否则会把刚因为空闲收掉的又算一遍。
  if (residentCap > 0) {
    let staying = resident.filter((s) => !parked.has(s.id));
    if (staying.length > residentCap) {
      // 最久没动的先走；busy/starting 排在最后（只有非收不可时才动它们）。
      const ordered = [...staying].sort((a, b) => {
        const rank = (s) => (s.busy || s.starting ? 1 : 0);
        const byRank = rank(a) - rank(b);
        if (byRank !== 0) return byRank;
        return b.idleMs - a.idleMs;
      });
      for (const s of ordered) {
        if (staying.length <= residentCap) break;
        // 宁可超出上限也不杀正在跑的一轮：真需要硬上限时，调用方应该在**开新会话**时拒绝。
        if (s.busy || s.starting) continue;
        park.push({ id: s.id, reason: "resident_cap", idleMs: s.idleMs });
        parked.add(s.id);
        staying = staying.filter((x) => x.id !== s.id);
      }
    }
  }

  return {
    schema: ACP_IDLE_RECLAIM_SCHEMA,
    park,
    counts: {
      resident: resident.length,
      idleEligible: rows.filter((s) => s.resident && !s.busy && !s.starting).length,
    },
    disabled,
  };
}
