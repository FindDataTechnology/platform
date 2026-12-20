// ── judge-fix: red CI becomes a work item, not an eternal wait ───────────────
//
// WHY (2026-12-13 16:30, user)：「CI/CD 可见，所以一直卡住也没人管… 有些情况最好
// 是 ai 自动处理的」。The judge (public-repo CI) is the only source of the `ci`
// predicate for every tide card — and nothing owns repairing it. app-build had
// been red for three days (rerun included); 42 ready cards starved on `ci` for
// two hours while the red was perfectly visible. Visibility is not management.
//
// This module is the pure planner: given the failing check-runs of the newest
// snapshot, decide which `fix-ci-<workflow>` change directories must exist.
// The reader creates the skeletons (proposal + tasks.yaml with a verify card
// whose acceptance is "that workflow is green on the public repo"); the pump's
// first-dispatch then ignites them exactly like any other change — implement,
// review, verify, admit. The judge is repaired through the same pipeline it
// judges.
//
// Naming: `fix-ci-<slug>-<YYYYMMDD>`. The date suffix keeps refiling legal after
// an earlier fix change was archived (archive dirs carry their own date prefix;
// reusing the bare name would read as a stale duplicate).

/** Slugify a workflow name into a change-id fragment. */
export function workflowSlug(name) {
  return String(name ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "unknown";
}

/**
 * Pure planner.
 * @param {Array<{workflow: string, path?: string|null, runId?: string|null, jobs?: string[]}>} failing
 *   One entry per FAILING WORKFLOW (already grouped by run — the reader does the
 *   grouping; job-level duplicates of one run must arrive as one entry).
 * @param {object} opts
 * @param {string[]} [opts.existingChangeIds]  active openspec/changes dir names
 * @param {string[]} [opts.archivedChangeIds]  archive dir names (date-prefixed)
 * @param {string}   [opts.date]               YYYYMMDD for the suffix
 * @returns {Array<{changeId: string, workflow: string, path: string|null, runId: string|null, jobs: string[]}>}
 */
export function planJudgeFixes(failing, { existingChangeIds = [], archivedChangeIds = [], date = null, openTwinRunIds = new Map() } = {}) {
  const day = date ?? new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const existing = new Set(existingChangeIds);
  // Archive dirs are named `<date>-<changeId>`; the collision probe compares
  // bare ids, so the date prefix must be stripped here or the -2/-3 suffix
  // branch never fires (measured 2026-12-14: the reader re-minted the bare
  // fix-ci-ci-20261214 id despite its archived namesake).
  const archived = new Set(
    (archivedChangeIds ?? []).map((id) => String(id).replace(/^\d{4}-\d{2}-\d{2}-/, "")),
  );
  const out = [];
  const seen = new Set();
  for (const f of Array.isArray(failing) ? failing : []) {
    const workflow = typeof f?.workflow === "string" ? f.workflow.trim() : "";
    if (!workflow) continue;
    // An earlier fix for the same workflow, still open (ANY day): the open one
    // owns the repair. A workflow that keeps failing for days must not mint a
    // new dated card daily (12-13: app-build had been red three days running —
    // daily suffixes would pile up sibling cards for one repair).
    // An open twin owns the repair ONLY while it is about the SAME red. The
    // reader passes the twin's recorded evidence (its runId); when the failing
    // run today differs from the one the open change was filed against, that
    // change's acceptance can never fire on the new evidence — its implementer
    // opens turns with nothing to do and exits `opening_only_no_deliverable`
    // (measured 2026-12-14: fix-ci-ci-20261213 froze on a 12-13 runId while the
    // live red was resources-page.spec.js). Same red → twin stands; new red →
    // a fresh dated change is filed alongside.
    const openTwin = [...existing].find((n) => n.startsWith(`fix-ci-${workflowSlug(workflow)}-`));
    if (openTwin && (f.runId == null || openTwinRunIds.get(openTwin) == null || String(openTwinRunIds.get(openTwin)) === String(f.runId))) continue;
    let changeId = `fix-ci-${workflowSlug(workflow)}-${day}`;
    if (seen.has(changeId)) continue;
    seen.add(changeId);
    if (existing.has(changeId)) continue;                       // already filed today
    // A same-day namesake that was ARCHIVED must not veto refiling silently:
    // an active dir can exist alongside it (the reader filed the repair again
    // for a NEW red — old runId, and drive's archivedOf used to read the pair
    // as "archived"), but when only the archive exists the fresh id collides
    // with history and any later heal would resurrect-or-conflict. Suffix the
    // id instead; archive stays untouched (finddata-39, 2026-12-14).
    for (let n = 2; archived.has(changeId) || existing.has(changeId); n += 1) {
      changeId = `fix-ci-${workflowSlug(workflow)}-${day}-${n}`;
    }
    // Archived earlier fixes do NOT block refiling: a workflow can break again
    // after its previous repair shipped, and the date suffix is what keeps the
    // new change id distinct from the archived one.
    out.push({ changeId, workflow, path: f.path ?? null, runId: f.runId ?? null, jobs: Array.isArray(f.jobs) ? f.jobs : [] });
  }
  return out;
}

// Extract the failing TEST FILES from a CI job log. GitHub's unit-shard runner
// prints `· FAIL <path>` per failed file (and `✖ <path>` lines the same way);
// the blanket scripts/test/e2e whitelist made the implementer hunt for the real
// red for a whole opening round. Pure so the extraction is judged without gh.
export function failingFilesFromLog(logText) {
  const files = new Set();
  for (const line of String(logText ?? "").split("\n")) {
    const m = /(?:· FAIL|✖)\s+([\w./@-]+\.(?:mjs|cjs|js|ts|tsx|jsx|py))/.exec(line);
    if (m) files.add(m[1]);
  }
  return [...files].sort();
}

/** Render the four skeleton files for one planned fix. */
export function renderJudgeFixFiles(fix, { snapshotSha = null, createdAt = null } = {}) {
  const at = createdAt ?? new Date().toISOString();
  const jobs = fix.jobs.length ? fix.jobs.map((j) => `  - ${j}`).join("\n") : "  - (job list unavailable)";
  const failingFiles = Array.isArray(fix.failingFiles) ? fix.failingFiles : [];
  const failingBlock = failingFiles.length ? `\n- failing test files (from the job log):\n${failingFiles.map((f) => `  - \`${f}\``).join("\n")}` : "";
  const evidence = [
    `- workflow: \`${fix.workflow}\``,
    fix.runId ? `- run: ${fix.runId}` : null,
    fix.path ? `- workflow file: \`${fix.path}\`` : null,
    snapshotSha ? `- snapshot commit: \`${snapshotSha}\`` : null,
    `- failed jobs:\n${jobs}${failingBlock}`,
    `- filed at: ${at} (tide-ci-reader, automatic)`,
  ].filter(Boolean).join("\n");

  const workflowArg = fix.path ?? fix.workflow;
  return {
    ".openspec.yaml": "schema: spec-driven\nskip_specs: true\n",
    "proposal.md": `---
story: none
story_exempt_reason: "一次性事故修复：CI 判官红自动立案（tide-ci-reader 自动，skip_specs）"
---

# Proposal: ${fix.changeId}

## Why

自动归档（tide-ci-reader）：公开仓最新快照的 \`${fix.workflow}\` workflow 失败，且首轮
rerun 未能转绿。CI 是全部 tide 卡片 \`ci\` 判据的唯一来源——判官红而无人拥有，
所有等待 ci 的卡会无限饿死。

失败证据（自动记录）：
${evidence}

## What Changes

1. 复现并定位 \`${fix.workflow}\` 的失败根因（先读该 run 的 \`--log-failed\`，本地按同一
   命令复现；CI 与本地差异先装 CI 同版本工具）。
2. 最小改动修复；改动面限定在使该 workflow 转绿所必需的文件。
3. 不许靠改 workflow 的重试/超时参数「绕过」失败——除非证据表明失败本身就是
   超时/资源类。

## 判据

- \`${fix.workflow}\` 在公开仓对含本修复的快照跑绿（verify 卡的接受证据）。
`,
    "tasks.yaml": `tasks:
  - id: "1.1"
    kind: implement
    role: tide-implementer
    change: ${fix.changeId}
    # An implement card MUST name its files (12-13: the plan gate refuses an
    # empty whitelist — no judgeable scope, and the harness tiering cannot see
    # the card's size). The workflow file alone starved a whole card before:
    # the real repair surface for a red is the failing TEST tree (e2e/ or the
    # unit shard files), and 63 deliveries were judged outside_whitelist
    # (fix-ci-ci-20261213's note, 12-14). Declare all three faces; the
    # implementer narrows further in its delivery.
    files: [${[...new Set([
      ...failingFiles,
      // The failing file's own directory too: the repair often lands in the
      // source module the test imports (lib/flow-weight.test.mjs judges
      // lib/ + server/tide-task-plan.js), and a files-only whitelist starves
      // exactly like the old workflow-file-only one did.
      ...failingFiles.map((f) => f.replace(/[^/]+$/, "")).filter(Boolean),
      ...(fix.path && !fix.path.startsWith(".github/workflows/") ? [fix.path] : []),
      ...(failingFiles.length ? [] : [".github/workflows/", "e2e/", "scripts/", "test/"]),
    ])].map((v) => JSON.stringify(v)).join(", ")}]
    priority: 10
    acceptance:
      - id: failure-evidence-read
        kind: command-succeeds
        command: gh run view ${fix.runId ?? "<run-id>"} -R FindDataTechnology/platform --log-failed >/dev/null
    cls: codeable
  - id: "2.1"
    kind: review
    role: tide-reviewer
    change: ${fix.changeId}
    needs: ["1.1"]
    files: []
    acceptance:
      - id: reviewed
        kind: command-succeeds
        command: npx openspec validate ${fix.changeId} --strict
    cls: codeable
  - id: "3.1"
    kind: verify
    role: tide-verifier
    change: ${fix.changeId}
    needs: ["2.1"]
    files: []
    acceptance:
      - id: workflow-green-on-public
        kind: command-succeeds
        command: gh run list -R FindDataTechnology/platform --workflow ${workflowArg} --limit 1 --json conclusion --jq '.[0].conclusion' | grep -qx success
    cls: codeable
`,
    "tasks.md": `# 任务：${fix.changeId}

- [ ] 1.1 复现并定位 \`${fix.workflow}\` 失败根因，最小改动修复
- [ ] 2.1 审核
- [ ] 3.1 验证：\`${fix.workflow}\` 在公开仓跑绿
`,
  };
}
