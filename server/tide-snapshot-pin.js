// ── Snapshot pin predicate (gate-snapshot-pin-discipline 2.1) ───────────────
//
// The gate may adopt a remote CI run as the `ci` verdict. What was never proven
// is that the green run judges THE SAME TREE as the commit being judged.
//
// Vocabulary (the only direction convention in this change):
//   B = snapshot base sha — first line of the snapshot commit,
//       `snapshot: paas <ref> <sha>` (measured) / `snapshot: paas <sha>` (doc)
//   J = the judged commit (the submission being settled / regated)
//
//   equal      B == J                  the green is about this exact commit
//   covers     J is an ancestor of B   tree B contains J's change        → may pass
//   base_of    B is an ancestor of J   the green is about an OLDER tree  → unknown
//   unrelated  neither is an ancestor  the green cannot speak about J    → unknown
//   unproven   a sha is missing/invalid, or the ancestor query cannot answer → unknown
//
// Measured 2026-12-12 in this repo's object store (the case that motivated the
// change): public snapshot e294591eb says `snapshot: paas gitee/main 2440f93fa`,
// and 2440f93fa is an ANCESTOR of collection HEAD d764789bf:
//
//   git merge-base --is-ancestor d764789bf 2440f93fa  → rc=1
//   git merge-base --is-ancestor 2440f93fa d764789bf  → rc=0   (base_of)
//
// So the green covers an OLDER tree. The reverse assumption ("a later snapshot
// must cover") is false; only a proven J ≤ B may turn a snapshot run into a
// verdict. Proof is a real git ancestor query (makeGitIsAncestor below) — a
// commit-message prefix hit (mapThroughSnapshot) is never a substitute: it only
// answers "some message mentions this sha", and a 7-char prefix can name a
// different commit.
//
// Consumers: scripts/tide-regate.mjs (2.2, hard gate + exit 2),
// server/tide-gate-probes.js / tide-dispatch.js (2.3, branch_point fallback).
//
// Run: node --test server/tide-snapshot-pin.test.js
import { spawnSync } from "node:child_process";

const SHA_RE = /^[0-9a-f]{7,40}$/;
// Documented contract (docs/opensource-release.md): `snapshot: paas <真sha>`;
// measured real slices carry the ref slot too: `snapshot: paas gitee/main <sha>`.
// Both forms are accepted; the ref slot (gitee/main, origin/main, HEAD) never
// participates in the judgement.
const SNAPSHOT_SUBJECT_ONE_TOKEN_RE = /^snapshot:\s*paas\s+([0-9a-f]{7,40})\b/i;
const SNAPSHOT_SUBJECT_TWO_TOKEN_RE = /^snapshot:\s*paas\s+\S+\s+([0-9a-f]{7,40})\b/i;

/** All relation labels this predicate can produce. */
export const SNAPSHOT_RELATIONS = ["equal", "covers", "base_of", "unrelated", "unproven"];

/** Relation labels that let a snapshot CI run judge the commit (J ≤ B). */
export const COVERING_RELATIONS = ["equal", "covers"];

function normShaOf(value) {
  if (typeof value !== "string") return null;
  const sha = value.trim().toLowerCase();
  return SHA_RE.test(sha) ? sha : null;
}

function shortOf(sha) {
  return String(sha ?? "?").slice(0, 9);
}

function missingShas({ judgedSha, snapshotBaseSha, baseLabel = "snapshotBaseSha" }) {
  const missing = [];
  if (!judgedSha) missing.push("judgedSha");
  if (!snapshotBaseSha) missing.push(baseLabel);
  return missing;
}

function callOracle(isAncestor, ancestorSha, descendantSha) {
  try {
    const answer = isAncestor(ancestorSha, descendantSha);
    return answer === true || answer === false ? answer : null;
  } catch {
    return null;
  }
}

/**
 * Prove how the judged commit J relates to the snapshot base B.
 *
 * `isAncestor(ancestor, descendant)` returns true | false | null (null = the
 * query could not answer: missing object, git unavailable, timeout). The
 * predicate is pure; callers inject a real oracle, e.g. makeGitIsAncestor().
 *
 * Only `equal` and `covers` carry `ok: true`. `base_of` is reported, never
 * accepted: it is exactly the measured failure shape (an older tree passed).
 * The covering proof is the forward query alone (J ≤ B); the reverse query is
 * asked only to label `equal` vs `covers`, and an unanswered reverse query
 * never downgrades an already-answered forward `true`.
 *
 * @returns {{ relation: string, ok: boolean, reason: string }}
 */
