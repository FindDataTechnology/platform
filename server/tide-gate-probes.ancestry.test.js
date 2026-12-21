// ci ancestry fallback (tide-ci-ancestry-resolve): when a card commit has no CI
// run on the mirror (and the pushed fallback base has none either), the probe may
// judge a GREEN SNAPSHOT commit the card's base is an ancestor of. The snapshot
// commits are fetched once by the existing `gh api .../commits?per_page` call and
// reused both for snapshot-message mapping and for the ancestry check.
//
// This suite injects `exec` (gh) and `gitExec` (git) so the whole decision tree
// runs with no network, and every merge-base answer in the mocked tests is
// SCRIPTED — they are not live-history assertions. The real-git slice at the
// bottom runs the probe against a throwaway repository to exercise the actual
// `git merge-base --is-ancestor` invocation (0/1/128 exit codes). The sha/message
// shapes were measured on the public mirror 2026-12-13:
//   green snapshot 24cc1a6e028580f9ad450cce64ae57890c6ad8f0
//     message "snapshot: paas gitee/main 3d6350739", base 3d6350739708e0bd0ae844f5304086220b103107
//   card 0934aff11… IS an ancestor of that base (re-checked 2026-12-14);
//   card 9c30d9a0a… and card 4feaf654… are non-ancestors of THAT base, but
//     gitee/main has since moved and both are now ancestors of newer green
//     bases (17348816d / 27c565bee) — they no longer stand for real-world
//     negatives. The tests below script their answers; trust the live re-check
//     logged on the verify card, not these pins.
// Live probe, re-verified 2026-12-14 against real gh+git: 0934aff11 → pass via
// ancestry (resolvedVia="ancestry"); an unmerged card commit (this wave's
// 0623458e3) → unknown, never pass.
//
// Run: node --test server/tide-gate-probes.ancestry.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildGithubCiProbe,
  snapshotBaseOf,
  snapshotCommitsOf,
  ciVerdictOfRuns,
} from "./tide-gate-probes.js";

// Real shapes.
const GREEN_SNAP = "24cc1a6e028580f9ad450cce64ae57890c6ad8f0";
const GREEN_BASE = "3d6350739";
const NEWER_SNAP = "cd30dcc1b3fe43f10adbc6988ed5a919a5fe7a23";
const NEWER_BASE = "2b6d219f3";
const CARD_ANCESTOR = "0934aff11261433a480b41ae216c0948f5c5e77d";
const CARD_NOT_ANCESTOR = "9c30d9a0a6e3d8331be271e61ef0f1e75a0b56b5";

const GREEN_RUNS = [
  { databaseId: 49123202948, name: "image-build-check", workflowName: "image-build-check", status: "completed", conclusion: "success", headSha: GREEN_SNAP },
  { databaseId: 49123202899, name: "image", workflowName: "image", status: "completed", conclusion: "success", headSha: GREEN_SNAP },
  { databaseId: 49123202919, name: "CI", workflowName: "CI", status: "completed", conclusion: "success", headSha: GREEN_SNAP },
];

// One fake `exec(gh, args)`: the commits?per_page list is scripted, run-list per
// commit is scripted, single-commit resolve answers empty (never used here).
function fakeExec({ snapsLines, runsByCommit }) {
  return async (_bin, args) => {
    const api = args.find((a) => a.startsWith("repos/")) ?? "";
    if (api.includes("/commits?per_page")) return { stdout: snapsLines };
    if (api.includes("/commits/")) return { stdout: "" };
    if (args[0] === "run" && args[1] === "list") {
      const i = args.indexOf("--commit");
      return { stdout: JSON.stringify(runsByCommit[args[i + 1]] ?? []) };
    }
    return { stdout: "" };
  };
}

const GREEN_JQ = `${GREEN_SNAP}\tsnapshot: paas gitee/main ${GREEN_BASE}\n${NEWER_SNAP}\tsnapshot: paas gitee/main ${NEWER_BASE}`;
const GREEN_RUNS_MAP = {
  [GREEN_SNAP]: GREEN_RUNS,
  [NEWER_SNAP]: [
    { databaseId: 9, name: "CI", workflowName: "CI", status: "in_progress", conclusion: null, headSha: NEWER_SNAP },
  ],
};

// ── direct helpers ───────────────────────────────────────────────────────────

test("snapshotBaseOf parses the gitee base from a snapshot message line", () => {
  assert.equal(snapshotBaseOf(`snapshot: paas gitee/main ${GREEN_BASE}`), GREEN_BASE);
  assert.equal(snapshotBaseOf(GREEN_JQ.split("\n")[0]), GREEN_BASE);
  // A multi-line message keeps the first matching line; non-snapshot -> null.
  assert.equal(snapshotBaseOf(`snapshot: paas gitee/main ${GREEN_BASE}\nsecond`), GREEN_BASE);
  assert.equal(snapshotBaseOf("feat: something unrelated"), null);
  assert.equal(snapshotBaseOf(null), null);
});

