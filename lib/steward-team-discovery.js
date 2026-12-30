// ── Steward team discovery: recommend teams, guard install, read team facts ──
// (openspec: facet-steward-team, task 1.3 / blueprint stories
//  us-steward-team-discovery + us-steward-team-info)
//
// Pure function leaf module: imports nothing, touches no database, writes no
// ledger. The real runtime wiring (server routes / MCP) is a later change —
// this module owns the judgeable contract only.
//
// Three exported behaviours:
//   1. recommendTeams  — match the owner's stated need against the existing
//                        template/market catalog and return candidates with
//                        name / positioning / roles / credentials / source,
//                        all copied from the catalog entries (never invented).
//                        No match → matched:false + Builder entry; no forced
//                        unrelated recommendation.
//   2. guardInstall    — install is gated on the owner's explicit confirmation:
//                        unconfirmed → zero actions (zero install); confirmed →
//                        exactly one action handing off to the existing install
//                        chain (installPack → provisionFleetFromTemplate,
//                        POST /api/fleets/from-template).
//   3. formatTeamFacts — turn real fleet read-face outputs (fleet_list /
//                        fleet_spec_read / fleet_turns_read / overview) into
//                        an honest answer: values are quoted verbatim, empty →
//                        「暂无团队」, read failure → 「读不到 + 原因」, stale
//                        data carries `as_of` and a stale flag/notice.
//
// Design notes that must survive edits:
//   - Matching is deliberately COARSE (token overlap, including CJK bigrams so
//     Chinese needs match Chinese names/descriptions). Results carry
//     `coarse: true` so the steward says "基于粗匹配" instead of claiming
//     precision. A query with no overlap yields no candidates — never a
//     fallback list of unrelated teams.
//   - Candidate fields are projections of real catalog fields: template seeds
//     (`name` / `description` / `fleet.members[].title` / `fleet.requires` /
//     `seedFile`), STARTER_TEAMS rows (`packId` / `oneLine` / `seedFile`) and
//     market shelf rows (`id` / `summary` / `whenToUse` / `provenance`).
//     Missing fields stay null/[] — never filled with guesses.
//   - `formatTeamFacts` is read-only over the read faces' own field names:
//     `fleet_list` rows {id,name,state,memberCount,openDecisions,failing};
//     `fleet_spec_read` {fleet, members:[{id,title,cadence,...}]};
//     `fleet_turns_read` {turns:[{id,memberId,status,startedAt,endedAt,...}],
//     truncated}; overview rows {id,name,state,counts:{total,failing},
//     openDecisions,sampledAt}. The returned `sources` names which reads fed
//     the answer. Ambiguous turns (multiple fleets, no fleetId, no spec) are
//     NOT attributed to any team — missing attribution beats a guessed one.

export const DEFAULT_LIMIT = 3;
export const MAX_LIMIT = 5;
export const DEFAULT_STALE_AFTER_MS = 24 * 60 * 60 * 1000;

export const SOURCE_FLEET_LIST = "fleet_list";
export const SOURCE_FLEET_SPEC = "fleet_spec_read";
export const SOURCE_FLEET_TURNS = "fleet_turns_read";
export const SOURCE_OVERVIEW = "agent-teams-overview";

// The existing install chain a confirmed install is handed to (no second
// installer is introduced here).
export const INSTALL_CHAIN = Object.freeze({
  contract: "agent-fleet-templates",
  endpoint: "POST /api/fleets/from-template",
  steps: Object.freeze(["installPack", "provisionFleetFromTemplate"]),
});

// Builder 建队队 is the existing "make something" path (web/src/lib/packGuides.ts
// STARTER_TEAMS, role:"builder"). It is offered when nothing matches.
export const BUILDER_ENTRY = Object.freeze({
  kind: "builder",
  name: "Builder 建队队",
  role: "builder",
  packId: "kuWH4NFfPZxswNkKcBlvMA",
  seedFile: "team-builder-fleet.seed.json",
  action: "build-team",
  message: "没有匹配的现有团队：让 Builder 建队队造一支，或走自建入口",
});

function builderEntry() {
  return { ...BUILDER_ENTRY };
}

function str(value) {
  return typeof value === "string" ? value.trim() : "";
}