export function snapshotRelation({ judgedSha, snapshotBaseSha, isAncestor } = {}) {
  const judged = normShaOf(judgedSha);
  const base = normShaOf(snapshotBaseSha);
  const missing = missingShas({ judgedSha: judged, snapshotBaseSha: base });
  if (missing.length > 0) {
    return {
      relation: "unproven",
      ok: false,
      reason: `cannot prove snapshot relation: ${missing.join(" and ")} missing or not a hex sha (7-40)`,
    };
  }
  if (judged === base) {
    return {
      relation: "equal",
      ok: true,
      reason: `snapshot base ${shortOf(base)} is the judged commit ${shortOf(judged)}`,
    };
  }
  if (typeof isAncestor !== "function") {
    return {
      relation: "unproven",
      ok: false,
      reason: `cannot prove snapshot relation between judged ${shortOf(judged)} and base ${shortOf(base)}: no ancestor oracle`,
    };
  }
  // J ≤ B: tree B contains J's change — the one direction that may pass, and
  // exactly the proof the spec names (`git merge-base --is-ancestor <J> <B>`
  // returns 0). One answered `true` here decides the verdict on its own.
  const judgedInBase = callOracle(isAncestor, judged, base);
  if (judgedInBase === null) {
    return {
      relation: "unproven",
      ok: false,
      reason: `ancestor query unavailable for judged ${shortOf(judged)} vs snapshot base ${shortOf(base)} (object missing or git failed)`,
    };
  }
  if (judgedInBase === true) {
    // The covering proof already stands. The reverse question only tells
    // "same commit under two spellings" (equal) from a strict ancestor
    // (covers); both are covering under the spec's ≤ notation, so an
    // unanswered reverse query can leave the label at `covers` — it cannot
    // weaken a proof git already gave.
    const baseInJudged = callOracle(isAncestor, base, judged);
    if (baseInJudged === true) {
      return {
        relation: "equal",
        ok: true,
        reason: `snapshot base ${shortOf(base)} and judged ${shortOf(judged)} resolve to the same commit`,
      };
    }
    return {
      relation: "covers",
      ok: true,
      reason: `judged ${shortOf(judged)} is an ancestor of snapshot base ${shortOf(base)} (J ≤ B); equality not confirmed, the ≤ reading holds either way`,
    };
  }
  // Forward answer false: J is NOT an ancestor of B, so nothing here may pass.
  // Only the reverse direction can classify the refusal — base_of (the green is
  // about an OLDER tree, the measured 2026-12-12 shape) vs unrelated. If that
  // query cannot answer, the honest label is `unproven`: calling it `unrelated`
  // would state a fact the oracle never returned.
  const baseInJudged = callOracle(isAncestor, base, judged);
  if (baseInJudged === null) {
    return {
      relation: "unproven",
      ok: false,
      reason: `ancestor query unavailable for snapshot base ${shortOf(base)} vs judged ${shortOf(judged)} (object missing or git failed); neither direction is proven`,
    };
  }
  if (baseInJudged === true) {
    return {
      relation: "base_of",
      ok: false,
      reason: `snapshot base ${shortOf(base)} is an ancestor of judged ${shortOf(judged)} (B ≤ J): the green covers an older tree, not the judged commit`,
    };
  }
  return {
    relation: "unrelated",
    ok: false,
    reason: `judged ${shortOf(judged)} and snapshot base ${shortOf(base)} are unrelated (neither is an ancestor)`,
  };
}

/**
 * Prove the weaker dispatch fallback relation: the repo's pushed baseline B is
 * an ancestor of the judged commit J (B ≤ J). A green on B only says "the tree
 * the task branched from passed CI" — it is labelled `branch_point`, never
 * `covers`, and it must never be rendered as one.
 *
 * @returns {{ relation: "branch_point"|"unrelated"|"unproven", ok: boolean, reason: string }}
 */
export function branchPointProof({ baseSha, judgedSha, isAncestor } = {}) {
  const base = normShaOf(baseSha);
  const judged = normShaOf(judgedSha);
  const missing = missingShas({ judgedSha: judged, snapshotBaseSha: base, baseLabel: "baseSha" });
  if (missing.length > 0) {
    return {
      relation: "unproven",
      ok: false,
      reason: `cannot prove branch point: ${missing.join(" and ")} missing or not a hex sha (7-40)`,
    };
  }
  if (base === judged) {
    return {
      relation: "branch_point",
      ok: true,
      reason: `pushed base ${shortOf(base)} is the judged commit ${shortOf(judged)}`,
    };
  }
  if (typeof isAncestor !== "function") {
    return {
      relation: "unproven",
      ok: false,
      reason: `cannot prove branch point between base ${shortOf(base)} and judged ${shortOf(judged)}: no ancestor oracle`,
    };
  }
  const baseInJudged = callOracle(isAncestor, base, judged);
  if (baseInJudged === true) {
    return {
      relation: "branch_point",
      ok: true,
      reason: `pushed base ${shortOf(base)} is an ancestor of judged ${shortOf(judged)} (B ≤ J)`,
    };
  }
  if (baseInJudged === false) {
    return {
      relation: "unrelated",
      ok: false,
      reason: `pushed base ${shortOf(base)} is not an ancestor of judged ${shortOf(judged)} (parallel rewrite)`,
    };
  }
  return {
    relation: "unproven",
    ok: false,
    reason: `ancestor query unavailable for base ${shortOf(base)} vs judged ${shortOf(judged)} (object missing or git failed)`,
  };
}