test("snapshotCommitsOf keeps only 40-hex snapshot shas with their base", () => {
  const bad = "abc123\tnot a snapshot\nxyz";
  const line = `${GREEN_SNAP}\tsnapshot: paas gitee/main ${GREEN_BASE}`;
  const out = snapshotCommitsOf(`${line}\n${bad}\n${NEWER_SNAP}\tsnapshot: paas gitee/main ${NEWER_BASE}`);
  assert.deepEqual(out, [
    { sha: GREEN_SNAP, baseSha: GREEN_BASE, message: `snapshot: paas gitee/main ${GREEN_BASE}` },
    { sha: NEWER_SNAP, baseSha: NEWER_BASE, message: `snapshot: paas gitee/main ${NEWER_BASE}` },
  ]);
});

test("ciVerdictOfRuns passes on real success runs, and marks fail/unknown on bad/pending", () => {
  const v = ciVerdictOfRuns({ runs: GREEN_RUNS, slug: "o/r" });
  assert.equal(v.status, "pass");
  assert.equal(v.runId, 49123202948);
  assert.equal(v.runs, 3);
  assert.equal(v.resolvedVia, undefined, "the pure judge never adds resolvedVia");

  const bad = [...GREEN_RUNS, { databaseId: 9, name: "test", workflowName: "test", status: "completed", conclusion: "failure", headSha: GREEN_SNAP }];
  assert.equal(ciVerdictOfRuns({ runs: bad, slug: "o/r" }).status, "fail");
  const pending = [{ databaseId: 9, name: "CI", workflowName: "CI", status: "in_progress", conclusion: null, headSha: GREEN_SNAP }];
  assert.equal(ciVerdictOfRuns({ runs: pending, slug: "o/r" }).status, "unknown");
  assert.equal(ciVerdictOfRuns({ runs: [], slug: "o/r" }).status, "unknown");
});

test("ciVerdictOfRuns: cancelled is neutral — never a fail; cancelled-only is unknown; success+cancelled is pass", () => {
  const cancelled = [{ databaseId: 5, name: "CI", workflowName: "CI", status: "completed", conclusion: "cancelled", headSha: GREEN_SNAP }];
  assert.equal(ciVerdictOfRuns({ runs: cancelled, slug: "o/r" }).status, "unknown", "a cancelled run proves nothing either way");
  assert.equal(ciVerdictOfRuns({ runs: [...GREEN_RUNS, ...cancelled], slug: "o/r" }).status, "pass", "a green run is not negated by a sibling cancelled run");
  const failed = [{ databaseId: 6, name: "CI", workflowName: "CI", status: "completed", conclusion: "failure", headSha: GREEN_SNAP }];
  assert.equal(ciVerdictOfRuns({ runs: [...cancelled, ...failed], slug: "o/r" }).status, "fail", "a real failure still fails");
});

test("cancelled snapshot CI is not a fail: ancestry finds the newer GREEN snapshot covering the same card", async () => {
  // Measured 2026-12-22: snapshot 08581de (cut from ff08bd712a) had its CI
  // run cancelled when the superseding snapshot ff1c537 pushed; the message
  // map hit 08581de first and its cancelled run read "fail", hiding the green
  // snapshot whose base contains the same judged commit.
  const CANCELLED_SNAP = "1111111111111111111111111111111111111111";
  const snapsLines = `${GREEN_SNAP}\tsnapshot: paas gitee/main ${NEWER_BASE}\n${CANCELLED_SNAP}\tsnapshot: paas gitee/main ${CARD_ANCESTOR}`;
  const cancelledRuns = [{ databaseId: 50913903046, name: "CI", workflowName: "CI", status: "completed", conclusion: "cancelled", headSha: CANCELLED_SNAP }];
  const gitExec = async () => ({ stdout: "", stderr: "" }); // every base checked answers "ancestor"
  const exec = fakeExec({
    snapsLines,
    runsByCommit: { [CARD_ANCESTOR]: [], [CANCELLED_SNAP]: cancelledRuns, [GREEN_SNAP]: GREEN_RUNS },
  });
  const v = await ancestryProbe({ exec, gitExec, sha: CARD_ANCESTOR })();
  assert.equal(v.status, "pass", "the cancelled snapshot must not count as red: the green snapshot covers the card");
  assert.equal(v.resolvedVia, "ancestry");
  assert.equal(v.runId, 49123202948, "verdict comes from the green snapshot's all-runs list (ancestry path)");
});

// ── integration: the ancestry fallback ───────────────────────────────────────

function ancestryProbe({ exec, gitExec, sha, fallbackSha = null }) {
  return buildGithubCiProbe({
    slug: "o/r",
    sha,
    fallbackSha,
    // The workflow hint filters the card's own runs (main path unchanged);
    // snapshot greenness is judged from ALL runs, so runId comes from the
    // whole result below.
    workflow: "CI",
    git: "git",
    gitExec,
    ...{ repoRoot: "/repo" },
    exec,
  });
}

