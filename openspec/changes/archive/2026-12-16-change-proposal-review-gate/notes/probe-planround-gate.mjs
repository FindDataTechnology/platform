// Verifier probe: hit the REAL planRound gate with real lib/change-approval.js
import { planRound } from "/Users/chengsishi/finddata/paas-tide-drive-change-proposal-review-gate-wt/scripts/tide-drive.mjs";
const card = (id, status) => ({ taskId: id, status, kind: "implement" });
const base = { changeId: "X", cards: [card("X--1.1", "ready")], archived: null, admitOk: false };
const run = (label, approval) => {
  const { launch, skip } = planRound({ changes: [{ ...base, approval }] });
  console.log(`${label}: launch=${JSON.stringify(launch.map(l=>l.mode))} skip=${JSON.stringify(skip.map(s=>s.reason))}`);
};
run("proposed          ", { status: "proposed", by: "u", at: "2026-12-16T00:00:00.000Z" });
run("changes_requested ", { status: "changes_requested", note: "n" });
run("approved          ", { status: "approved" });
run("missing key       ", undefined);
run("unreadable        ", { status: "unreadable", code: "change_approval_status_invalid" });
