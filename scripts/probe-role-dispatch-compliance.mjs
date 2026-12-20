#!/usr/bin/env node
// ── probe-role-dispatch-compliance: did the COORDINATOR verify by hand what a
//    verifier role should have produced? ──────────────────────────────────────
//
// WHY (2026-12-11, user): "为什么你不知道按这种模式工作，要提醒才这样——这是机制
// 问题." The coordinator (main session) repeatedly "verified" a batch by running
// `node --test` itself instead of dispatching the verifier role. Nothing
// MACHINE-CHECKED that, so the lazy path (do it myself) was always available and
// invisible. This probe makes it a computable red: a task that settled `done`
// whose acceptance was real-verification-worthy but whose evidence `byRole` is
// not `verifier` is a compliance violation — unless an explicit
// coordinator-override WITH A REASON was recorded.
//
// CONTRACT (openspec/changes/role-dispatch-by-default, capability
// role-dispatch-contract):
//   1. every task.gate event carries `byRole` ∈ implementer|verifier|coordinator;
//   2. a done task whose acceptance touched real CI / a real device / an
//      acceptance probe MUST show byRole=verifier, or a coordinator-override
//      carrying a reason. An unreasoned override is NOT an override.
//
// VERDICT (three-state, exit 0/1/2):
//   pass    — every done task needing verification has verifier (or reasoned override) evidence
//   fail    — ≥1 done task verified outside the verifier role without a reasoned override
//   unknown — ledger unreadable / missing, or --change named a change with nothing judgeable
//             （判不出不是通过）
//
// "needs verification" = at least one check is a real-world judge (ci pass, or
// acceptance whose evidence ran browser-steps). A pure file-whitelist pass does
// not need a verifier.
//
// USE AT BATCH CLOSE (task 3.1 hand-off): `--change <id>[,<id2>]` judges only the
// changes the batch just settled. A named change with no done real-check task
// returns `unknown` — a batch tail must never read "nothing to judge" as green.
//
// ── DIMENSION 2 (2026-12-12, user's fourth time): coordinator implementation ──
// "你做的工作其实是 tide 某个岗位应该做的." The dimension above judges done
// CARDS; a coordinator who edits source by hand never creates a card, so the
// ledger stays silent. This dimension judges the COMMIT face instead: every
// commit in a range that touches SOURCE must either carry a lane marker
// `tide(<taskId>): ...` (the collector's subject — see
// scripts/tide-run-backlog.mjs deliverySubject) or a `coordinator-override:
// <reason>` line in its message.
//   lane-worker          — carries tide(<taskId>) → a lane produced it
//   coordinator-override — carries the reason line → allowed, and still LISTED
//   orphan               — source touched, neither of the two → named, exit 1
// SCOPE: openspec/ + docs/ + *.md commits are the coordinator's natural face and
// are never orphans (`docs-only`, not judged). MERGES are not judged either:
// resolving a source conflict is the coordinator's own job, so a merge that did
// touch source is COUNTED AND SHOWN but never fails the gate.
// NOT A PUSH GATE: visible + named + in the red-item ledger. Blocking a push
// teaches `SKIP_LINT_HOOK` all over again (2026-12-12: 阻塞即激励绕过).
//   node scripts/probe-role-dispatch-compliance.mjs --since <ref> [--head <ref>]
//        [--repo <path>] [--json]

import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { isPgBackend, syncSqlLines } from "../lib/tide-sync-db.js";

// ── pure judge (no fs/db; exported for unit tests) ──────────────────────────

/**
 * Does this gate detail's acceptance need a REAL verifier?
 * `ci` passing or `acceptance` evidence that ran browser-steps = the real world
 * answered; a local `node --test` never produces either.
 */
export function needsVerification(detail) {
  const checks = Array.isArray(detail?.checks) ? detail.checks : [];
  return checks.some((c) => {
    if (c?.id === "ci") return c.status === "pass";
    if (c?.id === "acceptance") {
      const items = c?.evidence?.items;
      return Array.isArray(items) && items.some((it) => it?.evidence?.browser || it?.kind === "browser-steps");
    }
    return false;
  });
}

/**
 * The reason of a coordinator-override, or null.
 * Accepted shapes (all end up in the ledger's task.gate detail):
 *   coordinatorOverride: "why I did it myself"
 *   coordinatorOverride: { reason: "..." }
 *   override: "..." | { reason: "..." }
 *   coordinatorOverride: true + overrideReason: "..."
 * A bare `true` is an assertion, not a record: it carries no reason and MUST
 * NOT excuse the coordinator (spec: 带理由的显式记录).
 */
