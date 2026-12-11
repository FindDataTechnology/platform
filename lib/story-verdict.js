// Story-level verdict — the aggregator ABOVE the task gate
// (openspec: story-driven-blueprint 4.x, capability `user-story-acceptance`).
//
// The gate (`server/tide-gate.js`) judges ONE task: file whitelist, CI,
// acceptance, openspec. It is a stable four-check contract and this module does
// NOT touch it. What was missing is the layer above: "did this USER STORY get
// verified?" — a question no task row can answer, because a story may span two
// changes (one back, one front) and each change has its own gate.
//
// So `storyVerdict` is a pure function over four plain inputs:
//
//   story    — one `user_stories[]` entry from the product blueprint
//   changes  — [{ changeId, gate: { verdict, checks } }]  (gate verdicts)
//   tasks    — [{ taskId, changeId, status }]             (optional context)
//   evidence — [{ storyId, scenarioId, criteriaHash, path, ... }]
//
// and it returns verified | blocked | ready | draft. `verified` is TRUE only
// when every linked change's gate passed AND every Given/When/Then scenario
// carries evidence whose `criteriaHash` still matches the scenario. That hash
// is what makes "tighten a then ⇒ old evidence stops counting" mechanical
// instead of a promise (task 4.x / spec 改验收即失效).
//
// Zero deps on purpose: the CLI, the dashboard and the unit lane all import
// this one file, so the three faces cannot drift (task 4.3).

export const BOARD_SCHEMA = "blueprint-board/v1";
export const STORY_VERDICT_SCHEMA = "story-verdict/v1";

export const VERDICTS = Object.freeze(["verified", "blocked", "ready", "draft"]);

/** Gate verdicts that mean "a judged check failed" — never softened. */
const FAILING_GATE = new Set(["block", "fail"]);
/** Gate verdicts that are not a pass and not a fail: the change was not judged. */
const UNJUDGED_GATE = new Set(["unknown", "env_gated_pending"]);

import { scenarioHash, storyScenarioId } from "./blueprint-rules.js";

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

function gateVerdictOf(change) {
  if (!change) return null;
  const direct = change.gateVerdict ?? change.verdict ?? null;
  if (typeof direct === "string") return direct;
  const gate = change.gate;
  if (typeof gate === "string") return gate;
  if (gate && typeof gate === "object" && typeof gate.verdict === "string") return gate.verdict;
  return null;
}

function failingChecksOf(change) {
  const checks = asArray(change?.gate?.checks);
  return checks.filter((c) => c?.status === "fail").map((c) => String(c.id ?? "?"));
}

/**
 * Evidence entries carry the judgement they proved. Two ways to prove it:
 *
 *   · `criteriaHash` — the producer froze the scenario text it verified. A
 *     later edit to `given/when/then` changes the hash and the entry stops
 *     counting (the strongest form; sidecar probes use it).
 *   · `at` newer than the blueprint's `updated` — the gate ran after the
 *     criteria last changed. A gate acceptance item knows it passed
 *     `S1.A1`, not what the prose was, so time-ordering is the honest test.
 *
 * Anything else is unbound: reported, never counted ("unknown ≠ pass").
 */
function evidenceValidity(entry, hash, criteriaAtMs, evidenceIsNewer = null) {
  if (entry.criteriaHash) return entry.criteriaHash === hash ? "hash" : "stale_hash";
  const at = Date.parse(entry.at ?? "");
  if (!Number.isFinite(at) || !Number.isFinite(criteriaAtMs)) return "unbound";
  const newer = typeof evidenceIsNewer === "function" ? evidenceIsNewer(at) : at > criteriaAtMs;
  return newer ? "newer" : "stale_time";
}

/**
 * Freeze the CURRENT criteria into an evidence entry. Called by a producer at
 * the moment evidence is written (a probe), never by the reader — stamping at
 * read time would make every old entry match forever.
 */
export function stampEvidence(entries, story) {
  const scenarios = new Map(asArray(story?.acceptance).map((scenario, i) => [storyScenarioId(scenario, i), scenarioHash(scenario)]));
  return asArray(entries).map((entry) => {
    const scenarioId = typeof entry?.scenarioId === "string" ? entry.scenarioId.trim() : "";
    const current = scenarios.get(scenarioId);
    return current ? { ...entry, criteriaHash: entry.criteriaHash ?? current } : { ...entry };
  });
}

