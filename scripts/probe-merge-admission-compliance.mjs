#!/usr/bin/env node
// ── probe-merge-admission-compliance: did a change reach HEAD without an ─────
//    audited merge admission? ───────────────────────────────────────────────
//
// WHY (2026-12-11, user's third time): "为什么合并这种操作是你来做，这应该是
// tide 的某个岗位的职责啊". The coordinator session hand-merged three batches and
// every one of them would have failed `tide admit` at the time. The ledger can
// say what SHOULD have happened; nothing computed whether a merge that already
// happened had an admission verdict behind it. This probe is that reader.
//
// CONTRACT (openspec/changes/merge-steward-lane, design 决策 5):
//   · every change merged into the baseline must carry, on its implement card,
//     a `task.merge_admission` event with `detail.ok === true` — either the
//     gate's own pass or a recorded coordinator-override WITH a reason;
//   · a done implement card whose branch is already in HEAD's ancestor chain
//     (branch tip, or a merge commit naming the branch) and has no such event
//     is a FAIL, named by task id;
//   · unable to judge (ledger unreadable, branch gone with no merge trail,
//     nothing in scope) is BLOCK — judgement not made is never a green.
//
// VERDICT (three-state, exit 0/1/2):
//   pass  — every in-scope merged card carries an ok merge_admission
//   fail  — ≥1 in-scope merged card has no ok merge_admission (named)
//   block — nothing judgeable in scope, or ≥1 card could not be judged
//           （判不出不是通过；block 时点名判不出的卡）
//
// SCOPE (`--since` default 2026-12-12): only done implement cards updated on or
// after that day are judged. The epoch before it is the historical debt that
// the change backfilled with coordinator-override events; the probe constrains
// merges from the change's landing day onward, never rewrites the past.
//
// USE:
//   node scripts/probe-merge-admission-compliance.mjs [--db <tide.db>] \
//        [--repo <default repo>] [--since 2026-12-12|all] [--head HEAD] \
//        [--change id[,id2]] [--json]

import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

export const DEFAULT_SINCE = "2026-12-12";

// ── pure judge (no fs/db; exported for unit tests) ──────────────────────────

/** `YYYY-MM-DD` → local-midnight epoch ms. `all`/empty → null (no floor). */
export function sinceMsOf(value) {
  const s = String(value ?? "").trim();
  if (!s || s.toLowerCase() === "all") return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return NaN;
  const ms = Date.parse(`${s}T00:00:00`);
  return Number.isFinite(ms) ? ms : NaN;
}

/**
 * The newest ok `task.merge_admission` event, or null.
 * Accepted shapes: `detail.ok === true` (the gate's verdict, including a
 * backfilled coordinator-override). The event trail also answers WHY: a
 * `coordinatorOverride` with `overrideReason` is a legible bypass, not a silent
 * one — but an unreasoned override is NOT ok (the same rule the role-dispatch
 * probe applies to its own overrides).
 */
export function admissionOf(events = []) {
  for (const e of events) {
    const d = e?.detail ?? {};
    if (d.ok !== true) continue;
    const raw = d.coordinatorOverride ?? d.override;
    const overrideReason = typeof raw === "string"
      ? raw.trim()
      : (raw && typeof raw === "object" ? String(raw.reason ?? "").trim() : String(d.overrideReason ?? "").trim());
    if ((raw !== undefined || d.overrideReason !== undefined) && !overrideReason) continue;
    return { ok: true, at: e.at ?? null, waveId: d.waveId ?? null, overrideReason: overrideReason || null, verifySource: d.verifySource ?? null };
  }
  return null;
}

/**
 * Judge one done implement card. `merged` is the only fact this function takes:
 *   true  — the branch (tip or its merge commit) is in HEAD's ancestor chain
 *   false — the branch exists and is NOT an ancestor (not merged yet)
 *   null  — cannot judge (no branch/repo, git unreadable, branch gone with no
 *           merge trail: squash merges are indistinguishable from never-merged)
 */
export function judgeCard({ taskId, changeId = null, merged, admission = null }) {
  if (merged !== true && merged !== false) {
    return {
      checked: false,
      unjudgeable: {
        taskId,
        changeId,
        reason: "无法判定是否已合入（卡上无 repo/branch，或分支已删且无命名它的 merge commit，或 git 读不到）",
      },
    };
  }
  if (merged === false) return { checked: true, ok: true, taskId, changeId, merged: false };
  if (admission?.ok === true) return { checked: true, ok: true, taskId, changeId, merged: true, admission };
  return {
    checked: true,
    ok: false,
    taskId,
    changeId,
    merged: true,
    violation: {
      taskId,
      changeId,
      reason: "分支已合入 HEAD 祖先链，但卡上没有 detail.ok=true 的 task.merge_admission 事件（先跑 tide admit；历史欠账要显式记 coordinator-override + 理由）",
    },
  };
}