const STOPWORDS = new Set([
  "the", "and", "for", "with", "your", "you", "our", "are", "that", "this",
  "from", "into", "can", "will", "team", "agent", "agents",
  "的", "了", "和", "与", "我", "你", "他", "想", "做", "要", "一个", "一支",
  "团队", "智能体",
]);

/**
 * Coarse token set used by recommendTeams: ASCII words (≥2 chars) plus CJK
 * bigrams (single-char runs stay whole). Exported for tests/diagnostics.
 */
export function discoveryTokens(text) {
  const out = new Set();
  const s = String(text ?? "").toLowerCase();
  for (const m of s.matchAll(/[a-z0-9]+/g)) {
    const t = m[0];
    if (t.length >= 2 && !STOPWORDS.has(t)) out.add(t);
  }
  for (const m of s.matchAll(/[\u4e00-\u9fff]+/g)) {
    const run = m[0];
    if (run.length === 1) {
      if (!STOPWORDS.has(run)) out.add(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i += 1) {
      const bi = run.slice(i, i + 2);
      if (!STOPWORDS.has(bi)) out.add(bi);
    }
  }
  return out;
}

function profileTextOf(profile) {
  const parts = [];
  if (typeof profile.note === "string") parts.push(profile.note);
  for (const key of ["roles", "goals", "constraints", "pains", "assets"]) {
    if (Array.isArray(profile[key])) {
      for (const v of profile[key]) if (typeof v === "string" && v.trim()) parts.push(v.trim());
    }
  }
  return parts.join(" ").trim();
}

function normalizeCredentials(entry) {
  const lists = [
    entry?.fleet?.requires,
    entry?.requires,
    entry?.credentialRequirements,
    entry?.credentials,
  ];
  const out = [];
  const seen = new Set();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      let cred = null;
      if (typeof item === "string" && item.trim()) {
        cred = { kind: "requirement", name: item.trim(), optional: false };
      } else if (item && typeof item === "object" && !Array.isArray(item)) {
        const name = str(item.name) || str(item.kind) || str(item.key);
        if (!name) continue;
        cred = {
          kind: str(item.kind) || "requirement",
          name,
          optional: item.optional === true,
        };
      }
      if (!cred) continue;
      const key = `${cred.kind}:${cred.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(cred);
    }
  }
  return out;
}

function normalizeSource(entry, id) {
  const src = entry.source;
  if (typeof src === "string" && src.trim()) {
    return { kind: "source", ref: src.trim(), updatedAt: null };
  }
  if (src && typeof src === "object" && !Array.isArray(src)) {
    const ref = str(src.ref) || str(src.source) || str(src.file) || str(src.url);
    if (ref) {
      return {
        kind: str(src.kind) || "source",
        ref,
        updatedAt: str(src.updatedAt) || str(src.as_of) || null,
      };
    }
  }
  const prov = entry.provenance;
  if (prov && typeof prov === "object" && !Array.isArray(prov)) {
    const ref = str(prov.source) || str(prov.ref) || "market";
    return { kind: "market", ref, updatedAt: str(prov.updatedAt) || null };
  }
  const seedFile = str(entry.seedFile) || str(entry.sourceFile);
  if (seedFile) return { kind: "template", ref: seedFile, updatedAt: null };
  return { kind: "catalog", ref: id, updatedAt: null };
}

function normalizeCatalogEntry(entry) {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  const name = str(entry.name) || str(entry.displayName) || str(entry.fleet?.name);
  const id = str(entry.id) || str(entry.packId) || str(entry.seedFile) || name;
  if (!name || !id) return null;

  const positioning =
    str(entry.oneLine) ||
    str(entry.summary) ||
    str(entry.description) ||
    str(entry.fleet?.description) ||
    null;

  // 岗位: template fleet.members[].title is the post vocabulary; agents[].name
  // is the fallback for template-shaped entries without a fleet section.
  const roles = [];
  const members = entry.fleet?.members;
  if (Array.isArray(members)) {
    for (const m of members) {
      const title = str(m?.title) || str(m?.ref);
      if (title && !roles.includes(title)) roles.push(title);
    }
  } else if (Array.isArray(entry.agents)) {
    for (const a of entry.agents) {
      const title = str(a?.name) || str(a?.id);
      if (title && !roles.includes(title)) roles.push(title);
    }
  }

  const credentials = normalizeCredentials(entry);
  const source = normalizeSource(entry, id);
  const searchText = [
    name,
    positioning,
    str(entry.description),
    str(entry.summary),
    str(entry.whenToUse),
    str(entry.category),
    ...roles,
    ...credentials.map((c) => c.name),
  ]
    .filter(Boolean)
    .join(" ");

  return {
    id,
    name,
    positioning,
    roles,
    credentials,
    source,
    searchText,
    packId: str(entry.packId) || null,
    seedFile: str(entry.seedFile) || null,
  };
}

function installedSetOf(input) {
  const set = new Set();
  if (!input) return set;
  const list = input instanceof Set ? [...input] : Array.isArray(input) ? input : [input];
  for (const x of list) {
    if (typeof x === "string" && x.trim()) {
      set.add(x.trim());
      continue;
    }
    if (x && typeof x === "object" && !Array.isArray(x)) {
      for (const key of [x.id, x.packId, x.name, x.seedFile]) {
        if (str(key)) set.add(str(key));
      }
    }
  }
  return set;
}

/**
 * Recommend existing teams for the owner's stated need.
 *
 * Input: { query?, profile?, catalog, installed?, limit? }
 *   query     — the owner's need as stated (free text).
 *   profile   — optional host facts (steward business profile: roles / note /
 *               goals / constraints / pains / assets). A need may be stated
 *               through either query or profile.
 *   catalog   — array of existing template/market entries (seed manifests,
 *               STARTER_TEAMS rows, market shelf rows). Data comes only from
 *               these entries — nothing is fabricated.
 *   installed — optional list/Set of already-installed team ids/packIds/
 *               names/seedFiles; those entries are skipped.
 *   limit     — candidate cap, 1..5, default 3.
 *
 * Returns:
 *   { ok:true, matched:true, coarse:true, query, basis, candidates, builderEntry }
 *   { ok:true, matched:false, coarse:true, query, message:"没有匹配",
 *     candidates:[], builderEntry }
 *   { ok:false, error } for malformed input / no stated need.
 *
 * Each candidate: { id, name, positioning, roles, credentials:[{kind,name,
 * optional}], source:{kind,ref,updatedAt}, matched, score, coarse:true }.
 */
export function recommendTeams(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "recommendTeams input must be an object with query/catalog" };
  }
  if (!Array.isArray(input.catalog)) {
    return { ok: false, error: "catalog must be an array of existing template/market entries" };
  }
  const query = typeof input.query === "string" ? input.query.trim() : "";
  const profile =
    input.profile && typeof input.profile === "object" && !Array.isArray(input.profile) ? input.profile : null;
  const profileText = profile ? profileTextOf(profile) : "";
  if (!query && !profileText) {
    return { ok: false, error: "query is required — a need must be stated before recommending teams" };
  }

  const want = discoveryTokens([query, profileText].filter(Boolean).join(" "));
  const basis = { hasQuery: Boolean(query), hasProfile: Boolean(profileText) };
  if (want.size === 0) {
    return {
      ok: true,
      matched: false,
      coarse: true,
      query,
      basis,
      message: "没有匹配",
      candidates: [],
      builderEntry: builderEntry(),
    };
  }

  const rawLimit = Number(input.limit);
  const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(Math.floor(rawLimit), MAX_LIMIT) : DEFAULT_LIMIT;
  const installed = installedSetOf(input.installed);

  const scored = [];
  for (const raw of input.catalog) {
    const entry = normalizeCatalogEntry(raw);
    if (!entry) continue;
    if (
      installed.has(entry.id) ||
      (entry.packId && installed.has(entry.packId)) ||
      (entry.seedFile && installed.has(entry.seedFile)) ||
      installed.has(entry.name)
    ) {
      continue;
    }
    const entryTokens = discoveryTokens(entry.searchText);
    const matched = [...want].filter((t) => entryTokens.has(t));
    if (matched.length === 0) continue;
    const nameTokens = discoveryTokens(entry.name);
    const nameHits = matched.filter((t) => nameTokens.has(t));
    // Distinct matched tokens, with a name hit weighing double so a team whose
    // NAME fits the need ranks above one that only mentions the word in prose.
    scored.push({ entry, matched, score: matched.length + nameHits.length });
  }

  scored.sort((a, b) => b.score - a.score);
  const candidates = scored.slice(0, limit).map(({ entry, matched, score }) => ({
    id: entry.id,
    name: entry.name,
    positioning: entry.positioning,
    roles: [...entry.roles],
    credentials: entry.credentials.map((c) => ({ ...c })),
    source: { ...entry.source },
    matched,
    score,
    coarse: true,
  }));

  if (candidates.length === 0) {
    return {
      ok: true,
      matched: false,
      coarse: true,
      query,
      basis,
      message: "没有匹配",
      candidates: [],
      builderEntry: builderEntry(),
    };
  }

  return {
    ok: true,
    matched: true,
    coarse: true,
    query,
    basis,
    candidates,
    builderEntry: builderEntry(),
  };
}

/**
 * Gate an install behind the owner's explicit confirmation (未确认零安装).
 *
 * Signature: guardInstall(candidate, confirmation)
 *   candidate    — { id?, name, source? } from recommendTeams (a real catalog
 *                  entry). A nameless candidate is refused.
 *   confirmation — the owner's reply: { by:"owner", kind:"confirm"|"approve"
 *                  |"reject", candidateId?, note? }, or null/undefined when the
 *                  owner has not confirmed yet.
 *
 * Returns:
 *   • no confirmation    → { ok:true, confirmed:false, allowed:false,
 *                            actions:[], reason:"awaiting-owner-confirmation" }
 *   • owner confirm      → { ok:true, confirmed:true, allowed:true,
 *                            outcome:"confirmed", candidate:{id,name},
 *                            actions:[{ type:"install-team", target,
 *                            via:{contract,endpoint,steps} }] }
 *   • owner reject       → { ok:true, decided:true, confirmed:false,
 *                            allowed:false, outcome:"rejected", actions:[] }
 *   • not by owner / different candidate / unknown kind / invalid candidate
 *                        → { ok:false, confirmed:false, allowed:false,
 *                            actions:[], error } — never a self-confirmed
 *                            install, never a landing.
 */
export function guardInstall(candidate, confirmation) {
  const name = candidate && typeof candidate === "object" && !Array.isArray(candidate) ? str(candidate.name) : "";
  const id =
    candidate && typeof candidate === "object" && !Array.isArray(candidate)
      ? str(candidate.id) || name
      : "";
  if (!name || !id) {
    return {
      ok: false,
      confirmed: false,
      allowed: false,
      actions: [],
      error: "candidate must identify an existing team with a non-empty name",
    };
  }

  if (confirmation === undefined || confirmation === null) {
    return {
      ok: true,
      confirmed: false,
      allowed: false,
      actions: [],
      reason: "awaiting-owner-confirmation",
    };
  }
  if (typeof confirmation !== "object" || Array.isArray(confirmation)) {
    return {
      ok: false,
      confirmed: false,
      allowed: false,
      actions: [],
      error: "owner confirmation must be an object",
    };
  }

  const by = typeof confirmation.by === "string" ? confirmation.by.trim().toLowerCase() : "";
  if (by !== "owner") {
    return {
      ok: false,
      confirmed: false,
      allowed: false,
      actions: [],
      error: 'only the owner may confirm — confirmation.by must be "owner" (steward must not install on the owner\'s behalf)',
    };
  }

  const referencedId = str(confirmation.candidateId);
  const referencedName = str(confirmation.candidateName);
  if (
    (referencedId && referencedId !== id && referencedId !== name) ||
    (referencedName && referencedName !== name && referencedName !== id)
  ) {
    return {
      ok: false,
      confirmed: false,
      allowed: false,
      actions: [],
      error: "confirmation targets a different team than the presented candidate",
    };
  }

  const kind = typeof confirmation.kind === "string" ? confirmation.kind.trim().toLowerCase() : "";
  const note = str(confirmation.note);
  if (kind === "reject") {
    return {
      ok: true,
      decided: true,
      confirmed: false,
      allowed: false,
      outcome: "rejected",
      ...(note ? { note } : {}),
      actions: [],
    };
  }
  if (kind !== "confirm" && kind !== "approve") {
    return {
      ok: false,
      confirmed: false,
      allowed: false,
      actions: [],
      error: `confirmation kind must be "confirm" (got ${JSON.stringify(confirmation.kind ?? null)})`,
    };
  }

  return {
    ok: true,
    confirmed: true,
    allowed: true,
    outcome: "confirmed",
    candidate: { id, name },
    ...(note ? { note } : {}),
    actions: [
      {
        type: "install-team",
        target: { id, name },
        via: {
          contract: INSTALL_CHAIN.contract,
          endpoint: INSTALL_CHAIN.endpoint,
          steps: [...INSTALL_CHAIN.steps],
        },
      },
    ],
  };
}

function unreadable(reason) {
  return {
    ok: true,
    readable: false,
    empty: null,
    answer: `读不到：${reason}`,
    reason,
    teams: [],
    as_of: null,
    stale: null,
    stale_notice: null,
    sources: [],
  };
}

function errorReason(err) {
  if (typeof err === "string") return err.trim() || "未知原因";
  if (err && typeof err === "object") {
    const msg = str(err.message) || str(err.error) || str(err.reason);
    if (msg) return msg;
  }
  return "未知原因";
}

function rosterRows(roster) {
  if (Array.isArray(roster)) return roster;
  if (roster && typeof roster === "object" && Array.isArray(roster.fleets)) return roster.fleets;
  return null;
}

function normalizeAsOf(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? String(raw) : d.toISOString();
  }
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) return raw.toISOString();
  const s = typeof raw === "string" ? raw.trim() : "";
  return s || null;
}

function resolveNowMs(raw) {
  if (raw === undefined || raw === null) return Date.now();
  if (raw instanceof Date) return raw.getTime();
  if (typeof raw === "number") return raw;
  const t = Date.parse(String(raw));
  return Number.isFinite(t) ? t : Date.now();
}

function judgeStale(asOf, nowMs, staleAfterMs) {
  if (!asOf) return { stale: null };
  const t = Date.parse(asOf);
  if (!Number.isFinite(t) || !Number.isFinite(nowMs)) return { stale: null };
  return { stale: nowMs - t > staleAfterMs };
}

function firstNumber(...vals) {
  for (const v of vals) {
    if (typeof v === "number" && Number.isFinite(v)) return v;
  }
  return null;
}

function normalizeCadence(raw) {
  if (raw === undefined || raw === null) return null;
  let c = raw;
  if (typeof raw === "string") {
    try {
      c = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!c || typeof c !== "object" || Array.isArray(c)) return null;
  const cron = str(c.cron) || null;
  const tz = str(c.tz) || null;
  const enabled = c.enabled !== false;
  if (!cron && !tz) return null;
  return { cron, tz, enabled };
}

function specsById(spec) {
  const map = new Map();
  if (!spec) return map;
  let list = [];
  if (Array.isArray(spec)) list = spec;
  else if (typeof spec === "object") {
    if (spec.fleet && typeof spec.fleet === "object") list = [spec];
    else list = Object.values(spec);
  }
  for (const s of list) {
    if (!s || typeof s !== "object" || Array.isArray(s)) continue;
    const fleet = s.fleet && typeof s.fleet === "object" ? s.fleet : s;
    const id = str(fleet.id);
    if (!id) continue;
    map.set(id, s);
  }
  return map;
}

function normalizeTurns(turns) {
  if (turns === undefined || turns === null) return null;
  let rows = null;
  let truncated = false;
  if (Array.isArray(turns)) rows = turns;
  else if (turns && typeof turns === "object" && Array.isArray(turns.turns)) {
    rows = turns.turns;
    truncated = turns.truncated === true;
  }
  if (!rows) return null;
  return {
    rows: rows.filter((r) => r && typeof r === "object" && !Array.isArray(r)),
    truncated,
  };
}

function turnTime(row) {
  for (const v of [row.endedAt, row.startedAt, row.at]) {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim()) {
      const t = Date.parse(v);
      if (Number.isFinite(t)) return t;
    }
  }
  return null;
}

function summarizeTurns(rows, truncated) {
  let latest = null;
  let latestTime = -Infinity;
  let failed = 0;
  for (const r of rows) {
    if (r.status === "failed") failed += 1;
    const t = turnTime(r);
    if (t !== null && t >= latestTime) {
      latestTime = t;
      latest = r;
    }
  }
  return {
    count: rows.length,
    failed,
    latest: latest
      ? {
          id: latest.id ?? null,
          memberId: latest.memberId ?? null,
          status: latest.status ?? null,
          source: latest.source ?? null,
          startedAt: latest.startedAt ?? null,
          endedAt: latest.endedAt ?? null,
          turnId: latest.turnId ?? null,
          ...(latest.errorKind ? { errorKind: latest.errorKind } : {}),
        }
      : null,
    truncated: truncated === true,
  };
}

function rosterSourceName(rosterObj, rows) {
  if (rosterObj && typeof rosterObj === "object" && !Array.isArray(rosterObj)) {
    if ("sampledAt" in rosterObj || "sources" in rosterObj) return SOURCE_OVERVIEW;
  }
  if (rows.some((r) => r && typeof r === "object" && (r.counts || Array.isArray(r.stream)))) {
    return SOURCE_OVERVIEW;
  }
  return SOURCE_FLEET_LIST;
}

function formatTime(value) {
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  if (typeof value === "string" && value.trim()) return value.trim();
  return null;
}

function formatAnswer(teams, stale, asOf) {
  const lines = [];
  if (stale === true) lines.push(`数据陈旧（as_of: ${asOf}），非实时读数`);
  for (const t of teams) {
    const parts = [`状态 ${t.state ?? "未知"}`];
    const positions = t.memberCount ?? t.roleCount;
    if (positions !== null && positions !== undefined) parts.push(`岗位 ${positions}`);
    if (t.openDecisions !== null) parts.push(`待拍板 ${t.openDecisions}`);
    if (t.recentActivity) {
      const latest = t.recentActivity.latest;
      if (latest) {
        const when = formatTime(latest.endedAt ?? latest.startedAt) ?? latest.id ?? "未知时间";
        parts.push(`最近活动 ${when}（${latest.status ?? "状态未知"}）`);
      } else if (t.recentActivity.count === 0) {
        parts.push("最近活动 无记录");
      } else {
        parts.push(`最近活动 ${t.recentActivity.count} 条`);
      }
    }
    lines.push(`「${t.name}」：${parts.join("，")}`);
    if (Array.isArray(t.roles) && t.roles.length > 0) {
      const roleText = t.roles
        .map((r) => {
          const title = r.title ?? r.id ?? "未命名岗位";
          return r.cadence && r.cadence.cron ? `${title}（节奏 ${r.cadence.cron}）` : title;
        })
        .join("、");
      lines.push(`  岗位：${roleText}`);
    }
  }
  return lines.join("\n");
}

/**
 * Answer team questions from the real fleet read faces (真实读数作答).
 *
 * Input: { roster?, fleets?, spec?, turns?, as_of?, asOf?, now?,
 *          staleAfterMs?, error? }
 *   roster   — `fleet_list` rows ({fleets:[{id,name,state,memberCount,
 *              openDecisions,failing}]}) or an overview read ({v,sampledAt,
 *              fleets:[{...,counts:{total,failing},openDecisions}]}).
 *   spec     — optional `fleet_spec_read` output ({fleet, members:[...]}) or
 *              an array/map of them — supplies roles and cadence.
 *   turns    — optional `fleet_turns_read` output ({turns:[...],truncated})
 *              — supplies recent activity.
 *   as_of    — when the read was sampled (alias: asOf). Falls back to the
 *              overview's own `sampledAt`.
 *   now / staleAfterMs — staleness judgement (default now=Date.now(),
 *              threshold 24h). Stale answers carry `as_of` + `stale_notice`.
 *   error    — read failure (string/Error); answer is 「读不到：原因」.
 *
 * Returns:
 *   • success  → { ok:true, readable:true, empty:false, answer, teams,
 *                  as_of, stale, stale_notice, sources }
 *   • no teams → { ok:true, readable:true, empty:true, answer:"暂无团队",
 *                  teams:[], as_of, stale, stale_notice, sources }
 *   • failure  → { ok:true, readable:false, empty:null,
 *                  answer:"读不到：<reason>", reason, teams:[], as_of:null,
 *                  stale:null, stale_notice:null, sources:[] }
 *   • malformed input (not an object) → { ok:false, error }.
 *
 * Read failure is an honest outcome, not a thrown error: `ok` says the
 * formatter produced a truthful answer; `readable` says whether a read landed.
 */
export function formatTeamFacts(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { ok: false, error: "formatTeamFacts input must be an object carrying fleet reads" };
  }
  const errorInput = input.error;
  if (errorInput !== undefined && errorInput !== null && errorInput !== false) {
    return unreadable(errorReason(errorInput) || "读面读取失败");
  }

  const rosterObj = input.roster !== undefined ? input.roster : input.fleets;
  const rows = rosterRows(rosterObj);
  if (rows === null) {
    return unreadable("未提供 fleet 读数（roster must be fleet_list rows or {fleets:[...]}）");
  }

  const usable = [];
  for (const row of rows) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const id = str(row.id);
    const name = str(row.name) || id;
    if (!id && !name) continue;
    usable.push({ row, id: id || name, name });
  }
  if (rows.length > 0 && usable.length === 0) {
    return unreadable("团队读数行缺少 id/name");
  }

  const asOfRaw =
    input.as_of !== undefined
      ? input.as_of
      : input.asOf !== undefined
        ? input.asOf
        : rosterObj && typeof rosterObj === "object" && !Array.isArray(rosterObj)
          ? rosterObj.sampledAt ?? rosterObj.as_of ?? null
          : null;
  const asOf = normalizeAsOf(asOfRaw);
  const nowMs = resolveNowMs(input.now);
  const staleAfterMs =
    Number.isFinite(Number(input.staleAfterMs)) && Number(input.staleAfterMs) >= 0
      ? Number(input.staleAfterMs)
      : DEFAULT_STALE_AFTER_MS;
  const { stale } = judgeStale(asOf, nowMs, staleAfterMs);
  const staleNotice = stale === true ? `数据陈旧（as_of: ${asOf}）` : null;
  const rosterSource = rosterSourceName(rosterObj, rows);

  if (usable.length === 0) {
    return {
      ok: true,
      readable: true,
      empty: true,
      answer: "暂无团队",
      teams: [],
      as_of: asOf,
      stale,
      stale_notice: staleNotice,
      sources: [rosterSource],
    };
  }

  const specs = specsById(input.spec);
  const turnInfo = normalizeTurns(input.turns);
  const hasFleetIds = Boolean(turnInfo && turnInfo.rows.some((r) => str(r.fleetId)));
  const singleSpecId = specs.size === 1 ? [...specs.keys()][0] : null;
  const teamCount = usable.length;

  const sources = [rosterSource];
  if (specs.size > 0) sources.push(SOURCE_FLEET_SPEC);
  if (turnInfo) sources.push(SOURCE_FLEET_TURNS);

  const teams = usable.map(({ row, id, name }) => {
    const spec = specs.get(id) || null;
    const roles =
      spec && Array.isArray(spec.members)
        ? spec.members
            .filter((m) => m && typeof m === "object" && !Array.isArray(m))
            .map((m) => ({
              id: m.id ?? null,
              title: str(m.title) || str(m.id) || null,
              cadence: normalizeCadence(m.cadence),
              targetKind: str(m.targetKind) || null,
            }))
        : null;
    const roleCount = roles ? roles.length : null;
    const memberCount = firstNumber(row.memberCount, row.counts?.total, roleCount);
    const openDecisions = firstNumber(row.openDecisions);
    const failing = firstNumber(row.failing, row.counts?.failing);

    let turnRows = null;
    if (turnInfo) {
      if (hasFleetIds) turnRows = turnInfo.rows.filter((r) => str(r.fleetId) === id);
      else if (singleSpecId) turnRows = id === singleSpecId ? turnInfo.rows : null;
      else if (teamCount === 1) turnRows = turnInfo.rows;
    }
    const recentActivity = turnRows ? summarizeTurns(turnRows, turnInfo.truncated) : null;

    return {
      id,
      name,
      state: str(row.state) || null,
      memberCount,
      openDecisions,
      failing,
      roles,
      roleCount,
      recentActivity,
      source: rosterSource,
    };
  });

  return {
    ok: true,
    readable: true,
    empty: false,
    answer: formatAnswer(teams, stale, asOf),
    teams,
    as_of: asOf,
    stale,
    stale_notice: staleNotice,
    sources,
  };
}