test("ancestry: card is an ancestor of a green snapshot base → pass via ancestry", async () => {
  const gitCalls = [];
  const gitExec = async (bin, args) => {
    gitCalls.push([bin, args]);
    return { stdout: "", stderr: "" }; // merge-base --is-ancestor -> 0 (ancestor)
  };
  const exec = fakeExec({ snapsLines: GREEN_JQ, runsByCommit: { [CARD_ANCESTOR]: [], [GREEN_SNAP]: GREEN_RUNS, ...GREEN_RUNS_MAP } });
  const v = await ancestryProbe({ exec, gitExec, sha: CARD_ANCESTOR })();
  assert.equal(v.status, "pass", "an ancestor of a green snapshot base is a real pass");
  assert.equal(v.resolvedVia, "ancestry");
  assert.equal(v.runId, 49123202948, "runId comes from the green snapshot");
  assert.match(v.reason, /ancestry:/);
  const [bin, args] = gitCalls[0];
  assert.equal(bin, "git");
  assert.equal(args[0], "-C");
  assert.equal(args[2], "merge-base");
  assert.equal(args[3], "--is-ancestor");
  assert.equal(args[4], CARD_ANCESTOR);
  assert.equal(args[5], GREEN_BASE);
});

test("ancestry: an OLDER green snapshot resolves when the newest green excludes the card", async () => {
  const checkedBases = [];
  const gitExec = async (_bin, args) => {
    checkedBases.push(args[5]);
    if (args[5] === NEWER_BASE) { const e = new Error("not an ancestor"); e.code = 1; throw e; }
    return { stdout: "", stderr: "" }; // GREEN_BASE -> ancestor
  };
  const snapsLines = `${NEWER_SNAP}\tsnapshot: paas gitee/main ${NEWER_BASE}\n${GREEN_SNAP}\tsnapshot: paas gitee/main ${GREEN_BASE}`;
  const newestRuns = [{ databaseId: 77, name: "CI", workflowName: "CI", status: "completed", conclusion: "success", headSha: NEWER_SNAP }];
  const exec = fakeExec({ snapsLines, runsByCommit: { [CARD_ANCESTOR]: [], [NEWER_SNAP]: newestRuns, [GREEN_SNAP]: GREEN_RUNS } });
  const v = await ancestryProbe({ exec, gitExec, sha: CARD_ANCESTOR })();
  assert.equal(v.status, "pass", "a green baseline that contains the card is real evidence");
  assert.equal(v.resolvedVia, "ancestry");
  assert.equal(v.runId, 49123202948, "the verdict comes from the older green snapshot, not the newer one");
  assert.deepEqual(checkedBases, [NEWER_BASE, GREEN_BASE]);
});

test("ancestry: card is NOT an ancestor of ANY green snapshot (git code 1) → unknown, never pass", async () => {
  const checkedBases = [];
  const gitExec = async (_bin, args) => {
    checkedBases.push(args[5]);
    const e = new Error("not an ancestor"); e.code = 1; throw e;
  };
  const snapsLines = `${NEWER_SNAP}\tsnapshot: paas gitee/main ${NEWER_BASE}\n${GREEN_SNAP}\tsnapshot: paas gitee/main ${GREEN_BASE}`;
  const greenRun = { databaseId: 77, name: "CI", workflowName: "CI", status: "completed", conclusion: "success" };
  const exec = fakeExec({ snapsLines, runsByCommit: { [CARD_NOT_ANCESTOR]: [], [NEWER_SNAP]: [greenRun], [GREEN_SNAP]: GREEN_RUNS } });
  const v = await ancestryProbe({ exec, gitExec, sha: CARD_NOT_ANCESTOR })();
  assert.equal(v.status, "unknown", "git says non-ancestor for every green baseline → cannot judge, never pass");
  assert.deepEqual(checkedBases, [NEWER_BASE, GREEN_BASE], "exhaustive: both green snapshots were checked");
});

test("ancestry pin: non-ancestor bases never spend a run-list call (local git first)", async () => {
  // The scan walks up to SNAPSHOT_LIMIT snapshots. Answering the LOCAL git
  // question first means a base that cannot contain the card costs zero remote
  // gh calls; runs-first would spend one network call per skipped snapshot.
  const runListCommits = [];
  const gitExec = async () => { const e = new Error("not an ancestor"); e.code = 1; throw e; };
  const exec = async (_bin, args) => {
    const api = args.find((a) => a.startsWith("repos/")) ?? "";
    if (api.includes("/commits?per_page")) return { stdout: GREEN_JQ };
    if (api.includes("/commits/")) return { stdout: "" };
    if (args[0] === "run" && args[1] === "list") {
      runListCommits.push(args[args.indexOf("--commit") + 1]);
      return { stdout: "[]" };
    }
    return { stdout: "" };
  };
  const v = await ancestryProbe({ exec, gitExec, sha: CARD_NOT_ANCESTOR })();
  assert.equal(v.status, "unknown", "no ancestor base → cannot judge, never pass");
  assert.deepEqual(runListCommits, [CARD_NOT_ANCESTOR], "only the card's own run list is fetched; non-ancestor snapshots cost zero gh calls");
});

test("ancestry: git error other than code 1 → cannot judge (unknown), never pass", async () => {
  const gitExec = async () => { const e = new Error("git exploded"); e.code = 2; throw e; };
  const exec = fakeExec({ snapsLines: GREEN_JQ, runsByCommit: { [CARD_ANCESTOR]: [], [GREEN_SNAP]: GREEN_RUNS, ...GREEN_RUNS_MAP } });
  const v = await ancestryProbe({ exec, gitExec, sha: CARD_ANCESTOR })();
  assert.equal(v.status, "unknown");
});