// ── CLI ───────────────────────────────────────────────────────────────────

const require = createRequire(import.meta.url);

function git(args, cwd) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", timeout: 15_000 });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function isAncestor(ref, repo, head) {
  const r = git(["merge-base", "--is-ancestor", ref, head], repo);
  if (r.status === 0) return true;
  if (r.status === 1) return false;
  return null; // git itself could not answer (bad ref / not a repo)
}

/**
 * Is this card's branch already in HEAD's history? Two legal trails:
 *   1. the branch tip is an ancestor (`git merge-base --is-ancestor branch HEAD`);
 *   2. the branch is gone (deleted after merge) but a merge commit whose subject
 *      names it (`Merge branch 'tide/x' into …`) is reachable from HEAD.
 * Anything else is `merged: null` — a squash merge leaves no trail this probe
 * can prove, and guessing "merged" would fail a card for the shape of its merge.
 */
export function mergeTrajectoryOf({ repo, branch, head = "HEAD" } = {}) {
  if (!repo || !branch) return { merged: null, reason: "卡上没有 repo/branch" };
  if (!existsSync(repo)) return { merged: null, reason: `repo 不存在: ${repo}` };
  const tip = git(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], repo);
  if (tip.status === 0) {
    const a = isAncestor(branch, repo, head);
    if (a === true) return { merged: true, via: "branch-tip", commit: tip.stdout.trim() };
    if (a === false) return { merged: false };
    return { merged: null, reason: `git merge-base 无法判定 ${branch}` };
  }
  const log = git(["log", "--merges", "-n", "5000", "--format=%H%x09%s", head], repo);
  if (log.status !== 0) return { merged: null, reason: `git log 读不到: ${log.stderr.trim().slice(0, 200)}` };
  const hit = log.stdout
    .split("\n")
    .map((line) => {
      const [sha, ...rest] = line.split("\t");
      return { sha, subject: rest.join("\t") };
    })
    .find(({ subject }) => subject.startsWith("Merge ") && subject.includes(`'${branch}'`));
  if (!hit) return { merged: null, reason: `分支 ${branch} 已不存在，且无命名它的 merge commit（squash 合入无法判定）` };
  const a = isAncestor(hit.sha, repo, head);
  if (a === true) return { merged: true, via: "merge-commit", commit: hit.sha, subject: hit.subject };
  return { merged: null, reason: `merge commit ${hit.sha} 的祖先判定失败` };
}

function cardFacts(row) {
  let card = {};
  try { card = JSON.parse(row.card || "{}"); } catch { card = {}; }
  const tide = card?.source?.tide ?? {};
  return {
    taskId: row.task_id,
    changeId: row.change_id ?? null,
    kind: row.kind ?? "implement",
    status: row.status,
    repo: tide.repo ?? row.repo ?? null,
    branch: tide.branch ?? row.branch ?? null,
    updatedAt: Number(row.updated_at ?? 0),
  };
}

