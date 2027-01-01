// ── Team steward weekly sweep (optimize-steward-default-agent P1) ────────────
//
// The "持续" half of the steward: once a week, per active fleet, turn real run
// evidence and the owner's business profile into a SMALL number of
// evidence-backed proposals (axis-1 evolve the team, axis-2 pick a market
// product) and land them in the existing decision lane. The human still
// approves; nothing here writes team structure, installs, or publishes.
//
// Discipline mirrored from fleet-cost-digest / agent-self-iteration:
//   · degrade open — a failed sweep never touches turns, config, or digests;
//   · dedup — an OPEN proposal for the same topicKey skips this week;
//   · budget — at most `maxPerFleet` proposals per fleet per sweep;
//   · evidence — every proposal carries the member/week/sample that justified it.
//
// Transport is deliberately swappable: `runStewardSweep` takes a `propose`
// callback. In production it appends a decision item (see server.js wiring);
// in tests it is a plain array collector, so the planner is fully unit-tested
// without a database.

const WEEK_MS = 7 * 86_400_000;
const SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;

// Failure-driven team gap: a seat that keeps failing is a real gap; one or two
// isolated failures are noise. Floors are the受理门槛, not hints.
export const FAIL_FLOOR = 4; // failed turns in the week
export const FAIL_RATE_FLOOR = 0.5; // share of failed / total turns

// Coarse market matching floor: a single ≥3-char token overlap.
const TOKEN_MIN = 3;

// Monday-anchored UTC ISO week key (same boundary as the cost digest).
export function isoWeekKey(date = new Date()) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() - (day - 1));
  const week1Mon = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const w1day = week1Mon.getUTCDay() || 7;
  week1Mon.setUTCDate(week1Mon.getUTCDate() - (w1day - 1));
  const week = 1 + Math.round((d.getTime() - week1Mon.getTime()) / WEEK_MS);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

const STOPWORDS = new Set([
  "the", "and", "for", "with", "your", "you", "our", "are", "that", "this",
  "from", "into", "can", "will", "它", "的", "和", "与", "我", "你", "他",
]);

export function tokens(text) {
  const out = new Set();
  for (const t of String(text || "").toLowerCase().split(/[^a-z0-9一-龥]+/)) {
    if (t.length >= TOKEN_MIN && !STOPWORDS.has(t)) out.add(t);
  }
  return out;
}

// ── Axis-1: team gaps from the week's per-member daily rows ─────────────────
//
// `members`: [{ id, title, targetKind }] (raw fleet_members rows).
// `rows`: member_turn_daily rows for the week (member_id, turns, ok_count,
//         failed_count). Pure — caller windows the rows; tests pass fixtures.
export function detectTeamGaps(members, rows) {
  const byMember = new Map();
  for (const r of rows) {
    const cur = byMember.get(r.member_id) ?? { turns: 0, ok: 0, failed: 0 };
    cur.turns += r.turns ?? 0;
    cur.ok += r.ok_count ?? 0;
    cur.failed += r.failed_count ?? 0;
    byMember.set(r.member_id, cur);
  }
  const gaps = [];
  for (const m of members) {
    const a = byMember.get(m.id);
    if (!a || a.turns === 0) continue;
    const rate = a.failed / a.turns;
    if (a.failed >= FAIL_FLOOR && rate >= FAIL_RATE_FLOOR) {
      gaps.push({
        gapKey: `failing-seat:${m.id}`,
        kind: "failing-seat",
        memberId: m.id,
        evidence: { memberId: m.id, turns: a.turns, failed: a.failed, failRate: Number(rate.toFixed(2)) },
        summary: `岗位「${m.title ?? m.id}」本周连续失败（${a.failed}/${a.turns}，失败率 ${(rate * 100).toFixed(0)}%）`,
      });
    }
  }
  return gaps;
}

// ── Axis-2: coarse market matches from the business profile ─────────────────
//
// `profile`: { roles: string[], note: string } (intent profile shape).
// `catalog`: [{ id, name, summary, whenToUse, category }].
// `installed`: optional Set of ids already installed — filtered out.
// Matching is deliberately COARSE (token overlap); results carry coarse:true
// so the steward states "基于粗匹配" instead of claiming precision.
export function matchMarketGaps(profile, catalog, { installed = null, limit = 2 } = {}) {
  const profileTokens = tokens([...(profile?.roles ?? []), profile?.note ?? ""].join(" "));
  if (profileTokens.size === 0) return [];
  const scored = [];
  for (const entry of catalog ?? []) {
    if (!entry?.id) continue;
    if (installed?.has?.(entry.id)) continue;
    const entryTokens = tokens(`${entry.name ?? ""} ${entry.summary ?? ""} ${entry.whenToUse ?? ""} ${entry.category ?? ""}`);
    const matched = [...profileTokens].filter((t) => entryTokens.has(t));
    if (matched.length === 0) continue;
    scored.push({
      entry,
      matched,
      score: matched.length,
    });
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit).map(({ entry, matched, score }) => ({
    gapKey: `market:${entry.id}`,
    kind: "market",
    entryId: entry.id,
    coarse: true,
    score,
    evidence: { matched, source: entry.provenance ?? null },
    summary: `市场候选「${entry.name ?? entry.id}」可能补上你的业务缺口（依据：${matched.join("、")}）`,
    why: entry.whenToUse ?? entry.summary ?? null,
  }));
}