test("ancestry safety: a red/pending snapshot is skipped, never becomes a pass", async () => {
  // Only the newer snapshot exists and it is in_progress → no green snapshot at
  // all. git answers "ancestor" so the run verdict is the only thing standing
  // between this card and a pass.
  const checkedBases = [];
  const gitExec = async (_bin, args) => { checkedBases.push(args[5]); return { stdout: "", stderr: "" }; };
  const exec = fakeExec({ snapsLines: `${NEWER_SNAP}\tsnapshot: paas gitee/main ${NEWER_BASE}`, runsByCommit: { [CARD_ANCESTOR]: [], [NEWER_SNAP]: GREEN_RUNS_MAP[NEWER_SNAP] } });
  const v = await ancestryProbe({ exec, gitExec, sha: CARD_ANCESTOR })();
  assert.equal(v.status, "unknown", "no green snapshot → unknown");
  assert.deepEqual(checkedBases, [NEWER_BASE], "the pending snapshot's base was checked and rejected on its run verdict");
});

test("ancestry safety: skipped-only CI is not a green snapshot", async () => {
  const checkedBases = [];
  const gitExec = async (_bin, args) => { checkedBases.push(args[5]); return { stdout: "", stderr: "" }; };
  const skipped = [{ databaseId: 5, name: "CI", workflowName: "CI", status: "completed", conclusion: "skipped" }];
  const exec = fakeExec({ snapsLines: `${GREEN_SNAP}\tsnapshot: paas gitee/main ${GREEN_BASE}`, runsByCommit: { [CARD_ANCESTOR]: [], [GREEN_SNAP]: skipped } });
  const v = await ancestryProbe({ exec, gitExec, sha: CARD_ANCESTOR })();
  assert.equal(v.status, "unknown", "no successful run → no green snapshot → unknown");
  assert.deepEqual(checkedBases, [GREEN_BASE], "the base is an ancestor, so only the success-run gate keeps this from pass");
});

test("ancestry safety: an unreadable snapshot CI is skipped, not treated as green", async () => {
  // Design D4: 判不出的快照不参与. A snapshot whose run list cannot be read is
  // NOT green evidence — the judge must skip it and keep looking at older
  // green snapshots that may still contain the card.
  const checkedBases = [];
  const gitExec = async (_bin, args) => {
    checkedBases.push(args[5]);
    return { stdout: "", stderr: "" }; // GREEN_BASE -> ancestor
  };
  const exec = async (_bin, args) => {
    const api = args.find((a) => a.startsWith("repos/")) ?? "";
    if (api.includes("/commits?per_page")) {
      return { stdout: `${NEWER_SNAP}\tsnapshot: paas gitee/main ${NEWER_BASE}\n${GREEN_SNAP}\tsnapshot: paas gitee/main ${GREEN_BASE}` };
    }
    if (api.includes("/commits/")) return { stdout: "" };
    if (args[0] === "run" && args[1] === "list") {
      const commit = args[args.indexOf("--commit") + 1];
      if (commit === CARD_ANCESTOR) return { stdout: "[]" }; // card itself: no runs
      if (commit === NEWER_SNAP) throw new Error("gh: 502 Bad Gateway"); // unjudgeable
      return { stdout: JSON.stringify(GREEN_RUNS) };
    }
    return { stdout: "" };
  };
  const v = await ancestryProbe({ exec, gitExec, sha: CARD_ANCESTOR })();
  assert.equal(v.status, "pass", "the older readable green snapshot is real evidence");
  assert.equal(v.resolvedVia, "ancestry");
  assert.equal(v.runId, 49123202948, "verdict comes from the readable snapshot, not the 502 one");
  assert.deepEqual(checkedBases, [NEWER_BASE, GREEN_BASE], "both bases are ancestors; the unreadable one is skipped on its verdict, never green");
});

test("ancestry pin: an unreadable snapshot commit list yields no ancestry evidence — unknown, git never invoked", async () => {
  // If the commits?per_page list fails, the mapping AND the ancestry scan both
  // lose their input. The probe must neither crash nor invent a green from the
  // card's empty run list — and git must not be asked without a baseline.
  let gitInvoked = 0;
  const gitExec = async () => { gitInvoked += 1; return { stdout: "", stderr: "" }; };
  const exec = async (_bin, args) => {
    const api = args.find((a) => a.startsWith("repos/")) ?? "";
    if (api.includes("/commits?per_page")) throw new Error("gh: 502 Bad Gateway");
    if (args[0] === "run" && args[1] === "list") return { stdout: "[]" };
    return { stdout: "" };
  };
  const v = await buildGithubCiProbe({ slug: "o/r", sha: CARD_ANCESTOR, workflow: "CI", repoRoot: "/repo", gitExec, exec })();
  assert.equal(v.status, "unknown", "no snapshot list → no ancestry evidence → cannot judge");
  assert.equal(v.resolvedVia, null);
  assert.equal(gitInvoked, 0, "git is never asked without a snapshot baseline");
});