export function overrideReasonOf(detail) {
  const raw = detail?.coordinatorOverride ?? detail?.override;
  let reason = null;
  if (typeof raw === "string") reason = raw;
  else if (raw && typeof raw === "object") reason = raw.reason ?? null;
  if (!reason && typeof detail?.overrideReason === "string") reason = detail.overrideReason;
  const trimmed = typeof reason === "string" ? reason.trim() : "";
  return trimmed ? trimmed : null;
}

/** Was an override asserted at all? (so a failing one can say why it failed) */
function overrideAsserted(detail) {
  const raw = detail?.coordinatorOverride ?? detail?.override;
  return raw !== undefined || typeof detail?.overrideReason === "string";
}

/**
 * Judge one done task's latest gate event. Pure: returns what the caller should
 * record — { checked:false } when no verifier was ever needed.
 */
export function judgeTask({ taskId, changeId = null, detail }) {
  if (!needsVerification(detail)) return { checked: false };
  const byRole = typeof detail?.byRole === "string" && detail.byRole ? detail.byRole : "unknown";
  const overrideReason = overrideReasonOf(detail);
  if (byRole === "verifier") return { checked: true, ok: true, byRole };
  if (overrideReason) {
    // Explicitly allowed — and still recorded, so the bypass is legible later.
    return { checked: true, ok: true, byRole, override: { taskId, changeId, byRole, reason: overrideReason } };
  }
  const reason = overrideAsserted(detail)
    ? `done with real-check evidence by byRole=${byRole}; override asserted WITHOUT a reason — an unreasoned override is not an override`
    : byRole === "unknown"
      ? "done with real-check evidence but the gate event carries no byRole (pre-contract evidence cannot prove a verifier)"
      : `done with real-check evidence produced by byRole=${byRole} (not verifier, no override)`;
  return { checked: true, ok: false, byRole, violation: { taskId, changeId, byRole, reason } };
}

// ── dimension 2: pure judge over a commit range (no git, no fs) ─────────────

/**
 * Is this changed path "源码" for the purposes of this gate?
 *
 * openspec/ and docs/ trees plus markdown are the coordinator's natural face:
 * writing a proposal or a task list is not implementation. Everything else —
 * server/, lib/, scripts/, packages/, cron.js, package.json, .githooks/ — is.
 * A change can tighten this list; it must not widen it without re-reading the
 * 2026-12-12 note (判据面必须覆盖源码，不是「所有提交」).
 */