/**
 * Read the snapshot base sha out of a snapshot commit message. Only the subject
 * (first line) is a snapshot contract; a body line that happens to mention one
 * is not. Accepts both documented/measured shapes:
 *
 *   snapshot: paas 2440f93fa                      (docs/opensource-release.md)
 *   snapshot: paas gitee/main 2440f93fa           (measured real slices)
 *
 * A literal HEAD (or any non-hex token) in the sha slot yields null — that
 * snapshot is unmappable and must not invent a base.
 *
 * @param {unknown} message
 * @returns {string|null} lowercase sha, or null
 */
export function parseSnapshotBaseFromMessage(message) {
  if (typeof message !== "string") return null;
  const firstLine = message.replace(/\r\n?/g, "\n").split("\n", 1)[0].trim();
  // Two-token form first: if the ref slot happens to look like a sha
  // (`snapshot: paas deadbeef <sha>`), the ref must still not become the base —
  // only the token after the ref participates in the judgement.
  const hit = SNAPSHOT_SUBJECT_TWO_TOKEN_RE.exec(firstLine) ?? SNAPSHOT_SUBJECT_ONE_TOKEN_RE.exec(firstLine);
  return hit ? hit[1].toLowerCase() : null;
}

/**
 * Decide what a CI run may say under a proven relation. `run` carries the run's
 * own verdict plus the pin's shas:
 *   { status: "pass"|"fail"|"unknown"|..., snapshotSha, snapshotBaseSha, judgedSha }
 *
 * equal|covers               → the run's own pass/fail, with the four-field pin
 * equal|covers + ok:false    → unknown: an object that disowns its own label
 *                              is self-contradictory and never a verdict
 * base_of|unrelated          → unknown, reason names BOTH shas, pin attached
 * branch_point               → unknown: the fork point is not the judged tree
 * unproven / anything else   → unknown, reason says what is missing
 *
 * A pin whose relation is not covering NEVER yields pass.
 *
 * @returns {{ status: "pass"|"fail"|"unknown", reason: string|null, snapshotPin: object }}
 */
export function ciVerdictForRelation(relation, run = {}) {
  const rel = typeof relation === "string" ? relation : relation?.relation;
  const pin = {
    snapshotSha: run.snapshotSha ?? null,
    snapshotBaseSha: run.snapshotBaseSha ?? null,
    judgedSha: run.judgedSha ?? null,
    relation: rel ?? "unproven",
  };
  const bothShas = `judged ${shortOf(pin.judgedSha)} vs snapshot base ${shortOf(pin.snapshotBaseSha)}`;
  // A snapshotRelation()/branchPointProof() result can be passed in place of the
  // bare label. Its own explanation is what an audit reader needs ("the green
  // covers an older tree"), so it rides along on EVERY non-covering reason — not
  // just the last fallback branch, where an earlier cut of this function kept it.
  const detail = typeof relation === "object" && relation?.reason ? `: ${relation.reason}` : "";
  if (rel === "equal" || rel === "covers") {
    // The object form carries the predicate's own conclusion in `ok`. A label
    // that claims a covering relation while its proof says ok:false is
    // self-contradictory: reading the label alone is the fail-open shape that
    // would let a refused proof become a verdict. Only the bare string (a
    // caller who already decided) is taken at face value.
    if (typeof relation === "object" && relation !== null && relation.ok === false) {
      return {
        status: "unknown",
        reason: `relation object claims ${rel} but disowns it (ok:false) — contradicts its own label; refusing the pass — ${bothShas}${detail}`,
        snapshotPin: pin,
      };
    }
    if (run.status === "pass" || run.status === "fail") {
      // A pass is an ADOPTION, so it must be able to say which tree went green
      // (design Goal 1) and carry the four-field pin (spec Requirement 3). The
      // measured fail-open shape: the production caller flattens the proof into
      // a bare label before filling the pin, and this function used to answer
      // `pass` with snapshotPin {null,null,null,relation:"covers"} — a green no
      // audit reader could reproduce. A FAIL needs no such guard: refusing to
      // adopt is already the safe direction, so it keeps its own verdict.
      if (run.status === "pass") {
        const unnamed = ["snapshotSha", "snapshotBaseSha", "judgedSha"].filter((key) => !pin[key]);
        if (unnamed.length > 0) {
          return {
            status: "unknown",
            reason: `snapshot relation ${rel} proven but the pin cannot name the tree that went green — missing ${unnamed.join(" and ")}; a pass without the four-field pin is not evidence — ${bothShas}${detail}`,
            snapshotPin: pin,
          };
        }
      }
      return { status: run.status, reason: run.reason ?? null, snapshotPin: pin };
    }
    return {
      status: "unknown",
      reason: `snapshot relation ${rel} proven but the CI run carries no verdict (${run.status ?? "missing"}) — ${bothShas}`,
      snapshotPin: pin,
    };
  }
  if (rel === "base_of" || rel === "unrelated") {
    return {
      status: "unknown",
      reason: `snapshot does not cover the judged commit (relation=${rel}) — ${bothShas}${detail}`,
      snapshotPin: pin,
    };
  }
  if (rel === "branch_point") {
    return {
      status: "unknown",
      reason: `branch_point proves only the fork-point tree passed, not the judged tree — ${bothShas}${detail}`,
      snapshotPin: pin,
    };
  }
  const missing = missingShas({ judgedSha: pin.judgedSha, snapshotBaseSha: pin.snapshotBaseSha });
  const what = missing.length > 0 ? `missing ${missing.join(" and ")}` : `ancestor query did not answer (${rel ?? "no relation"})`;
  return {
    status: "unknown",
    reason: `snapshot relation unproven — ${what}; ${bothShas}${detail}`,
    snapshotPin: pin,
  };
}