test("ancestry safety: a blank repoRoot cannot judge — no tree means no ancestry, never pass", async () => {
  // The gate hands the task's worktree cwd in as repoRoot. A task without a cwd
  // (or one left blank) must NOT be judged against whatever tree the gate
  // process happens to stand in — that reads a foreign history and could turn
  // another tree's green into this card's pass. git must not even be invoked.
  for (const blank of ["", "   "]) {
    const gitCalls = [];
    const gitExec = async (_bin, args) => { gitCalls.push(args); return { stdout: "", stderr: "" }; };
    const exec = fakeExec({ snapsLines: GREEN_JQ, runsByCommit: { [CARD_ANCESTOR]: [], [GREEN_SNAP]: GREEN_RUNS, ...GREEN_RUNS_MAP } });
    const v = await buildGithubCiProbe({ slug: "o/r", sha: CARD_ANCESTOR, workflow: "CI", repoRoot: blank, gitExec, exec })();
    assert.equal(v.status, "unknown", `repoRoot ${JSON.stringify(blank)}: no tree → cannot judge`);
    assert.equal(gitCalls.length, 0, "git is never pointed at a blank tree");
  }
});

test("ancestry with fallbackSha: unpushed card + pushed base without runs still resolves via ancestry", async () => {
  // A task dispatched from an unpushed worktree carries its HEAD as `sha` and
  // the repo's gitee/main as `fallbackSha`. When neither has a CI run, ancestry
  // must still judge the card against a green snapshot baseline — this is the
  // exact starvation the change fixes, and no other test covers the interaction.
  const gitCalls = [];
  const gitExec = async (_bin, args) => {
    gitCalls.push(args);
    return { stdout: "", stderr: "" }; // merge-base --is-ancestor -> 0
  };
  const pushedBase = "d".repeat(40);
  const exec = fakeExec({
    snapsLines: GREEN_JQ,
    runsByCommit: {
      [CARD_ANCESTOR]: [],      // card sha: unpushed, no runs
      [pushedBase]: [],         // pushed base: no runs either
      [GREEN_SNAP]: GREEN_RUNS, // green snapshot: full CI success
      ...GREEN_RUNS_MAP,
    },
  });
  const v = await buildGithubCiProbe({
    slug: "o/r",
    sha: CARD_ANCESTOR,
    fallbackSha: pushedBase,
    workflow: "CI",
    repoRoot: "/repo",
    gitExec,
    exec,
  })();
  assert.equal(v.status, "pass", "card inside a green snapshot base is a real pass");
  assert.equal(v.resolvedVia, "ancestry");
  assert.equal(v.runId, 49123202948, "verdict comes from the green snapshot, not the pushed base");
  // R2 (gate-snapshot-pin-discipline): before adopting the pushed base's
  // green, the probe PROVES branch point (B ≤ J) — one extra git query — then
  // judges the card against the green snapshot's own base.
  assert.equal(gitCalls.length, 2, "proof query + the green snapshot's base query");
  assert.deepEqual(gitCalls[1].slice(0, 5), ["-C", "/repo", "merge-base", "--is-ancestor", CARD_ANCESTOR]);
});

test("ancestry with fallbackSha: a non-ancestor card stays unknown, never rescued by the missing base", async () => {
  // Negative guard for the fallbackSha interaction above: neither the card nor
  // its pushed base has a run, and git says the card is in NO green baseline.
  // An ancestry fallback must not turn that starvation into a false green.
  const checkedBases = [];
  const gitExec = async (_bin, args) => {
    checkedBases.push(args[5]);
    const e = new Error("not an ancestor"); e.code = 1; throw e;
  };
  const pushedBase = "e".repeat(40);
  const exec = fakeExec({
    snapsLines: GREEN_JQ,
    runsByCommit: {
      [CARD_NOT_ANCESTOR]: [],
      [pushedBase]: [],
      [GREEN_SNAP]: GREEN_RUNS,
      ...GREEN_RUNS_MAP,
    },
  });
  const v = await buildGithubCiProbe({
    slug: "o/r",
    sha: CARD_NOT_ANCESTOR,
    fallbackSha: pushedBase,
    workflow: "CI",
    repoRoot: "/repo",
    gitExec,
    exec,
  })();
  assert.equal(v.status, "unknown", "non-ancestor + no runs anywhere → cannot judge");
  assert.equal(v.resolvedVia ?? null, null, "no verdict source was found");
  // R2: an UNRELATED pushed base is refused at the proof, so the snapshot
  // scan never runs — the missing base must not "rescue" the card, and the
  // probe answers unknown naming the failed relation instead of silently
  // pretending the green baselines were considered.
  assert.deepEqual(checkedBases, [CARD_NOT_ANCESTOR], "exactly one proof query (B ≤ J); no snapshot-base scan follows the refusal");
});