export function isSourcePath(file) {
  const p = String(file ?? "")
    .trim()
    .replace(/^\.\//, "");
  if (!p) return false;
  if (p.startsWith("openspec/") || p.startsWith("docs/")) return false;
  if (/\.(md|mdx|txt|rst)$/i.test(p)) return false;
  return true;
}

/**
 * The task id of a lane delivery subject — `tide(<taskId>): …` — or null.
 *
 * The canonical producer is scripts/tide-run-backlog.mjs `deliverySubject`
 * (`tide(${id}): ${change} 交付`); a lane worker that hand-writes its subject
 * without the marker is the shape this gate exists to make visible, so the
 * match is deliberately strict (marker must be a standalone token, not prose).
 */
export function laneTaskIdOf(subject) {
  const m = /(?:^|\s)tide\(([^()\s]+)\)\s*[:：]/.exec(String(subject ?? ""));
  return m ? m[1] : null;
}

/**
 * The reason carried by a `coordinator-override: <reason>` line, or null.
 * Same contract as overrideReasonOf() above: an assertion without a reason is
 * not an override. A bare `Co-Authored-By: coordinator` is an assertion.
 */
export function overrideReasonOfMessage(message) {
  const m = /^[ \t]*coordinator-override[ \t]*[:：][ \t]*(.*)$/im.exec(String(message ?? ""));
  const reason = m ? m[1].trim() : "";
  return reason || null;
}

/** Was an override asserted at all? (so a failing one can say why it failed) */
export function overrideAssertedInMessage(message) {
  const text = String(message ?? "");
  return (
    /^[ \t]*coordinator-override[ \t]*[:：]/im.test(text) ||
    /^[ \t]*co-authored-by[ \t]*:[ \t]*coordinator\b/im.test(text)
  );
}

/**
 * Classify ONE commit. Pure.
 *   { sha, author, subject, files, parents } → { kind, taskId?, reason?, sourceFiles }
 * Precedence, and why:
 *   merge     — >1 parent. Conflict resolution is the coordinator's own job;
 *               source edits found there are `sourceFiles` for VISIBILITY only.
 *   docs-only — no source file at all → nothing to judge ("天然是协调者的").
 *   lane-worker          — source + tide(<taskId>)
 *   coordinator-override — source + a REASONED override line
 *   orphan               — source + neither → the drift this gate names
 */
export function classifyCommit({ sha = "", author = "", subject = "", body = "", files = [], parents = [] } = {}) {
  const fileList = Array.isArray(files) ? files : String(files ?? "").split("\n");
  const sourceFiles = fileList.map((f) => String(f ?? "").trim()).filter(Boolean).filter(isSourcePath);
  const parentList = Array.isArray(parents) ? parents.filter(Boolean) : String(parents ?? "").split(/\s+/).filter(Boolean);
  const base = {
    sha: String(sha ?? "").trim(),
    author: String(author ?? "").trim(),
    subject: String(subject ?? "").trim(),
    sourceFiles,
  };
  if (parentList.length > 1) return { ...base, kind: "merge" };
  if (sourceFiles.length === 0) return { ...base, kind: "docs-only" };
  const taskId = laneTaskIdOf(base.subject);
  if (taskId) return { ...base, kind: "lane-worker", taskId };
  const message = `${base.subject}\n\n${String(body ?? "")}`;
  const reason = overrideReasonOfMessage(message);
  if (reason) return { ...base, kind: "coordinator-override", reason };
  return {
    ...base,
    kind: "orphan",
    reason: overrideAssertedInMessage(message)
      ? "override asserted WITHOUT a reason — an unreasoned override is not an override"
      : "source change with neither a tide(<taskId>) subject nor a coordinator-override reason",
  };
}

/**
 * Classify a whole range. Pure.
 * `verdict` is `unknown` for an empty range — a mistyped ref must never read
 * as green (same discipline as the ledger dimension: 判不出不是通过).
 */
export function classifyRange(commits = []) {
  const classified = (Array.isArray(commits) ? commits : []).map(classifyCommit);
  const pick = (kind) => classified.filter((c) => c.kind === kind);
  const orphans = pick("orphan");
  const merges = pick("merge");
  return {
    verdict: classified.length === 0 ? "unknown" : orphans.length ? "fail" : "pass",
    total: classified.length,
    laneWorker: pick("lane-worker"),
    overrides: pick("coordinator-override"),
    orphans,
    merges,
    docsOnly: pick("docs-only"),
    // Visibility only, never a failure: a merge that resolved source conflicts.
    mergeSourceEdits: merges.filter((c) => c.sourceFiles.length > 0),
    commits: classified,
  };
}

/**
 * Parse `git log --cc --name-only --format=%x1e%H%x1f%p%x1f%an%x1f%s%x1f%b%x1f`
 * output into commit records. `--cc` is what makes a merge's conflict-resolved
 * file list appear at all (a plain --name-only prints nothing for merges).
 */
export function parseGitLog(raw) {
  return String(raw ?? "")
    .split("\x1e")
    .map((chunk) => chunk.replace(/^\r?\n/, ""))
    .filter((chunk) => chunk.trim())
    .map((chunk) => {
      const f = chunk.split("\x1f");
      return {
        sha: (f[0] ?? "").trim(),
        parents: (f[1] ?? "").trim().split(/\s+/).filter(Boolean),
        author: (f[2] ?? "").trim(),
        subject: (f[3] ?? "").trim(),
        body: (f[4] ?? "").trim(),
        files: (f[5] ?? "").split("\n").map((s) => s.trim()).filter(Boolean),
      };
    })
    .filter((c) => /^[0-9a-f]{7,40}$/i.test(c.sha));
}

/** Read `since..head` from a repo. Returns { ok, range, commits } | { ok:false, error }. */
export function readCommits({ repo = process.cwd(), since, head = "HEAD", exec = spawnSync } = {}) {
  const range = `${since}..${head}`;
  const res = exec(
    "git",
    ["-C", repo, "log", "--cc", "--name-only", "--format=%x1e%H%x1f%p%x1f%an%x1f%s%x1f%b%x1f", range],
    { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
  );
  if (res?.error) return { ok: false, range, error: String(res.error.message ?? res.error) };
  if (res?.status !== 0) {
    return { ok: false, range, error: String(res?.stderr || `git log exited ${res?.status}`).trim() };
  }
  return { ok: true, range, commits: parseGitLog(res.stdout) };
}

// ── CLI ───────────────────────────────────────────────────────────────────

const require = createRequire(import.meta.url);

function filesLine(files, max = 3) {
  const list = Array.isArray(files) ? files : [];
  const shown = list.slice(0, max).join(", ");
  return list.length > max ? `${shown} +${list.length - max}` : shown || "-";
}

/**
 * Dimension 2 CLI: judge `--since <ref>[..--head]` for coordinator implementation.
 * Visible, never blocking — this reader is not wired into pre-push (1.3 keeps the
 * launchd/red-item route for exactly that reason).
 */
function commitDimension({ repo, since, head, asJson }) {
  const emit = (verdict, extra) => {
    const out = { probe: "coordinator-implementation", verdict, repo, ...extra };
    if (asJson) {
      process.stdout.write(JSON.stringify(out, null, 2) + "\n");
    } else {
      const tag = verdict === "pass" ? "✓" : verdict === "fail" ? "✗" : "⊘";
      console.log(`${tag} coordinator-implementation: ${verdict}` + (extra.reason ? ` — ${extra.reason}` : ""));
      if (extra.counts) console.log(`   · ${extra.counts}`);
      for (const o of extra.overrides ?? []) {
        console.log(`   · override: ${o.sha.slice(0, 9)} (${o.author || "-"}) — ${o.reason}`);
      }
      for (const o of extra.orphans ?? []) {
        console.log(`   · orphan: ${o.sha.slice(0, 9)} (${o.author || "-"}) ${o.subject} — ${filesLine(o.sourceFiles)}`);
      }
      for (const m of extra.mergeSourceEdits ?? []) {
        console.log(`   · merge 手解冲突触碰源码（列出、不判）: ${m.sha.slice(0, 9)} ${m.subject} — ${filesLine(m.sourceFiles)}`);
      }
      if (verdict === "fail") {
        console.log("   → 让某个 lane 重做，或在 commit body 补一行 `coordinator-override: <理由>`（可见即足够；本闸不阻塞推送）");
      }
    }
    process.exit(verdict === "pass" ? 0 : verdict === "fail" ? 1 : 2);
  };

  if (!since) return emit("unknown", { reason: "--since needs a ref（如 81f359037~20）" });

  const read = readCommits({ repo, since, head });
  if (!read.ok) return emit("unknown", { range: read.range, reason: `git log unreadable: ${read.error}（判不出不是通过）` });

  const r = classifyRange(read.commits);
  const counts =
    `lane-worker ${r.laneWorker.length} · override ${r.overrides.length} · orphan ${r.orphans.length}` +
    ` · docs-only ${r.docsOnly.length} · merge ${r.merges.length}` +
    (r.mergeSourceEdits.length ? `（其中 ${r.mergeSourceEdits.length} 个手解冲突触碰源码）` : "");
  const base = {
    range: read.range,
    counts,
    total: r.total,
    laneWorker: r.laneWorker,
    overrides: r.overrides.map((o) => ({ sha: o.sha, author: o.author, subject: o.subject, reason: o.reason })),
    orphans: r.orphans,
    mergeSourceEdits: r.mergeSourceEdits,
  };

  if (r.verdict === "unknown") {
    return emit("unknown", { ...base, reason: `${read.range} 里没有提交（判不出不是通过）` });
  }
  if (r.verdict === "fail") {
    return emit("fail", {
      ...base,
      reason: `${r.orphans.length} commit(s) 触碰源码但既无 tide(<taskId>) 也无带理由的 coordinator-override`,
    });
  }
  const sourceCount = r.laneWorker.length + r.overrides.length;
  return emit("pass", {
    ...base,
    reason:
      sourceCount === 0
        ? `${read.range}: 没有源码提交（openspec/docs/merge 是协调者的自家面），无需判`
        : `${read.range}: ${sourceCount} 个源码提交全部来自 lane 或已申报 override`,
  });
}

function main(argv) {
  const arg = (name, dflt) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] : dflt;
  };
  const has = (name) => argv.includes(`--${name}`);
  const asJson = has("json");

  // Dimension 2 is selected by the range flag; without it the ledger dimension
  // runs exactly as before (same CLI, same exit codes).
  if (has("since")) {
    return commitDimension({
      repo: arg("repo", process.env.TIDE_REPO || process.cwd()),
      since: arg("since", ""),
      head: arg("head", "HEAD"),
      asJson,
    });
  }

  const dbPath = arg("db", process.env.TIDE_DB || path.join(os.homedir(), ".facet", "tide.db"));
  const filter = String(arg("change", "") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  function emit(verdict, extra) {
    const out = { probe: "role-dispatch-compliance", verdict, db: dbPath, ...extra };
    if (asJson) process.stdout.write(JSON.stringify(out, null, 2) + "\n");
    else {
      const tag = verdict === "pass" ? "✓" : verdict === "fail" ? "✗" : "⊘";
      console.log(`${tag} role-dispatch-compliance: ${verdict}` + (extra.reason ? ` — ${extra.reason}` : ""));
      for (const v of extra.violations ?? []) console.log(`   · ${v.taskId} (${v.changeId ?? "-"}) — ${v.reason}`);
      if (extra.changes?.length) console.log(`   → change(s): ${extra.changes.join(", ")}`);
      for (const o of extra.overrides ?? []) console.log(`   · override recorded: ${o.taskId} (${o.changeId ?? "-"}) — reason: ${o.reason}`);
    }
    process.exit(verdict === "pass" ? 0 : verdict === "fail" ? 1 : 2);
  }

  if (!existsSync(dbPath)) emit("unknown", { reason: `ledger not found: ${dbPath}（判不出不是通过）` });

  // PG-first（2026-12-21 同族修复）：权威台账在 PG 时 SQLite 副本是冻结的，
  // 读它会给出陈旧判词（实测把 PG 上 queued 的卡判成 done 违规）。syncSqlRows
  // 与 tide CLI 同源；无 PG 时才走 better-sqlite3。
  let query;
  let Database = null;
  if (isPgBackend()) {
    query = (sql, params = []) => {
      const interpolated = params.reduce((acc, v) => acc.replace("?", `'${String(v).replace(/'/g, "''")}'`), sql);
      const lines = syncSqlLines(interpolated);
      return lines.map((line) => {
        const m = interpolated.match(/SELECT (.+?) FROM/i);
        const cols = m ? m[1].split(",").map((c) => c.trim().replace(/\s+AS\s+\w+$/i, "").split(".").pop()) : ["task_id", "change_id", "status"];
        const vals = line.split("|");
        const row = {};
        cols.forEach((c, i) => { row[c] = vals[i]; });
        return row;
      });
    };
    query.one = (sql, params = []) => query(sql, params)[0] ?? null;
  } else {
    try {
      Database = require("better-sqlite3");
    } catch (err) {
      emit("unknown", { reason: `better-sqlite3 unavailable: ${String(err?.message ?? err)}` });
    }
  }

  if (!query) {
    let db;
    try {
      db = new Database(dbPath, { readonly: true });
    } catch (err) {
      emit("unknown", { reason: `cannot open ledger: ${String(err?.message ?? err)}` });
    }
    query = (sql, params = []) => db.prepare(sql).all(...params);
    query.one = (sql, params = []) => db.prepare(sql).get(...params);
  }

  let rows;
  try {
    rows = query("SELECT task_id, change_id, status FROM task_ledger WHERE status = 'done'");
  } catch (err) {
    emit("unknown", { reason: `cannot read task_ledger: ${String(err?.message ?? err)}` });
  }

  const violations = [];
  const overrides = [];
  const judgedChanges = new Set();
  let checked = 0;
  for (const t of rows) {
    if (filter.length && !filter.includes(t.change_id ?? "")) continue;
    let detail = null;
    try {
      const ev = query.one("SELECT detail FROM task_events WHERE task_id = ? AND kind = 'task.gate' ORDER BY id DESC LIMIT 1", [t.task_id]);
      if (ev?.detail) detail = JSON.parse(ev.detail);
    } catch { /* unparseable → cannot judge this row, skip (never a false pass) */ }
    if (!detail) continue;

    const j = judgeTask({ taskId: t.task_id, changeId: t.change_id ?? null, detail });
    if (!j.checked) continue; // pure whitelist/openspec — no verifier needed
    checked += 1;
    if (t.change_id) judgedChanges.add(t.change_id);
    if (j.override) overrides.push(j.override);
    if (j.violation) violations.push(j.violation);
  }

  // A named change with nothing judgeable is `unknown`, never a green: a batch
  // tail that just settled `X` must not read "no rows" as "X is verified".
  const unjudgeable = filter.filter((c) => !judgedChanges.has(c));
  if (unjudgeable.length > 0) {
    emit("unknown", {
      checked,
      changes: [...judgedChanges].sort(),
      overrides,
      reason: `nothing to judge for change(s): ${unjudgeable.join(", ")}（无 done 且含真验证 checks 的 task）`,
    });
  }

  const changes = [...new Set(violations.map((v) => v.changeId).filter(Boolean))].sort();
  if (violations.length === 0) {
    emit("pass", {
      checked,
      changes: [...judgedChanges].sort(),
      overrides,
      note: checked === 0 ? "no done task needed real verification" : `${checked} real-check done task(s) all verifier/reasoned-override`,
    });
  }
  emit("fail", {
    checked,
    changes,
    violations,
    overrides,
    reason: `${violations.length} done task(s) verified outside the verifier role — dispatch --role verifier (or record coordinator-override with a reason)`,
  });
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main(process.argv.slice(2));