// Well-known absolute locations to try when PATH is unusable. Measured
// 2026-12-15 in this fleet: the gate shell handed node a PATH of the literal
// string `.$PATH` (not an expansion) plus some sandbox dirs — no `/usr/bin`, so
// `command -v git` was empty. Under that PATH every ancestor query answered
// null, every pin degraded to `unproven`, and the real-data arms of the test
// suite skipped silently while the suite still exited 0. A proof that cannot run
// must surface as a named failure, never as a quiet downgrade.
const GIT_FALLBACK_PATHS = ["/usr/bin/git", "/usr/local/bin/git", "/opt/homebrew/bin/git", "/bin/git"];

/**
 * Resolve a git binary that actually answers `--version`.
 *
 * Order: GIT_BIN override → `git` on PATH → well-known absolute locations.
 * Returns null when nothing answers (the caller decides whether that is a
 * refusal or a hard failure).
 *
 * @param {{ env?: object, exec?: Function }} opts
 * @returns {string|null}
 */
export function resolveGitBinary({ env = process.env, exec = spawnSync } = {}) {
  const override = typeof env?.GIT_BIN === "string" ? env.GIT_BIN.trim() : "";
  const candidates = override ? [override, "git", ...GIT_FALLBACK_PATHS] : ["git", ...GIT_FALLBACK_PATHS];
  for (const candidate of candidates) {
    try {
      if (exec(candidate, ["--version"], { encoding: "utf8", timeout: 10_000 })?.status === 0) return candidate;
    } catch {
      // This candidate is unusable; try the next one.
    }
  }
  return null;
}

/**
 * Build a real ancestor oracle backed by `git merge-base --is-ancestor`.
 * true (exit 0) / false (exit 1) / null (anything else: git missing, object not
 * in this repository, timeout). NEVER guesses.
 *
 * Without an explicit `git`, the binary is resolved (GIT_BIN → PATH → absolute
 * locations): a corrupted PATH must not silently turn every real proof into
 * `unproven` (see resolveGitBinary above for the measured shape).
 *
 * @param {{ repo?: string, git?: string, exec?: Function, timeoutMs?: number }} opts
 */
export function makeGitIsAncestor({ repo = process.cwd(), git, exec = spawnSync, timeoutMs = 20_000 } = {}) {
  const binary = git ?? resolveGitBinary({ exec }) ?? "git";
  return function isAncestor(ancestorSha, descendantSha) {
    const ancestor = normShaOf(ancestorSha);
    const descendant = normShaOf(descendantSha);
    if (!ancestor || !descendant) return null;
    let result;
    try {
      result = exec(binary, ["merge-base", "--is-ancestor", ancestor, descendant], {
        cwd: repo,
        encoding: "utf8",
        timeout: timeoutMs,
      });
    } catch {
      return null;
    }
    if (result?.status === 0) return true;
    if (result?.status === 1) return false;
    return null;
  };
}
