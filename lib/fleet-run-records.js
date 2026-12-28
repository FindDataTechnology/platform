// ── Fleet run records read face (yizuo us-yz-runs-and-usage-visible) ─────────
//
// One place to answer "what did this team do, what did it spend": the cells
// that executed the turns, the turns themselves, and usage — all chronological
// and settleable by role. Pure projection: the route hands in rows it already
// read; this module never opens a DB and never invents a fact.
//
// Honesty rules (same discipline as server/console-blocks/index.js):
//   • an empty workspace is an explicit state — `empty:true`, `reason:"no_turns"`,
//     `usage:null` — never a fabricated 0 / $0.00;
//   • a turn with no claim row has `cell:null` (unattributed), never a guessed cell;
//   • unreported usage and unpriced cost stay null, never 0; sample sizes ride along;
//   • every list is ordered by startedAt ascending (tie-break row id / turnId).

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const numOrNull = (v) => (isNum(v) ? v : null);

function claimsIndex(claims) {
  if (!Array.isArray(claims)) return { available: false, byTurn: new Map() };
  const byTurn = new Map();
  for (const c of claims) {
    const turnId = c?.turnId ?? c?.turn_id ?? null;
    if (turnId == null) continue;
    byTurn.set(String(turnId), c);
  }
  return { available: true, byTurn };
}

function usageOf(t) {
  const u = t?.usage && typeof t.usage === "object" ? t.usage : null;
  if (!u) return null;
  const input = numOrNull(u.input);
  const output = numOrNull(u.output);
  if (input == null && output == null) return null;
  return { input, output };
}

function costOf(t) {
  const c = t?.cost && typeof t.cost === "object" ? t.cost : null;
  if (!c) return null;
  const parts = [c.inputUsd, c.outputUsd, c.cacheWriteUsd, c.cacheReadUsd];
  if (parts.every((v) => !isNum(v))) return null;
  const n = (v) => (isNum(v) ? v : 0);
  const totalUsd = isNum(c.totalUsd)
    ? c.totalUsd
    : n(c.inputUsd) + n(c.outputUsd) + n(c.cacheWriteUsd) + n(c.cacheReadUsd);
  return {
    inputUsd: n(c.inputUsd),
    outputUsd: n(c.outputUsd),
    cacheWriteUsd: n(c.cacheWriteUsd),
    cacheReadUsd: n(c.cacheReadUsd),
    totalUsd,
    pricingAt: c.pricingAt ?? null,
  };
}

function sumKnown(values) {
  const known = values.filter(isNum);
  return known.length ? known.reduce((a, b) => a + b, 0) : null;
}

function isCellAddress(source) {
  return typeof source === "string" && source.startsWith("cell:");
}

function cellIdOf(source) {
  return isCellAddress(source) ? source.slice(5) : null;
}

function aggregate(rows) {
  const turns = rows.length;
  const metered = rows.filter((r) => r.usage != null);
  const input = sumKnown(rows.map((r) => r.usage?.input));
  const output = sumKnown(rows.map((r) => r.usage?.output));
  const total = input == null && output == null ? null : (input ?? 0) + (output ?? 0);
  const priced = rows.filter((r) => r.cost != null);
  const costUsd = priced.length ? priced.reduce((a, r) => a + r.cost.totalUsd, 0) : null;
  const missingUsageTurns = turns - metered.length;
  const unpricedTurns = turns - priced.length;
  const first = rows[0] ?? null;
  const last = rows[turns - 1] ?? null;
  return {
    turns,
    meteredTurns: metered.length,
    missingUsageTurns,
    input,
    output,
    total,
    pricedTurns: priced.length,
    unpricedTurns,
    costUsd,
    firstTurnAt: first ? first.startedAt : null,
    lastTurnAt: last ? (last.endedAt ?? last.startedAt) : null,
    settlement: {
      currency: "USD",
      pricedTurns: priced.length,
      unpricedTurns,
      missingUsageTurns,
      costUsd,
      // "complete" means every turn in the slice had both a reported usage and
      // a turn-time price estimate. Anything less stays explicitly partial.
      complete: turns > 0 && unpricedTurns === 0 && missingUsageTurns === 0,
    },
  };
}

/**
 * Build the chronological run-records view for one fleet/workspace.
 *
 * @param {object} p
 * @param {{id:string,name?:string}|null} p.fleet
 * @param {object[]} p.turns      deserialized member_turn_events rows
 * @param {object[]|null} p.claims turn_claims rows (null = claim store unavailable)
 * @param {{id:string,title?:string}[]} p.members
 * @param {number} [p.now]
 * @param {boolean} [p.truncated]
 */