// ── Planner: dedup + budget → the finite set of proposals this week ─────────
//
// `openDecisions`: existing OPEN decisions (for topicKey dedup).
// `caps.maxPerFleet`: bound per fleet per sweep.
export function planStewardProposals({ gaps, market, openDecisions = [], caps = {} } = {}) {
  const maxPerFleet = Math.max(1, caps.maxPerFleet ?? 3);
  const openKeys = new Set();
  for (const d of openDecisions) {
    if (d?.topicKey) openKeys.add(d.topicKey);
    if (d?.detail?.topicKey) openKeys.add(d.detail.topicKey);
  }
  const out = [];
  for (const g of [...(gaps ?? []), ...(market ?? [])]) {
    if (out.length >= maxPerFleet) break;
    const topicKey = `steward:${g.gapKey}`;
    if (openKeys.has(topicKey)) continue;
    openKeys.add(topicKey); // never propose the same topic twice in one pass
    out.push({ ...g, topicKey });
  }
  return out;
}

// ── Runner: read → detect → plan → propose (degrade open) ────────────────────
export async function runStewardSweep({
  fleetsDb,
  readProfile = () => ({}),
  listMarket = () => [],
  chooseMember = (members) => members[0]?.id ?? null,
  caps = {},
  now = new Date(),
  propose,
} = {}) {
  if (typeof propose !== "function") return { proposed: 0 };
  const weekKey = isoWeekKey(now);
  const sinceDay = new Date(now.getTime() - WEEK_MS).toISOString().slice(0, 10);
  const profile = (() => { try { return readProfile() ?? {}; } catch { return {}; } })();
  const market = (() => { try { return listMarket() ?? []; } catch { return []; } })();
  const fleets = (() => { try { return fleetsDb.listFleets() ?? []; } catch { return []; } })();
  let proposed = 0;

  for (const fleet of fleets) {
    if (fleet.state && fleet.state !== "active") continue;
    try {
      const members = fleetsDb.listMembers(fleet.id) ?? [];
      const raw = fleetsDb.db ?? fleetsDb;
      const rows = raw
        .prepare(
          `SELECT member_id, turns, ok_count, failed_count
           FROM member_turn_daily
           WHERE fleet_id = ? AND day >= ?`,
        )
        .all(fleet.id, sinceDay);
      const gaps = detectTeamGaps(members, rows);
      const marketGaps = matchMarketGaps(profile, market);
      const open = fleetsDb.listDecisions?.({ fleetId: fleet.id, state: "open" }) ?? [];
      const proposals = planStewardProposals({ gaps, market: marketGaps, openDecisions: open, caps });
      const memberId = chooseMember(members);
      if (!memberId) continue; // an empty fleet has no lane to attribute to
      for (const p of proposals) {
        try {
          await propose({ fleetId: fleet.id, memberId, proposal: p, weekKey });
          proposed += 1;
        } catch {
          // degrade open: one failed append never stops the sweep
        }
      }
    } catch {
      // degrade open: a broken fleet never surfaces anywhere
    }
  }
  return { proposed, weekKey };
}

// ── Boot wiring: weekly cadence (per-fleet week book), degrade open ──────────
//
// Runs once at boot, then on a timer. In-memory book: a restart may re-run one
// week — the OPEN-topic dedup in planStewardProposals keeps that from creating
// duplicate live proposals.
export function attachStewardSweep({
  fleetsDb,
  readProfile,
  listMarket,
  chooseMember,
  propose,
  caps,
  intervalMs = SWEEP_INTERVAL_MS,
  now = () => new Date(),
} = {}) {
  const book = new Map();
  const sweep = async () => {
    try {
      const fleets = fleetsDb.listFleets() ?? [];
      const active = fleets.filter((f) => !f.state || f.state === "active");
      // Skip the whole pass if every active fleet already ran this week.
      const weekKey = isoWeekKey(now());
      const due = active.filter((f) => book.get(f.id) !== weekKey);
      if (due.length === 0) return { proposed: 0, weekKey };
      const res = await runStewardSweep({ fleetsDb, readProfile, listMarket, chooseMember, propose, caps, now: now() });
      for (const f of active) book.set(f.id, weekKey);
      return res;
    } catch {
      return { proposed: 0 };
    }
  };
  const first = sweep();
  const timer = setInterval(sweep, intervalMs);
  timer.unref?.();
  return { sweep, timer, first };
}
