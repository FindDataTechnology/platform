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
//   changes  — [{ changeId, repo, gate: { verdict, checks }, gateVerdict,
//              reviewVerdict }]  (gate verdicts; `repo: null` = this repo, a
//              repo id = read from that repo). TWO faces per change:
//                · `gateVerdict`   执行面 — the lane's `task.gate*` self-check;
//                · `reviewVerdict` 审核面 — the reviewer's newest `wave_reviews`
//                  row (null = never reviewed, which stays neutral).
//              A block on EITHER face blocks the change; `verified` needs both
//              clear (openspec: tide-board-gate-verdict-source).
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
/**
 * Review verdicts that mean "the reviewer rejected the change" — the 审核面.
 * A reviewer block is a conclusion until a re-review passes; it is never
 * outvoted by a lane-side `task.gate` pass (openspec:
 * tide-board-gate-verdict-source; measured 2026-12-12: the board printed pass
 * while the newest `wave_reviews` row was block and `tide admit` refused).
 */
const FAILING_REVIEW = new Set(["block", "fail"]);

import { scenarioHash, storyScenarioId } from "./blueprint-rules.js";
import { summarizeBoardAcceptance } from "./story-acceptance-audit.js";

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
 * The reviewer's face of one change: `pass` | `block` | null (never reviewed).
 *
 * Two sources put it here: the board row computed it from `wave_reviews`
 * (`reviewVerdict`), or a caller passed a `review` object. `null` is neutral —
 * a change with no review card must not read as rejected, or every legacy
 * change would fall out of `verified` the day this field appeared.
 */
function reviewVerdictOf(change) {
  const direct = change?.reviewVerdict ?? change?.review?.verdict ?? null;
  if (typeof direct !== "string") return null;
  const verdict = direct.trim();
  return verdict || null;
}