export function buildFleetRunRecords({
  fleet = null,
  turns = [],
  claims = null,
  members = [],
  now = Date.now(),
  truncated = false,
} = {}) {
  const fleetId = fleet?.id ?? null;
  const fleetName = fleet?.name ?? null;
  const { available: claimsAvailable, byTurn: claimByTurn } = claimsIndex(claims);
  const memberTitles = new Map();
  for (const m of Array.isArray(members) ? members : []) {
    if (m?.id != null) memberTitles.set(String(m.id), m.title ?? null);
  }

  const sorted = (Array.isArray(turns) ? turns : [])
    .map((t, i) => ({ t, i }))
    .sort((a, b) => {
      const sa = numOrNull(a.t?.startedAt) ?? Number.POSITIVE_INFINITY;
      const sb = numOrNull(b.t?.startedAt) ?? Number.POSITIVE_INFINITY;
      if (sa !== sb) return sa - sb;
      const ia = numOrNull(a.t?.id) ?? a.i;
      const ib = numOrNull(b.t?.id) ?? b.i;
      if (ia !== ib) return ia - ib;
      return String(a.t?.turnId ?? "").localeCompare(String(b.t?.turnId ?? ""));
    })
    .map(({ t }) => t);

  // Empty state: no turns means no statistics. Saying `usage: 0` here would be
  // a fabricated reading (0 tokens / $0 spent) instead of "nothing has run".
  if (sorted.length === 0) {
    return {
      v: 1,
      fleetId,
      fleetName,
      sampledAt: now,
      empty: true,
      reason: "no_turns",
      cellsSource: claimsAvailable ? "turn_claims" : "unavailable",
      truncated: false,
      cells: [],
      turns: [],
      usage: null,
    };
  }

  const turnRows = sorted.map((t) => {
    const turnId = t?.turnId ?? null;
    const claim = turnId != null ? (claimByTurn.get(String(turnId)) ?? null) : null;
    const source = typeof claim?.source === "string" && claim.source ? claim.source : null;
    const startedAt = numOrNull(t?.startedAt);
    const endedAt = numOrNull(t?.endedAt);
    const usage = usageOf(t);
    const cost = costOf(t);
    const carrier = claim?.carrier ?? t?.carrier ?? null;
    const carrierInstance = claim?.carrierInstance ?? claim?.carrier_instance ?? t?.carrierInstance ?? null;
    return {
      id: t?.id ?? null,
      turnId,
      runId: t?.runId ?? null,
      parentTurnId: t?.parentTurnId ?? null,
      edgeKind: t?.edgeKind ?? null,
      memberId: t?.memberId ?? null,
      role: t?.memberId != null ? (memberTitles.get(String(t.memberId)) ?? null) : null,
      status: t?.status ?? null,
      source: t?.source ?? null,
      startedAt,
      endedAt,
      durationMs: startedAt != null && endedAt != null ? Math.max(0, endedAt - startedAt) : null,
      // Execution cell comes from the turn's claim address (`cell:<hex>`);
      // an unclaimed turn stays null — never attributed to a guess.
      cell: isCellAddress(source) ? source : null,
      cellId: cellIdOf(source),
      carrier,
      carrierInstance,
      usage,
      cost,
      errorKind: t?.errorKind ?? null,
    };
  });

  const unattributedTurns = turnRows.filter((r) => r.cell == null).length;

  // Cells: grouped by claim source, chronological by first turn.
  const cellGroups = new Map();
  for (const r of turnRows) {
    if (!r.cell) continue;
    let g = cellGroups.get(r.cell);
    if (!g) {
      g = { cell: r.cell, cellId: r.cellId, carriers: [], rows: [] };
      cellGroups.set(r.cell, g);
    }
    if (r.carrier && !g.carriers.includes(r.carrier)) g.carriers.push(r.carrier);
    g.rows.push(r);
  }
  const cells = [...cellGroups.values()]
    .map((g) => {
      const agg = aggregate(g.rows);
      return {
        cell: g.cell,
        cellId: g.cellId,
        carriers: g.carriers,
        turnIds: g.rows.map((r) => r.turnId).filter((id) => id != null),
        turns: agg.turns,
        firstTurnAt: agg.firstTurnAt,
        lastTurnAt: agg.lastTurnAt,
        input: agg.input,
        output: agg.output,
        total: agg.total,
        meteredTurns: agg.meteredTurns,
        missingUsageTurns: agg.missingUsageTurns,
        pricedTurns: agg.pricedTurns,
        unpricedTurns: agg.unpricedTurns,
        costUsd: agg.costUsd,
      };
    })
    .sort((a, b) => (a.firstTurnAt ?? 0) - (b.firstTurnAt ?? 0) || String(a.cell).localeCompare(String(b.cell)));

  // Usage by role (member post): grouped in first-activity order so the
  // settlement reading follows the timeline.
  const roleGroups = new Map();
  for (const r of turnRows) {
    const key = r.memberId != null ? String(r.memberId) : "__unattributed__";
    let g = roleGroups.get(key);
    if (!g) {
      g = { memberId: r.memberId ?? null, role: r.role ?? null, rows: [] };
      roleGroups.set(key, g);
    }
    g.rows.push(r);
  }
  const byRole = [...roleGroups.values()]
    .map((g) => {
      const agg = aggregate(g.rows);
      return {
        memberId: g.memberId,
        role: g.role,
        ...agg,
        turnIds: g.rows.map((r) => r.turnId).filter((id) => id != null),
      };
    })
    .sort((a, b) => (a.firstTurnAt ?? 0) - (b.firstTurnAt ?? 0) || String(a.memberId ?? "").localeCompare(String(b.memberId ?? "")));

  const totals = aggregate(turnRows);
  const timeline = turnRows.map((r) => ({
    at: r.startedAt,
    turnId: r.turnId,
    runId: r.runId,
    memberId: r.memberId,
    role: r.role,
    cell: r.cell,
    status: r.status,
    metered: r.usage != null,
    priced: r.cost != null,
    input: r.usage?.input ?? null,
    output: r.usage?.output ?? null,
    total: r.usage == null ? null : (r.usage.input ?? 0) + (r.usage.output ?? 0),
    costUsd: r.cost ? r.cost.totalUsd : null,
  }));

  return {
    v: 1,
    fleetId,
    fleetName,
    sampledAt: now,
    empty: false,
    reason: null,
    cellsSource: claimsAvailable ? "turn_claims" : "unavailable",
    truncated: Boolean(truncated),
    unattributedTurns,
    cells,
    turns: turnRows,
    usage: {
      currency: "USD",
      basis: "per-turn estimates stamped at turn time; unreported usage and unpriced cost stay null",
      totals,
      byRole,
      timeline,
    },
  };
}