test("fallback pin: a failing fallback run list does not block the ancestry judge", async () => {
  // The pushed-base fallback is best-effort: its gh error is swallowed and the
  // ancestry scan still runs against the green snapshots. A rethrow or an early
  // unknown here would silently starve the very fallback this change adds.
  const gitExec = async () => ({ stdout: "", stderr: "" }); // GREEN_BASE -> ancestor
  const pushedBase = "d".repeat(40);
  const exec = async (_bin, args) => {
    const api = args.find((a) => a.startsWith("repos/")) ?? "";
    if (api.includes("/commits?per_page")) return { stdout: GREEN_JQ };
    if (api.includes("/commits/")) return { stdout: "" };
    if (args[0] === "run" && args[1] === "list") {
      const commit = args[args.indexOf("--commit") + 1];
      if (commit === pushedBase) throw new Error("gh: 502 Bad Gateway"); // fallback list fails
      if (commit === CARD_ANCESTOR) return { stdout: "[]" };
      return { stdout: JSON.stringify(GREEN_RUNS_MAP[commit] ?? []) };
    }
    return { stdout: "" };
  };
  const v = await buildGithubCiProbe({ slug: "o/r", sha: CARD_ANCESTOR, fallbackSha: pushedBase, workflow: "CI", repoRoot: "/repo", gitExec, exec })();
  assert.equal(v.status, "pass", "ancestry still judges after the fallback list fails");
  assert.equal(v.resolvedVia, "ancestry");
  assert.equal(v.runId, 49123202948, "verdict comes from the green snapshot");
});

test("fallbackSha named in a snapshot message judges via that snapshot and stamps resolvedVia=snapshot-message", async () => {
  // The realistic fallback shape: fallbackSha is the repo's gitee/main base,
  // which a snapshot commit message mentions verbatim ("snapshot: paas
  // gitee/main 3d6350739"). The fallback must reuse the SAME mapping — judge
  // the snapshot's runs with the caller's workflow filter and keep the
  // provenance stamp. Only an unmapped fallback may leave resolvedVia null.
  const gitCalls = [];
  const gitExec = async (_bin, args) => { gitCalls.push(args); return { stdout: "", stderr: "" }; };
  const exec = fakeExec({
    snapsLines: GREEN_JQ,
    runsByCommit: { [CARD_ANCESTOR]: [], [GREEN_SNAP]: GREEN_RUNS, ...GREEN_RUNS_MAP },
  });
  const v = await buildGithubCiProbe({
    slug: "o/r",
    sha: CARD_ANCESTOR,
    fallbackSha: GREEN_BASE, // named in GREEN_SNAP's message
    workflow: "CI",
    repoRoot: "/repo",
    gitExec,
    exec,
  })();
  assert.equal(v.status, "pass", "a green snapshot naming the pushed base is a real pass");
  assert.equal(v.resolvedVia, "snapshot-message");
  assert.equal(v.runId, 49123202919, "the workflow filter picks the CI run on the snapshot");
  assert.equal(v.runs, 1);
  // R2: one branch-point proof query (B ≤ J); the verdict itself comes from
  // runs, so no snapshot-base ancestry scan follows.
  assert.equal(gitCalls.length, 1, "proof only — the mapped fallback is judged by runs");
});

test("ancestry fires when the card sha cannot be resolved on the mirror (no fallbackSha)", async () => {
  // The spec orders the fallback BEFORE every `unknown`. A short sha carried by
  // an unpushed worktree 404s on the mirror; local git can still answer whether
  // it is an ancestor of a green snapshot base. Returning early on the resolve
  // error skipped that judge entirely.
  const shortCard = CARD_ANCESTOR.slice(0, 9);
  const gitCalls = [];
  const gitExec = async (_bin, args) => { gitCalls.push(args); return { stdout: "", stderr: "" }; };
  const exec = async (_bin, args) => {
    const api = args.find((a) => a.startsWith("repos/")) ?? "";
    if (api.includes("/commits?per_page")) return { stdout: GREEN_JQ };
    if (api.startsWith("repos/o/r/commits/")) throw new Error("404 Not Found");
    if (args[0] === "run" && args[1] === "list") {
      const commit = args[args.indexOf("--commit") + 1];
      return { stdout: JSON.stringify(commit === GREEN_SNAP ? GREEN_RUNS : []) };
    }
    return { stdout: "" };
  };
  const v = await buildGithubCiProbe({ slug: "o/r", sha: shortCard, workflow: "CI", exec, gitExec })();
  assert.equal(v.status, "pass", "ancestry is the judge after an unresolvable sha");
  assert.equal(v.resolvedVia, "ancestry");
  assert.equal(gitCalls.length, 1, "one green baseline was checked locally");
  assert.deepEqual(gitCalls[0].slice(2, 5), ["merge-base", "--is-ancestor", shortCard]);
});

test("unresolvable sha that is NOT an ancestor stays unknown with the resolve reason", async () => {
  const shortCard = CARD_NOT_ANCESTOR.slice(0, 9);
  const gitExec = async () => { const e = new Error("not an ancestor"); e.code = 1; throw e; };
  const exec = async (_bin, args) => {
    const api = args.find((a) => a.startsWith("repos/")) ?? "";
    if (api.includes("/commits?per_page")) return { stdout: GREEN_JQ };
    if (api.startsWith("repos/o/r/commits/")) throw new Error("404 Not Found");
    if (args[0] === "run" && args[1] === "list") return { stdout: JSON.stringify([]) };
    return { stdout: "" };
  };
  const v = await buildGithubCiProbe({ slug: "o/r", sha: shortCard, workflow: "CI", exec, gitExec })();
  assert.equal(v.status, "unknown", "no green baseline contains the card → cannot judge");
  assert.match(v.reason, /cannot resolve commit/, "the original resolve error is preserved");
  assert.equal(v.resolvedVia, null);
});