/** Why the reviewer blocked it — surfaced on the board, never swallowed. */
function reviewReasonsOf(change) {
  // The board row carries the review inside `gate` (gatesFromLedger composes
  // it there); a hand-built caller may pass `review` at the top level.
  const review = change?.review ?? change?.gate?.review ?? null;
  return asArray(review?.reasons).map((r) => String(r ?? "")).filter(Boolean);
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

/** A change row's repo id (`null` = the blueprint's own repo). */
function repoOfChange(change) {
  const repo = change?.repo;
  if (repo === undefined || repo === null) return null;
  const id = String(repo).trim();
  return id ? id : null;
}

/** `repoId::changeId` — the gate key that keeps two repos' same-id gates apart. */
export function repoChangeKey(repoId, changeId) {
  return `${repoId}::${changeId}`;
}

/**
 * The verdict for one story.
 *
 * Precedence is deliberate:
 *   1. `draft` — a story nobody approved cannot be verified by data alone;
 *   2. `blocked` — any linked change failed a judged check on EITHER face
 *      (gate fail or reviewer block; fail is loudest);
 *   3. `ready` — everything else that is not fully green, always WITH reasons
 *      (no linked change / a change never judged / evidence missing / device
 *      tail unverified / repo unreadable / gate ownership ambiguous);
 *   4. `verified` — all gate faces pass, all review faces that exist pass, all
 *      scenarios covered by un-stale evidence.
 *
 * Cross-repo (openspec: tide-cross-repo-story-links D5). A story may declare
 * the repos its changes live in via `story.links.repos[]` (repo ids). A change
 * row carries `repo` (`null` = this repo). Resolution is 本仓优先 then the
 * story's OWN declared repos in declaration order — another story's `repos`
 * must never widen this one's search space. Two declared repos holding the
 * same change id is not guessed at: `gateVerdict: null` + reason
 * `gate_ambiguous`. `unresolvedRepos` (ids the caller could not read) keeps the
 * story out of `verified`: a repo we did not read is not a repo we cleared.
 */
export function storyVerdict(story, { changes = [], tasks = [], evidence = [], criteriaUpdatedAt = null, unresolvedRepos = [] } = {}) {
  const storyId = typeof story?.id === "string" ? story.id.trim() : "";
  const declaredStatus = typeof story?.status === "string" ? story.status : null;
  const reasons = [];

  const linkedIds = [...new Set(asArray(story?.links?.changes).map((c) => String(c).trim()).filter(Boolean))];
  // story.links.repos — the per-story cross-repo locator (design D2). Shape is
  // validated by validateStory; here we only use well-shaped ids.
  const declaredRepos = [...new Set(
    asArray(story?.links?.repos).map((r) => String(r ?? "").trim()).filter(Boolean),
  )];
  const unresolved = new Set(asArray(unresolvedRepos).map((r) => String(r ?? "").trim()).filter(Boolean));
  const unresolvedForStory = declaredRepos.filter((r) => unresolved.has(r));

  // Two levels: this repo's rows (repo null) and one bucket per repo id. A
  // Map.set overwrite keeps the LAST row of an id in input order — the same
  // "history re-archive keeps the last" rule the open+archive loader uses.
  const localById = new Map();
  const repoById = new Map();
  for (const change of asArray(changes)) {
    const id = String(change?.changeId ?? change?.change_id ?? "").trim();
    if (!id) continue;
    const repo = repoOfChange(change);
    if (repo === null) {
      localById.set(id, change);
      continue;
    }
    if (!repoById.has(repo)) repoById.set(repo, new Map());
    repoById.get(repo).set(id, change);
  }

  /** This story's own search space: this repo first, then its declared repos. */
  const resolveChange = (changeId) => {
    const local = localById.get(changeId) ?? null;
    if (local) return { change: local, repo: null, ambiguousRepos: [] };
    const hits = declaredRepos.filter((repo) => repoById.get(repo)?.has(changeId));
    if (hits.length > 1) return { change: null, repo: null, ambiguousRepos: hits };
    if (hits.length === 1) return { change: repoById.get(hits[0]).get(changeId), repo: hits[0], ambiguousRepos: [] };
    return { change: null, repo: null, ambiguousRepos: [] };
  };

  const linkedChanges = linkedIds.map((changeId) => {
    const { change, repo, ambiguousRepos } = resolveChange(changeId);
    const ambiguous = ambiguousRepos.length > 1;
    const repoUnresolved = !change && !ambiguous && unresolvedForStory.length > 0;
    const gateVerdict = ambiguous || repoUnresolved ? null : gateVerdictOf(change);
    return {
      changeId,
      // Which repo the row was read from (null = this repo) and the composite
      // key that keeps two repos' same-id changes apart.
      repo,
      repoChangeKey: repo ? repoChangeKey(repo, changeId) : null,
      known: Boolean(change),
      gateVerdict,
      // 审核面 — the reviewer's verdict, kept apart from the lane's gate: the
      // two faces judge different things and `verified` requires both to pass.
      reviewVerdict: ambiguous || repoUnresolved ? null : reviewVerdictOf(change),
      reviewReasons: ambiguous || repoUnresolved ? [] : reviewReasonsOf(change),
      status: change?.status ?? null,
      failingChecks: failingChecksOf(change),
      // Why this row has no verdict: a repo we could not read, or an id that
      // two declared repos both claim. Never softened into "未判" silently.
      ambiguousRepos,
      repoUnresolved,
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
  // YAML parses an unquoted `updated: 2026-12-22` into a Date at 00:00Z, so the
  // date-only convention never reached here as "YYYY-MM-DD" when the blueprint
  // went through the YAML loader: String(Date) is "Tue Dec 22 2026 08:00:00
  // GMT+0800 …" and toJSON is "2026-12-22T00:00:00.000Z" — neither matched the
  // /^\d{4}-\d{2}-\d{2}$/ test, so the same-day widening was skipped and
  // evidence from 01:37 local on the update day read stale_time until 08:00
  // local (measured 2026-12-22: tide-dashboard updated 12-22, batch1 evidence
  // → 24 scenarios uncovered). Recognise a midnight-UTC stamp (Date / ISO /
  // String(Date) forms) as the SAME date-only convention.
  const utcMidnightDay = (t) =>
    t instanceof Date && Number.isFinite(t.valueOf()) && t.getUTCHours() === 0 && t.getUTCMinutes() === 0 && t.getUTCSeconds() === 0 && t.getUTCMilliseconds() === 0
      ? t.toISOString().slice(0, 10)
      : null;
  const yamlDateOnlyRaw = (() => {
    if (/^\d{4}-\d{2}-\d{2}$/.test(criteriaRaw)) return criteriaRaw;
    if (criteriaUpdatedAt instanceof Date) return utcMidnightDay(criteriaUpdatedAt);
    const iso = /^(\d{4}-\d{2}-\d{2})T00:00:00(?:\.0+)?Z$/.exec(criteriaRaw);
    if (iso) return iso[1];
    // String(Date) ("Tue Dec 22 2026 08:00:00 GMT+0800 …") — parse, then require 00:00:00.000 UTC.
    const parsed = new Date(criteriaRaw);
    return Number.isFinite(parsed.valueOf()) ? utcMidnightDay(parsed) : null;
  })();
  const criteriaDayOnly = Boolean(yamlDateOnlyRaw);
  const criteriaAtMs = (() => {
    if (criteriaDayOnly) {
      const [y, m, d] = yamlDateOnlyRaw.split("-").map(Number);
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

  const failedChanges = linkedChanges.filter(
    (c) => FAILING_GATE.has(String(c.gateVerdict ?? "")) || FAILING_REVIEW.has(String(c.reviewVerdict ?? "")),
  );
  const ambiguous = linkedChanges.filter((c) => asArray(c.ambiguousRepos).length > 1);
  const repoUnreadable = linkedChanges.filter((c) => c.repoUnresolved === true);
  const unjudged = linkedChanges.filter((c) => {
    if (asArray(c.ambiguousRepos).length > 1 || c.repoUnresolved === true) return false; // reported separately
    if (FAILING_REVIEW.has(String(c.reviewVerdict ?? ""))) return false; // reported in change_failed
    const v = c.gateVerdict;
    // 已归档 + 无判词 = 台账建立前的存量归档（人工验收过），不算未判。
    // 有判词的归档照常按判词走（fail/block 仍是红）。
    if (c.status === "archived" && v === null) return false;
    return v === null || UNJUDGED_GATE.has(String(v));
  });
  const envGated = linkedChanges.filter((c) => String(c.gateVerdict ?? "") === "env_gated_pending");
  const missingEvidence = scenarios.filter((s) => !s.covered).map((s) => s.id);

  if (declaredStatus === "draft") reasons.push({ code: "not_approved", message: "story 仍是 draft（未批），数据再绿也不算 verified" });
  if (failedChanges.length) {
    // Name WHICH face judged red: a reviewer block sends the reader to the
    // review, a gate failure to the failing checks — pointing at the wrong one
    // is how "the gate passed, why is this blocked?" gets asked a second time.
    const describeFail = (c) => {
      if (FAILING_REVIEW.has(String(c.reviewVerdict ?? ""))) {
        const why = c.reviewReasons.length ? `：${c.reviewReasons.join("；")}` : "";
        return `${c.changeId}（审核 ${c.reviewVerdict}${why}）`;
      }
      const why = c.failingChecks.length ? c.failingChecks.join("/") : String(c.gateVerdict ?? "");
      return `${c.changeId}（${why}）`;
    };
    reasons.push({
      code: "change_failed",
      message: `关联 change 判红：${failedChanges.map(describeFail).join(", ")}`,
      changeIds: failedChanges.map((c) => c.changeId),
      reviewBlocked: failedChanges
        .filter((c) => FAILING_REVIEW.has(String(c.reviewVerdict ?? "")))
        .map((c) => c.changeId),
    });
  }
  if (linkedChanges.length === 0) reasons.push({ code: "no_linked_change", message: "没有关联 change——故事还没有落地载体" });
  // A repo the caller could not read is NOT a cleared repo (design D5/V11):
  // the story stays ready instead of quietly passing on the rows we happened
  // to have.
  if (unresolvedForStory.length) {
    reasons.push({
      code: "STORY_LINK_REPO_UNRESOLVED",
      message: `links.repos 声明的 repo 读不到：${unresolvedForStory.join("、")}——没读过的仓不算通过，故事不判绿`,
      repos: unresolvedForStory,
    });
  }
  for (const c of ambiguous) {
    reasons.push({
      code: "gate_ambiguous",
      message: `gate 归属不明：change「${c.changeId}」同时出现在 ${c.ambiguousRepos.join("、")}——不猜，收窄 links.repos 或对齐远端`,
      changeId: c.changeId,
      repos: c.ambiguousRepos,
    });
  }
  for (const c of repoUnreadable) {
    reasons.push({
      code: "STORY_LINK_REPO_UNRESOLVED",
      message: `change「${c.changeId}」只能在读不到的 repo 里找（${unresolvedForStory.join("、")}）——保持 ready，不冒充通过`,
      changeId: c.changeId,
      repos: unresolvedForStory,
    });
  }
  for (const c of unjudged) {
    if (String(c.gateVerdict ?? "") === "env_gated_pending") continue; // reported separately
    reasons.push({
      code: c.known ? "change_not_passed" : "change_unknown",
      message: c.known
        ? `change「${c.changeId}」${c.repo ? `@${c.repo}` : ""} gate 未 pass（${c.gateVerdict ?? "未判"}）`
        : `change「${c.changeId}」不在台账里（未派发或已归档）——搜索空间：${["本仓", ...declaredRepos.map((r) => (unresolved.has(r) ? `${r}（读不到）` : r))].join(" / ")}`,
      changeId: c.changeId,
      repo: c.repo ?? null,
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
    // 存量归档（台账建立前，无判词）视同 pass——归档动作=人工验收；有判词的
    // 归档仍按判词（fail 已在 failedChanges 拦下）。
    && linkedChanges.every((c) => String(c.gateVerdict ?? "") === "pass" || (c.status === "archived" && c.gateVerdict === null))
    // 审核面 also has to be clear: never reviewed (null) stays neutral, a
    // review pass is required to be pass, and a block already landed in
    // failedChanges above (both faces must pass — 用户纪律: gate pass ≠
    // reviewer verdict, so one face alone is not "verified").
    && linkedChanges.every((c) => c.reviewVerdict === null || String(c.reviewVerdict) === "pass")
    && scenarios.length > 0
    && missingEvidence.length === 0
    && ambiguous.length === 0
    && unresolvedForStory.length === 0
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
    // Additive (D5/D7): which declared repos could not be read, so a reader can
    // tell "no relation" from "did not look".
    repoUnresolved: unresolvedForStory,
  };
}

// ── board document (CLI --json AND dashboard fetch the same shape) ─────────

/**
 * One blueprint → the board payload both faces render (task 4.3/5.x/6.2).
 * The dashboard never recomputes verdicts: it renders exactly these rows.
 *
 * `unresolvedRepos` (repo ids the caller could not read) is threaded through
 * per story so a board built while a sibling repo is missing stays honest:
 * `gateVerdict: null`, reason `STORY_LINK_REPO_UNRESOLVED`, never verified.
 *
 * `declarations` (optional) = [{ storyId, scenarioId }] from all changes'
 * acceptance.yaml — feeds the per-story "可验证度" column (declared/total).
 * When absent, `scenarioCoverage: null` (do not claim 0/total).
 */
export function boardDocument({ product = null, blueprint = {}, changes = [], tasks = [], evidence = [], generatedAt = null, unresolvedRepos = [], declarations = null } = {}) {
  const stories = asArray(blueprint?.user_stories).map((story) => {
    // `blueprint.updated` is the story contract's own "criteria last changed"
    // stamp; evidence older than it cannot prove the current wording.
    const verdict = storyVerdict(story, {
      changes,
      tasks,
      evidence: evidenceForStory(evidence, story),
      criteriaUpdatedAt: blueprint?.updated ?? null,
      unresolvedRepos,
    });
    // Optional: declared/total scenarios from acceptance.yaml declarations
    const scenarioCoverage = declarations ? scenarioCoverageOf(story, declarations) : null;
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
      changes: verdict.changes.map((c) => ({
        changeId: c.changeId,
        // Additive: a cross-repo change row names its repo (`null` = this repo)
        // so the CLI can print `changeId:verdict@repo` without a second lookup.
        repo: c.repo ?? null,
        repoChangeKey: c.repoChangeKey ?? null,
        gateVerdict: c.gateVerdict,
        // 审核面, side by side with the gate: a row can carry
        // `gateVerdict: pass` + `reviewVerdict: block` and the story is blocked.
        reviewVerdict: c.reviewVerdict ?? null,
        reviewReasons: c.reviewReasons ?? [],
        failingChecks: c.failingChecks,
        ambiguousRepos: c.ambiguousRepos ?? [],
      })),
      scenarios: verdict.scenarios.map((s) => ({ id: s.id, covered: s.covered, evidence: s.evidence })),
      missingEvidence: verdict.missingEvidence,
      reasons: verdict.reasons,
      repoUnresolved: verdict.repoUnresolved ?? [],
      scenarioCoverage,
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
    // Additive: declaration coverage summary (acceptance.yaml ↔ blueprint
    // scenarios). available:false when declarations were not supplied, so the
    // dashboard renders "未知" instead of a fake 0%.
    acceptance: summarizeBoardAcceptance(stories),
    stories,
  };
}

/** Pure helper: per-story declared/total scenarios. Exported for CLI wiring. */
export function scenarioCoverageOf(story, declarations = []) {
  const storyId = String(story?.id ?? "").trim();
  const declared = new Set(
    (Array.isArray(declarations) ? declarations : [])
      .filter((d) => String(d?.storyId ?? "").trim() === storyId)
      .map((d) => String(d?.scenarioId ?? "").trim())
      .filter(Boolean),
  );
  const scenarioIds = (Array.isArray(story?.acceptance) ? story.acceptance : [])
    .map((sc, i) => String(sc?.id ?? `A${i + 1}`).trim());
  return { total: scenarioIds.length, declared: scenarioIds.filter((id) => declared.has(id)).length, missing: scenarioIds.filter((id) => !declared.has(id)) };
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
  const seen = new Set();
  const push = (entry) => {
    const key = `${entry.storyId}\u0000${entry.scenarioId}\u0000${entry.changeId}\u0000${entry.kind}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(entry);
  };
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
    push({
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
  // CI / verify-evidence bundles: a PASSING bundle scenario that explicitly
  // names its acceptance coverage (`scenario.acceptance = ["story.scenario"]`)
  // is story evidence just like a green acceptance item. Only the gated check
  // counts (status === "pass"); a bundle on disk alone proves nothing here.
  const bundleCheck = asArray(gate?.checks).find((c) => c?.id === "verify-evidence-bundle");
  if (bundleCheck?.status === "pass") {
    const evidence = bundleCheck.evidence && typeof bundleCheck.evidence === "object" ? bundleCheck.evidence : {};
    for (const ref of asArray(evidence.storyEvidence)) {
      const storyId = String(ref?.storyId ?? "").trim();
      const scenarioId = String(ref?.scenarioId ?? "").trim();
      if (!storyId || !scenarioId) continue;
      push({
        storyId,
        scenarioId,
        changeId,
        kind: "verify-evidence-bundle",
        path: ref?.path ?? evidence.bundleRel ?? null,
        at: ref?.at ?? evidence.executedAt ?? gate?.settledAt ?? at,
      });
    }
  }
  return out;
}