/**
 * The verdict for one story.
 *
 * Precedence is deliberate:
 *   1. `draft` — a story nobody approved cannot be verified by data alone;
 *   2. `blocked` — any linked change failed a judged check (fail is loudest);
 *   3. `ready` — everything else that is not fully green, always WITH reasons
 *      (no linked change / a change never judged / evidence missing / device
 *      tail unverified);
 *   4. `verified` — all gates pass, all scenarios covered by un-stale evidence.
 */
export function storyVerdict(story, { changes = [], tasks = [], evidence = [], criteriaUpdatedAt = null } = {}) {
  const storyId = typeof story?.id === "string" ? story.id.trim() : "";
  const declaredStatus = typeof story?.status === "string" ? story.status : null;
  const reasons = [];

  const linkedIds = [...new Set(asArray(story?.links?.changes).map((c) => String(c).trim()).filter(Boolean))];
  const changeById = new Map();
  for (const change of asArray(changes)) {
    const id = String(change?.changeId ?? change?.change_id ?? "").trim();
    if (id) changeById.set(id, change);
  }

  const linkedChanges = linkedIds.map((changeId) => {
    const change = changeById.get(changeId) ?? null;
    const gateVerdict = gateVerdictOf(change);
    return {
      changeId,
      known: Boolean(change),
      gateVerdict,
      status: change?.status ?? null,
      failingChecks: failingChecksOf(change),
      linkedTasks: asArray(tasks).filter((t) => String(t?.changeId ?? "").trim() === changeId).map((t) => ({
        taskId: t?.taskId ?? null,
        status: t?.status ?? null,
        kind: t?.kind ?? null,
      })),
    };
  });

  const index = new Map(); // `${storyId}\u0000${scenarioId}` → entries
  for (const entry of asArray(evidence)) {
    if (!entry || typeof entry !== "object") continue;
    const storyId = typeof entry.storyId === "string" ? entry.storyId.trim() : "";
    const scenarioId = typeof entry.scenarioId === "string" ? entry.scenarioId.trim() : "";
    if (!storyId || !scenarioId) continue;
    const key = `${storyId}\u0000${scenarioId}`;
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(entry);
  }
  // A DATE-ONLY `updated:` (the blueprint convention, "2026-12-12") means "the
  // criteria changed ON that day", not "at 00:00Z". Date.parse reads it as
  // midnight UTC — for local +08:00 users that is 08:00 that day, so evidence
  // produced 00:00–08:00 local was judged stale every single night and
  // verified stories silently dropped back to ready (2026-12-12, measured:
  // a 00:12-local gate event vs updated: 2026-12-12). Widen a date-only stamp
  // to the END of that local day: anything produced during the day the
  // criteria were last edited is still "newer than the criteria".
  // A DATE-ONLY `updated:` (the blueprint convention, "2026-12-12") means "the
  // criteria changed ON that day", not "at 00:00Z". Date.parse reads it as
  // midnight UTC — for local +08:00 users that is 08:00 that day, so evidence
  // produced 00:00–08:00 local was judged stale every single night and
  // verified stories silently dropped back to ready (2026-12-12, measured:
  // a 00:12-local gate event vs updated: 2026-12-12). For a date-only stamp
  // the honest test is DAY granularity: evidence stamped on the SAME local
  // day as the last criteria edit is valid, no matter the time of day.
  const criteriaRaw = String(criteriaUpdatedAt ?? "").trim();
  const criteriaDayOnly = /^\d{4}-\d{2}-\d{2}$/.test(criteriaRaw);
  const criteriaAtMs = (() => {
    if (criteriaDayOnly) {
      const [y, m, d] = criteriaRaw.split("-").map(Number);
      return new Date(y, m - 1, d).getTime(); // local midnight of that day
    }
    const t = Date.parse(criteriaRaw);
    return Number.isFinite(t) ? t : Number.NaN;
  })();
  /** Date-only stamp ⇒ same LOCAL day counts; full timestamp ⇒ strict order. */
  const evidenceIsNewer = (atMs) => {
    if (!criteriaDayOnly) return atMs > criteriaAtMs;
    const a = new Date(atMs);
    const c = new Date(criteriaAtMs);
    return (
      a.getFullYear() > c.getFullYear() ||
      (a.getFullYear() === c.getFullYear() &&
        (a.getMonth() > c.getMonth() || (a.getMonth() === c.getMonth() && a.getDate() >= c.getDate())))
    );
  };

  const scenarios = asArray(story?.acceptance).map((scenario, i) => {
    const id = storyScenarioId(scenario, i);
    const hash = scenarioHash(scenario);
    const candidates = index.get(`${storyId}\u0000${id}`) ?? [];
    const valid = [];
    let staleCount = 0;
    for (const entry of candidates) {
      const validity = evidenceValidity(entry, hash, criteriaAtMs, evidenceIsNewer);
      if (validity === "hash" || validity === "newer") valid.push(entry);
      else staleCount += 1;
    }
    return {
      id,
      hash,
      covered: valid.length > 0,
      evidence: valid.map((e) => ({ path: e.path ?? null, changeId: e.changeId ?? null, kind: e.kind ?? null, at: e.at ?? null })),
      staleEvidenceCount: staleCount,
    };
  });

  const failedChanges = linkedChanges.filter((c) => FAILING_GATE.has(String(c.gateVerdict ?? "")));
  const unjudged = linkedChanges.filter((c) => {
    const v = c.gateVerdict;
    return v === null || UNJUDGED_GATE.has(String(v));
  });
  const envGated = linkedChanges.filter((c) => String(c.gateVerdict ?? "") === "env_gated_pending");
  const missingEvidence = scenarios.filter((s) => !s.covered).map((s) => s.id);

  if (declaredStatus === "draft") reasons.push({ code: "not_approved", message: "story 仍是 draft（未批），数据再绿也不算 verified" });
  if (failedChanges.length) {
    reasons.push({
      code: "change_failed",
      message: `关联 change 判红：${failedChanges.map((c) => `${c.changeId}${c.failingChecks.length ? `（${c.failingChecks.join("/")}）` : ""}`).join(", ")}`,
      changeIds: failedChanges.map((c) => c.changeId),
    });
  }
  if (linkedChanges.length === 0) reasons.push({ code: "no_linked_change", message: "没有关联 change——故事还没有落地载体" });
  for (const c of unjudged) {
    if (String(c.gateVerdict ?? "") === "env_gated_pending") continue; // reported separately
    reasons.push({
      code: c.known ? "change_not_passed" : "change_unknown",
      message: c.known
        ? `change「${c.changeId}」gate 未 pass（${c.gateVerdict ?? "未判"}）`
        : `change「${c.changeId}」不在台账里（未派发或已归档）`,
      changeId: c.changeId,
    });
  }
  if (missingEvidence.length) {
    reasons.push({ code: "evidence_missing", message: `场景缺证据：${missingEvidence.join(", ")}`, scenarioIds: missingEvidence });
  }
  if (envGated.length) {
    reasons.push({
      code: "device_tail_unverified",
      message: `设备尾巴未验（env_gated_pending）：${envGated.map((c) => c.changeId).join(", ")}——保持 ready，不冒充 verified`,
      changeIds: envGated.map((c) => c.changeId),
    });
  }

  let verdict;
  if (declaredStatus === "draft") verdict = "draft";
  else if (failedChanges.length) verdict = "blocked";
  else if (
    linkedChanges.length > 0
    && linkedChanges.every((c) => String(c.gateVerdict ?? "") === "pass")
    && scenarios.length > 0
    && missingEvidence.length === 0
  ) verdict = "verified";
  else verdict = "ready";

  return {
    schema: STORY_VERDICT_SCHEMA,
    storyId,
    verdict,
    declaredStatus,
    // A hand-written `status: verified` that the data does not support is
    // reported, not obeyed (spec: verified 不可手改).
    tampered: declaredStatus === "verified" && verdict !== "verified",
    reasons,
    changes: linkedChanges,
    scenarios,
    missingEvidence,
    failedChanges: failedChanges.map((c) => c.changeId),
    envGatedPending: envGated.map((c) => c.changeId),
  };
}