test("resolve success: a short sha that resolves to a green snapshot on the mirror is judged from its runs", async () => {
  // A short sha (e.g. 9 chars) that the mirror CAN resolve to its full 40-char form,
  // and that full sha IS a green snapshot. The probe must use the resolved sha for
  // the run list and apply the caller's workflow filter. The message mapping never
  // matched (no snapshot message carries this prefix), so this is NOT the
  // snapshot-message provenance: resolvedVia stays null (D4 enum has no value for
  // gh-resolved shas; stamping snapshot-message here would lie about the source).
  const shortSha = GREEN_SNAP.slice(0, 9);
  const exec = async (_bin, args) => {
    const api = args.find((a) => a.startsWith("repos/")) ?? "";
    if (api.includes("/commits?per_page")) return { stdout: GREEN_JQ };
    if (api.startsWith("repos/o/r/commits/")) return { stdout: GREEN_SNAP }; // resolve SUCCESS
    if (args[0] === "run" && args[1] === "list") {
      const commit = args[args.indexOf("--commit") + 1];
      return { stdout: JSON.stringify(commit === GREEN_SNAP ? GREEN_RUNS : []) };
    }
    return { stdout: "" };
  };
  const v = await buildGithubCiProbe({ slug: "o/r", sha: shortSha, workflow: "CI", exec })();
  assert.equal(v.status, "pass", "resolved short sha reaches green snapshot runs");
  assert.equal(v.resolvedVia, null, "gh-resolve is not snapshot-message mapping (D4)");
  assert.equal(v.runId, 49123202919, "workflow filter selects the CI run on the snapshot");
  assert.equal(v.runs, 1);
});

test("sub-7-char sha: ancestryVerdictOf guard returns null; probe preserves resolve error and stays unknown", async () => {
  // A 6-char sha is non-empty so the outer "no sha" guard passes, but mapThroughSnapshot
  // rejects it (len<7), resolve 404s, ancestryVerdictOf then returns null (len<7).
  // The probe must answer unknown with the resolve reason, never invoking git.
  const tinySha = "abc123";
  let gitInvoked = 0;
  const gitExec = async () => { gitInvoked += 1; return { stdout: "", stderr: "" }; };
  const exec = async (_bin, args) => {
    const api = args.find((a) => a.startsWith("repos/")) ?? "";
    if (api.includes("/commits?per_page")) return { stdout: GREEN_JQ };
    if (api.startsWith("repos/o/r/commits/")) throw new Error("404 Not Found");
    if (args[0] === "run" && args[1] === "list") return { stdout: JSON.stringify([]) };
    return { stdout: "" };
  };
  const v = await buildGithubCiProbe({ slug: "o/r", sha: tinySha, workflow: "CI", exec, gitExec })();
  assert.equal(v.status, "unknown");
  assert.match(v.reason, /cannot resolve commit/, "resolve error preserved");
  assert.equal(v.resolvedVia, null);
  assert.equal(gitInvoked, 0, "git never reached for a sub-7-char candidate");
});

test("main path: snapshot-message mapping still judges AND stamps resolvedVia=snapshot-message", async () => {
  const exec = fakeExec({ snapsLines: GREEN_JQ, runsByCommit: { [GREEN_SNAP]: GREEN_RUNS, ...GREEN_RUNS_MAP } });
  const v = await buildGithubCiProbe({ slug: "o/r", sha: GREEN_BASE, workflow: "CI", exec })();
  assert.equal(v.status, "pass");
  assert.equal(v.runId, 49123202919, "a caller's workflow filter still selects the card's runs");
  assert.equal(v.runs, 1);
  assert.equal(v.resolvedVia, "snapshot-message");
});

test("ancestry still judges when the card's own gh run list fails", async () => {
  // A transient gh error on the card's list used to return early and skip the
  // ancestry judge entirely — the same starvation class as the resolve error.
  // Snapshot runs are a separate query and can still prove the card green.
  const exec = async (_bin, args) => {
    const api = args.find((a) => a.startsWith("repos/")) ?? "";
    if (api.includes("/commits?per_page")) return { stdout: GREEN_JQ };
    if (args[0] === "run" && args[1] === "list") {
      const commit = args[args.indexOf("--commit") + 1];
      if (commit === CARD_ANCESTOR) throw new Error("gh: 502 Bad Gateway");
      return { stdout: JSON.stringify(GREEN_RUNS_MAP[commit] ?? []) };
    }
    return { stdout: "" };
  };
  const gitExec = async () => ({ stdout: "", stderr: "" });
  const v = await buildGithubCiProbe({ slug: "o/r", sha: CARD_ANCESTOR, workflow: "CI", exec, gitExec })();
  assert.equal(v.status, "pass");
  assert.equal(v.resolvedVia, "ancestry");
  assert.equal(v.runId, 49123202948);

  // When no green baseline contains the card, the ORIGINAL run-list error must
  // still surface — the branch change must not erase why the verdict is unknown.
  const gitMiss = async () => { const e = new Error("not an ancestor"); e.code = 1; throw e; };
  const miss = await buildGithubCiProbe({ slug: "o/r", sha: CARD_ANCESTOR, workflow: "CI", exec, gitExec: gitMiss })();
  assert.equal(miss.status, "unknown");
  assert.match(miss.reason, /gh run list failed: gh: 502 Bad Gateway/);
});