function main(argv) {
  const arg = (name, dflt = null) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : dflt;
  };
  const has = (name) => argv.includes(`--${name}`);
  const asJson = has("json");
  const dbPath = arg("db", process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db"));
  const defaultRepo = path.resolve(arg("repo", process.cwd()));
  const head = String(arg("head", "HEAD") || "HEAD").trim();
  const sinceRaw = arg("since", DEFAULT_SINCE);
  // `--since` with no value must not silently mean "no floor": that would turn
  // a typo'd window into a full-history verdict. Absent flag = the default day.
  if (argv.includes("--since") && (sinceRaw == null || String(sinceRaw).startsWith("--"))) {
    console.error("probe-merge-admission-compliance: --since 需要一个 YYYY-MM-DD（或 all）");
    process.exit(2);
  }
  const sinceMs = sinceMsOf(sinceRaw);
  const filter = String(arg("change", "") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const since = sinceMs === null ? "all" : String(sinceRaw);

  const emit = (verdict, extra) => {
    const out = {
      probe: "merge-admission-compliance",
      verdict,
      db: dbPath,
      repo: defaultRepo,
      head,
      since,
      ...extra,
    };
    if (asJson) {
      process.stdout.write(JSON.stringify(out, null, 2) + "\n");
    } else {
      const tag = verdict === "pass" ? "✓" : verdict === "fail" ? "✗" : "⊘";
      console.log(`${tag} merge-admission-compliance: ${verdict}` + (extra.reason ? ` — ${extra.reason}` : ""));
      for (const v of extra.violations ?? []) console.log(`   · ${v.taskId} (${v.changeId ?? "-"}) — ${v.reason}`);
      for (const u of extra.unjudgeable ?? []) console.log(`   · 判不出 ${u.taskId} (${u.changeId ?? "-"}) — ${u.reason}`);
      if (extra.changes?.length) console.log(`   → change(s): ${extra.changes.join(", ")}`);
    }
    process.exit(verdict === "pass" ? 0 : verdict === "fail" ? 1 : 2);
  };

  if (Number.isNaN(sinceMs)) {
    emit("block", { reason: `--since 不是 YYYY-MM-DD（实得 ${JSON.stringify(sinceRaw)}）` });
  }
  if (!existsSync(dbPath)) emit("block", { reason: `ledger not found: ${dbPath}（判不出不是通过）` });

  let Database;
  try {
    Database = require("better-sqlite3");
  } catch (err) {
    emit("block", { reason: `better-sqlite3 unavailable: ${String(err?.message ?? err)}` });
  }
  let db;
  try {
    db = new Database(dbPath, { readonly: true });
  } catch (err) {
    emit("block", { reason: `cannot open ledger: ${String(err?.message ?? err)}` });
  }

  let rows;
  try {
    rows = db.prepare("SELECT task_id, change_id, kind, status, repo, branch, card, updated_at FROM task_ledger WHERE status = 'done'").all();
  } catch (err) {
    emit("block", { reason: `cannot read task_ledger: ${String(err?.message ?? err)}` });
  }

  const scoped = rows
    .map(cardFacts)
    .filter((t) => t.kind === "implement")
    .filter((t) => !filter.length || filter.includes(t.changeId ?? ""))
    .filter((t) => sinceMs === null || t.updatedAt >= sinceMs);

  const violations = [];
  const unjudgeable = [];
  const passed = [];
  const skipped = [];
  for (const t of scoped) {
    let events = [];
    try {
      events = db
        .prepare("SELECT detail, at FROM task_events WHERE task_id = ? AND kind = 'task.merge_admission' ORDER BY id DESC")
        .all(t.taskId)
        .map((r) => {
          let detail = {};
          try { detail = JSON.parse(r.detail || "{}"); } catch { detail = {}; }
          return { detail, at: r.at };
        });
    } catch (err) {
      unjudgeable.push({ taskId: t.taskId, changeId: t.changeId, reason: `task_events 读不到: ${String(err?.message ?? err)}` });
      continue;
    }
    const admission = admissionOf(events);
    const trajectory = mergeTrajectoryOf({ repo: t.repo ?? defaultRepo, branch: t.branch, head });
    const j = judgeCard({ taskId: t.taskId, changeId: t.changeId, merged: trajectory.merged, admission });
    if (!j.checked) {
      unjudgeable.push({ ...j.unjudgeable, reason: `${j.unjudgeable.reason}${trajectory.reason ? `；${trajectory.reason}` : ""}` });
    } else if (j.ok && j.merged === false) {
      skipped.push({ taskId: t.taskId, changeId: t.changeId, reason: "分支未合入 HEAD（不在本探针判据内）" });
    } else if (j.ok) {
      passed.push({
        taskId: t.taskId,
        changeId: t.changeId,
        via: trajectory.via,
        commit: trajectory.commit ?? null,
        overrideReason: j.admission?.overrideReason ?? null,
      });
    } else {
      violations.push({ ...j.violation, via: trajectory.via, commit: trajectory.commit ?? null });
    }
  }

  const changes = [...new Set([...violations, ...passed].map((r) => r.changeId).filter(Boolean))].sort();
  const judged = passed.length + violations.length;
  if (violations.length > 0) {
    emit("fail", {
      checked: scoped.length,
      merged: judged,
      skipped: skipped.length,
      changes,
      violations,
      unjudgeable,
      reason: `${violations.length} 张已合入卡没有 detail.ok=true 的 task.merge_admission`,
    });
  }
  if (unjudgeable.length > 0) {
    emit("block", {
      checked: scoped.length,
      merged: judged,
      skipped: skipped.length,
      changes,
      violations,
      unjudgeable,
      reason: `${unjudgeable.length} 张卡判不出（判不出不是通过）`,
    });
  }
  if (judged === 0) {
    emit("block", {
      checked: scoped.length,
      merged: 0,
      skipped: skipped.length,
      changes,
      violations,
      unjudgeable,
      reason: `since ${since} 内没有已合入的 done 实现卡可判（判不出不是通过）`,
    });
  }
  emit("pass", {
    checked: scoped.length,
    merged: judged,
    skipped: skipped.length,
    changes,
    violations,
    unjudgeable,
    cards: passed,
    note: `${judged} 张已合入卡均有 ok 的 merge_admission`,
  });
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main(process.argv.slice(2));