// ── board document (CLI --json AND dashboard fetch the same shape) ─────────

/**
 * One blueprint → the board payload both faces render (task 4.3/5.x/6.2).
 * The dashboard never recomputes verdicts: it renders exactly these rows.
 */
export function boardDocument({ product = null, blueprint = {}, changes = [], tasks = [], evidence = [], generatedAt = null } = {}) {
  const stories = asArray(blueprint?.user_stories).map((story) => {
    // `blueprint.updated` is the story contract's own "criteria last changed"
    // stamp; evidence older than it cannot prove the current wording.
    const verdict = storyVerdict(story, {
      changes,
      tasks,
      evidence: evidenceForStory(evidence, story),
      criteriaUpdatedAt: blueprint?.updated ?? null,
    });
    return {
      id: verdict.storyId,
      title: typeof story?.title === "string" ? story.title : null,
      asA: story?.as_a ?? null,
      iWant: story?.i_want ?? null,
      soThat: story?.so_that ?? null,
      roles: asArray(story?.roles),
      domains: asArray(story?.domains),
      verdict: verdict.verdict,
      declaredStatus: verdict.declaredStatus,
      tampered: verdict.tampered,
      changes: verdict.changes.map((c) => ({ changeId: c.changeId, gateVerdict: c.gateVerdict, failingChecks: c.failingChecks })),
      scenarios: verdict.scenarios.map((s) => ({ id: s.id, covered: s.covered, evidence: s.evidence })),
      missingEvidence: verdict.missingEvidence,
      reasons: verdict.reasons,
    };
  });
  return {
    schema: BOARD_SCHEMA,
    generatedAt: generatedAt ?? null,
    product: {
      id: product?.id ?? null,
      name: product?.name ?? null,
      vision: blueprint?.vision ?? null,
      version: blueprint?.version ?? null,
    },
    kpis: summarizeBoard(stories),
    stories,
  };
}