test("ancestry pin: a snapshot commit whose message names no base is skipped, not treated as green", async () => {
  // snapshotCommitsOf keeps the sha but leaves baseSha null when the message
  // carries no "snapshot: paas gitee/main <sha>" line; ancestryVerdictOf must
  // skip such a snapshot (no baseline to prove ancestry against) and still
  // resolve via an older parseable green snapshot behind it.
  const checkedBases = [];
  const gitExec = async (_bin, args) => {
    checkedBases.push(args[5]);
    return { stdout: "", stderr: "" }; // GREEN_BASE -> ancestor
  };
  const exec = async (_bin, args) => {
    const api = args.find((a) => a.startsWith("repos/")) ?? "";
    if (api.includes("/commits?per_page")) {
      return { stdout: `${GREEN_SNAP}\tchore: rebuild without a base line\n${GREEN_SNAP}\tsnapshot: paas gitee/main ${GREEN_BASE}` };
    }
    if (api.includes("/commits/")) return { stdout: "" };
    if (args[0] === "run" && args[1] === "list") {
      const commit = args[args.indexOf("--commit") + 1];
      if (commit === CARD_ANCESTOR) return { stdout: "[]" };
      return { stdout: JSON.stringify(GREEN_RUNS) };
    }
    return { stdout: "" };
  };
  const v = await ancestryProbe({ exec, gitExec, sha: CARD_ANCESTOR })();
  assert.equal(v.status, "pass", "the parseable green snapshot behind the baseless one is real evidence");
  assert.equal(v.resolvedVia, "ancestry");
  assert.deepEqual(checkedBases, [GREEN_BASE], "the baseless snapshot never reached git");
});

test("ciVerdictOfRuns pin: a non-array runs value judges as no runs (unknown), never pass", () => {
  for (const garbage of [null, undefined, "runs", 42, {}]) {
    const v = ciVerdictOfRuns({ runs: garbage, slug: "o/r" });
    assert.equal(v.status, "unknown", `runs=${String(garbage)} must not be read as evidence`);
    assert.equal(v.runId, undefined);
  }
});

test("probe pin: no slug or no sha stays unknown with resolvedVia=null, gh never invoked", async () => {
  // The first guard must fire before any exec: a card that carries neither a
  // repo slug nor a commit sha has nothing to ask GitHub about, and the probe
  // must answer unknown without touching the network.
  let called = 0;
  const exec = async () => { called += 1; return { stdout: "" }; };
  const gitExec = async () => { throw new Error("git must not be reached"); };
  const noSlug = await buildGithubCiProbe({ slug: "", sha: CARD_ANCESTOR, workflow: "CI", exec, gitExec })();
  assert.equal(noSlug.status, "unknown");
  assert.equal(noSlug.resolvedVia, null);
  assert.match(noSlug.reason, /slug or commit sha not provided/);
  const noSha = await buildGithubCiProbe({ slug: "o/r", sha: "", workflow: "CI", exec, gitExec })();
  assert.equal(noSha.status, "unknown");
  assert.equal(noSha.resolvedVia, null);
  assert.equal(called, 0, "gh is never invoked without a slug and a sha");
});

// ── real git: the ancestry criterion fires on a REAL repository ──────────────
//
// Every mocked test above scripts the merge-base answer, so the exec path
// itself (argument shape, git's 0/1/128 exit codes) never runs. A wrong
// invocation would leave every mocked test green while live ancestry silently
// died. This slice builds a throwaway repo and lets the probe call real git.

test("real git: ancestry passes inside a real history; rc=1 and rc=128 stay unknown", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "tide-ancestry-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", "-C", dir, ...args], {
    encoding: "utf8",
    // A user's global config (e.g. commit.gpgsign) must not shape the fixture.
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" },
  });
  git("init", "-q", "-b", "main");
  git("commit", "-q", "--allow-empty", "-m", "root");
  const card = git("rev-parse", "HEAD").trim(); // inside base's history
  git("commit", "-q", "--allow-empty", "-m", "base");
  const base = git("rev-parse", "HEAD").trim();
  git("checkout", "-q", "-b", "side", card);
  git("commit", "-q", "--allow-empty", "-m", "diverged");
  const diverged = git("rev-parse", "HEAD").trim();
  git("checkout", "-q", "main");

  const exec = fakeExec({ snapsLines: `${GREEN_SNAP}\tsnapshot: paas gitee/main ${base}`, runsByCommit: { [GREEN_SNAP]: GREEN_RUNS } });
  const probe = (sha) => buildGithubCiProbe({ slug: "o/r", sha, workflow: "CI", repoRoot: dir, exec });

  const ok = await probe(card)(); // real `git merge-base --is-ancestor` -> 0
  assert.equal(ok.status, "pass");
  assert.equal(ok.resolvedVia, "ancestry");

  const no = await probe(diverged)(); // real -> 1
  assert.equal(no.status, "unknown", "a real non-ancestor is never a pass");

  const gone = await probe("f".repeat(40))(); // real -> 128: not a valid commit
  assert.equal(gone.status, "unknown", "a git error other than 1 cannot judge");
});