/** Evidence entries this story names — the rest belong to sibling stories. */
export function evidenceForStory(evidence, story) {
  const storyId = String(story?.id ?? "").trim();
  return asArray(evidence).filter((e) => String(e?.storyId ?? "").trim() === storyId);
}

export function summarizeBoard(stories) {
  const counts = { verified: 0, blocked: 0, ready: 0, draft: 0 };
  for (const row of asArray(stories)) {
    const v = String(row?.verdict ?? "ready");
    if (v in counts) counts[v] += 1;
  }
  const total = asArray(stories).length;
  return {
    total,
    ...counts,
    // Rounded to 3 decimals so the KPI reads the same in CLI text, JSON and the
    // dashboard (a float that prints 0.6666666666666666 in three places is how
    // "same source" stops being believable).
    verifiedRatio: total ? Math.round((counts.verified / total) * 1000) / 1000 : 0,
  };
}

/** FilterBar dimensions: status / role / domain (task 6.1). */
export function filterStories(rows, { status = "all", role = "all", domain = "all" } = {}) {
  return asArray(rows).filter((row) => {
    if (status && status !== "all" && row?.verdict !== status) return false;
    if (role && role !== "all" && !asArray(row?.roles).includes(role)) return false;
    if (domain && domain !== "all" && !asArray(row?.domains).includes(domain)) return false;
    return true;
  });
}

/**
 * The page's FOUR states, resolved by a pure function so the lane can pin them
 * without a DOM (task 6.1 四态; spec: 不渲染假空表).
 */
export function resolveViewState({ connected = true, loading = false, error = null, board = null } = {}) {
  if (!connected) return "not_connected";
  if (error) return "error";
  if (loading || board === null) return "loading";
  if (!Array.isArray(board?.stories) || board.stories.length === 0) return "empty";
  return "ready";
}

/**
 * Gate acceptance items → story evidence, by the id convention
 * `<storyId>.<scenarioId>` (e.g. `S-blueprint-board.A1`). A change that wants
 * its acceptance run to count toward a story names the scenario; anything else
 * stays task-level evidence and is not stretched into a story claim.
 */
export function evidenceFromGate(changeId, gate, { at = null } = {}) {
  const acceptance = asArray(gate?.checks).find((c) => c?.id === "acceptance");
  const items = asArray(acceptance?.evidence?.items);
  const out = [];
  for (const item of items) {
    if (item?.status !== "pass") continue;
    const id = String(item?.id ?? "");
    const dot = id.indexOf(".");
    if (dot <= 0) continue;
    const storyId = id.slice(0, dot);
    const scenarioId = id.slice(dot + 1);
    if (!storyId || !scenarioId) continue;
    // The gate probe's `evidence` is a human-readable STRING ("command-succeeds
    // …"), except for browser items where it is an object. Only an object can
    // carry `path`/`at`: reading `.at` off a string yields
    // `String.prototype.at` — a function, not a timestamp — which made every
    // gate item "unbound" and left the scenario uncovered. Caught 2026-12-11 by
    // this change's own true run (story-evidence-binding 4.1); the unit test
    // that used a hand-built object never could.
    const proof = item?.evidence && typeof item.evidence === "object" && !Array.isArray(item.evidence)
      ? item.evidence
      : null;
    out.push({
      storyId,
      scenarioId,
      changeId,
      kind: "gate-acceptance",
      path: proof?.path ?? null,
      // When the gate ran. The aggregator compares it with the blueprint's
      // `updated`: evidence older than the criteria cannot prove them.
      at: proof?.at ?? gate?.settledAt ?? at,
    });
  }
  return out;
}
