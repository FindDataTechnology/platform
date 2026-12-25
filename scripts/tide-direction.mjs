#!/usr/bin/env node
// tide direction — 方向演进的批量计划与落库（面向 BDD 的蓝图/change 漂移收口）。
//
//   tide direction status [--json] [--root <repo>]
//   tide direction plan   [--out <file>] [--json] [--root <repo>]
//   tide direction apply  --from <file> [--dry-run] [--json] [--root <repo>] [--no-archive-dirs]
//
// plan 只读：把 PG 活跃 change × 当前蓝图 story 生命周期/契约 hash 变成一张
// 可审阅的 disposition 表（keep/quarantine/superseded/cancelled）。
// apply 按审阅后的 plan 批量落 PG（setChangeDirection）+ 把 cancelled/superseded
// 的活跃 openspec 目录移到 archive/。
import { existsSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isScriptEntry } from "./lib/entrypoint.mjs";
import { loadBlueprints } from "./check-product-blueprint.mjs";
import {
  DIRECTION_DISPOSITIONS,
  contractHashForStories,
  planDirection,
  storyExemptionOfChange,
  storyMapOfBlueprints,
  storyIdsOfChange,
} from "../lib/direction-evolution.js";
import {
  RESIDUE_APPLY_SCHEMA,
  RESIDUE_LIST_SCHEMA,
  RESIDUE_PLAN_SCHEMA,
  buildResidueInventory,
  isResidueWorktreePath,
  orphanResidueChangeId,
  parseLiveProcessesFromPs,
  validateResiduePlanRow,
} from "../lib/direction-residue.js";
import {
  captureResidueSnapshot,
  inspectWorktreeStats,
  isCommitAncestor,
  listWorktrees,
  preserveResidueRef,
  readLsofCwds,
  readPsOutput,
  removeWorktree,
  resolveResidueMainTip,
} from "../lib/direction-residue-ops.js";
import {
  activeResidueChangeIds,
  ensureDirectionResidueTable,
  listResidueEvents,
  recordResidueEvent,
} from "../lib/direction-residue-store.js";
import { listChanges, setChangeDirection } from "../lib/tide-change-store.js";

const HELP = `用法:
  tide direction status [--json] [--root <repo>]
  tide direction plan   [--out <file>] [--json] [--root <repo>]
  tide direction apply  --from <file> [--dry-run] [--json] [--root <repo>] [--no-archive-dirs]
  tide direction residue list [--json] [--root <repo>] [--include-orphan-merged]
  tide direction residue plan [--out <file>] [--json] [--root <repo>] [--include-orphan-merged]
  tide direction residue apply --from <file> [--dry-run] [--json] [--root <repo>] [--snapshot-dir <dir>] [--include-orphan-merged]
  tide direction residue history [--change <id>] [--limit <n>] [--json]

  plan 只读，产出一张 change 处置表；修改 rows[].action / reason / supersededBy（如需）后
  用 apply 批量落库。默认 apply 会把 cancelled/superseded 的活跃 openspec 目录归档到
  openspec/changes/archive/<date>-<changeId>/（--no-archive-dirs 关闭）。

  residue 处理方向变化后的残留 worktree/代码：
    list  只读盘点 drive/lane worktree（change × disposition × liveness × dirty）
    plan  产出 tide-direction-residue-plan/v1；keep=preserve，quarantine=freeze，
          superseded/cancelled/archived/landed 且无活 lane=archive-remove，其余 skip；
          --include-orphan-merged 时，HEAD 已在主子树祖先链上的无主 drive/lane 树
          也可 archive-remove（reason=orphan_merged，台账记 orphan:<slug>）
    apply 先重校验计划：quarantine 只记冻结事件；archive-remove 先写快照
          (tracked.patch + untracked/ + manifest.sha256) 与 refs/tide-residue/* ref，
          再移除 worktree（分支保留），每个结果追加 PG direction_residue_events
    history 读取 PG 追溯台账（--change 过滤）`;

const RESIDUE_HELP = `残留 worktree 清收:
  tide direction residue list [--json] [--root <repo>] [--include-orphan-merged]
  tide direction residue plan [--out <file>] [--json] [--root <repo>] [--include-orphan-merged]
  tide direction residue apply --from <file> [--dry-run] [--json] [--root <repo>] [--snapshot-dir <dir>] [--include-orphan-merged]
  tide direction residue history [--change <id>] [--limit <n>] [--json]

  安全规则：live lane / locked worktree 永不清理；quarantine 只冻结不删；
  keep 保留；只有 superseded/cancelled/archived/landed 才进入留档清理；
  --include-orphan-merged 额外允许清理 HEAD 已并入主干的孤儿 drive/lane 树（仍先快照 + 存档 ref + 保留分支）。
  apply 失败或计划过期时 fail-closed，不静默跳过任何动作并写 PG 事件。`;

function parseArgs(argv) {
  const flags = {
    json: false,
    root: process.cwd(),
    out: null,
    from: null,
    dryRun: false,
    archiveDirs: true,
    help: false,
    snapshotDir: null,
    change: null,
    limit: 100,
    includeOrphanMerged: false,
  };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") flags.json = true;
    else if (arg === "--help" || arg === "-h") flags.help = true;
    else if (arg === "--dry-run") flags.dryRun = true;
    else if (arg === "--no-archive-dirs") flags.archiveDirs = false;
    else if (arg === "--include-orphan-merged") flags.includeOrphanMerged = true;
    else if (arg === "--root") flags.root = path.resolve(argv[++i] ?? "");
    else if (arg.startsWith("--root=")) flags.root = path.resolve(arg.slice("--root=".length));
    else if (arg === "--out") flags.out = path.resolve(argv[++i] ?? "");
    else if (arg.startsWith("--out=")) flags.out = path.resolve(arg.slice("--out=".length));
    else if (arg === "--from" || arg === "--plan") flags.from = path.resolve(argv[++i] ?? "");
    else if (arg.startsWith("--from=")) flags.from = path.resolve(arg.slice("--from=".length));
    else if (arg.startsWith("--plan=")) flags.from = path.resolve(arg.slice("--plan=".length));
    else if (arg === "--snapshot-dir") flags.snapshotDir = path.resolve(argv[++i] ?? "");
    else if (arg.startsWith("--snapshot-dir=")) flags.snapshotDir = path.resolve(arg.slice("--snapshot-dir=".length));
    else if (arg === "--change" || arg === "--change-id") flags.change = String(argv[++i] ?? "").trim() || null;
    else if (arg.startsWith("--change=")) flags.change = arg.slice("--change=".length).trim() || null;
    else if (arg === "--limit") flags.limit = Number(argv[++i] ?? 100);
    else if (arg.startsWith("--limit=")) flags.limit = Number(arg.slice("--limit=".length));
    else if (arg.startsWith("-")) return { error: `未知参数: ${arg}` };
    else rest.push(arg);
  }
  if (!Number.isFinite(flags.limit) || flags.limit < 1) flags.limit = 100;
  return { flags, rest };
}

function loadStories(root) {
  const blueprints = loadBlueprints(root);
  const parseErrors = blueprints.filter((b) => b.parseError);
  if (parseErrors.length > 0) {
    throw new Error(`蓝图解析失败: ${parseErrors.map((b) => `${b.rel}: ${b.parseError}`).join("; ")}`);
  }
  return storyMapOfBlueprints(blueprints);
}

function activeChangeDirs(root) {
  const base = path.join(root, "openspec", "changes");
  if (!existsSync(base)) return [];
  try {
    return readdirSync(base, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name !== "archive" && !d.name.startsWith("."))
      .map((d) => d.name)
      .sort();
  } catch {
    return [];
  }
}

function localDate(ts = Date.now()) {
  const d = new Date(ts);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

async function buildPlan(root, now = Date.now()) {
  const storiesById = loadStories(root);
  const changes = await listChanges({});
  return {
    storiesById,
    changes,
    plan: planDirection({
      changes,
      storiesById,
      activeDirs: activeChangeDirs(root),
      now,
    }),
  };
}

function printPlan(plan) {
  const c = plan.counts;
  console.log(
    `tide direction plan: changes=${c.changes} keep=${c.keep} quarantine=${c.quarantine}`
    + ` superseded=${c.superseded} cancelled=${c.cancelled} dirsWithoutPgRow=${c.dirsWithoutPgRow}`,
  );
  for (const row of plan.rows) {
    const issues = row.issueCodes.length ? ` issues=${row.issueCodes.join(",")}` : "";
    const warn = row.warningCodes.length ? ` warnings=${row.warningCodes.join(",")}` : "";
    const target = row.action === "keep" ? "" : ` target=${row.action}`;
    console.log(`  ${row.action.padEnd(10)} ${row.changeId} [${row.phase}]${issues}${warn}${target}`);
  }
  if (plan.dirsWithoutPgRow.length) {
    console.log(`  仅目录无 PG 行（需人工决定归档/建行）：${plan.dirsWithoutPgRow.join(", ")}`);
  }
  console.log("审阅后：tide direction apply --from <plan.json>（加 --dry-run 先看落库/归档动作）");
}

async function commandStatus(flags) {
  const { plan } = await buildPlan(flags.root);
  if (flags.json) {
    console.log(JSON.stringify({ schema: "tide-direction-status/v1", counts: plan.counts, dirsWithoutPgRow: plan.dirsWithoutPgRow }, null, 2));
  } else {
    const c = plan.counts;
    console.log(
      `direction: changes=${c.changes} keep=${c.keep} quarantine=${c.quarantine}`
      + ` superseded=${c.superseded} cancelled=${c.cancelled} dirsWithoutPgRow=${c.dirsWithoutPgRow}`,
    );
  }
  return 0;
}

async function commandPlan(flags) {
  const { plan } = await buildPlan(flags.root);
  if (flags.out) {
    writeFileSync(flags.out, `${JSON.stringify(plan, null, 2)}\n`);
  }
  if (flags.json) console.log(JSON.stringify(plan, null, 2));
  else printPlan(plan);
  if (flags.out && !flags.json) console.log(`已写入计划: ${flags.out}`);
  return 0;
}

function validatePlanRows(plan, currentChanges, storiesById) {
  if (!plan || plan.schema !== "tide-direction-plan/v1" || !Array.isArray(plan.rows)) {
    throw new Error("plan 文件不是 tide-direction-plan/v1，或缺少 rows[]");
  }
  const rowById = new Map(currentChanges.map((r) => [String(r.change_id), r]));
  const errors = [];
  const steps = [];
  for (const raw of plan.rows) {
    const id = String(raw?.changeId ?? "").trim();
    if (!id) {
      errors.push("plan.rows 含空 changeId");
      continue;
    }
    const action = String(raw.action ?? "").trim();
    if (!DIRECTION_DISPOSITIONS.includes(action)) {
      errors.push(`${id}: 未知 action=${raw.action}（允许 ${DIRECTION_DISPOSITIONS.join("|")}）`);
      continue;
    }
    const current = rowById.get(id);
    if (!current) {
      errors.push(`${id}: PG changes 里不存在该行`);
      continue;
    }
    if (current.phase === "archived") {
      errors.push(`${id}: 已 archived，不接受方向处置`);
      continue;
    }
    if (action === "superseded" && !(typeof raw.supersededBy === "string" && raw.supersededBy.trim())) {
      errors.push(`${id}: action=superseded 必须给 supersededBy（后继 change id）`);
      continue;
    }
    let targetStoryHash = null;
    if (action === "keep") {
      const ids = Array.isArray(raw.storyIds) && raw.storyIds.length ? raw.storyIds : storyIdsOfChange(current);
      if (ids.length === 0) {
        if (!storyExemptionOfChange(current)) {
          errors.push(`${id}: keep 需要全部 story 存在且 active（missing=-; inactive=-），或合法的 story: none 豁免`);
          continue;
        }
        // story: none 豁免（story-change-relation 合法形态）：无 story 契约可 pin，targetStoryHash 保持 null
      } else {
        const missing = ids.filter((sid) => !storiesById.has(String(sid)));
        const inactive = ids.filter((sid) => {
          const st = storiesById.get(String(sid));
          return st && (st.lifecycle === "retired" || st.lifecycle === "superseded");
        });
        if (missing.length > 0 || inactive.length > 0) {
          errors.push(`${id}: keep 需要全部 story 存在且 active（missing=${missing.join(",") || "-"}; inactive=${inactive.join(",") || "-"}）`);
          continue;
        }
        targetStoryHash = raw.targetStoryHash || contractHashForStories(ids, storiesById);
        if (!targetStoryHash) {
          errors.push(`${id}: 无法计算 targetStoryHash`);
          continue;
        }
      }
    }
    steps.push({
      changeId: id,
      action,
      reason: raw.reason ?? null,
      supersededBy: raw.supersededBy ?? null,
      targetStoryHash,
      needsArchive: action === "cancelled" || action === "superseded",
    });
  }
  return { steps, errors };
}

function archiveActiveDir(root, changeId, ts = Date.now()) {
  const base = path.join(root, "openspec", "changes");
  const src = path.join(base, changeId);
  if (!existsSync(src) || !statSync(src).isDirectory()) return { moved: false, reason: "no_active_dir" };
  const archiveBase = path.join(base, "archive");
  const dest = path.join(archiveBase, `${localDate(ts)}-${changeId}`);
  if (existsSync(dest)) return { moved: false, reason: "archive_exists", dest };
  try {
    renameSync(src, dest);
    return { moved: true, dest };
  } catch (err) {
    return { moved: false, reason: String(err?.message ?? err), dest };
  }
}

async function commandApply(flags) {
  if (!flags.from) {
    console.error("tide direction apply 需要 --from <plan.json>（先跑 tide direction plan --out <file>）");
    return 2;
  }
  if (!existsSync(flags.from)) {
    console.error(`tide direction apply: 找不到 plan 文件 ${flags.from}`);
    return 2;
  }
  let plan;
  try {
    plan = JSON.parse(readFileSync(flags.from, "utf8"));
  } catch (err) {
    console.error(`tide direction apply: plan 不是合法 JSON: ${err?.message ?? err}`);
    return 2;
  }
  const storiesById = loadStories(flags.root);
  const changes = await listChanges({});
  const { steps, errors } = validatePlanRows(plan, changes, storiesById);
  if (errors.length > 0) {
    console.error(`tide direction apply: plan 校验失败（${errors.length} 项），未写入任何变更：`);
    for (const e of errors) console.error(`  - ${e}`);
    return 1;
  }
  if (flags.dryRun) {
    const preview = steps.map((s) => ({
      changeId: s.changeId,
      action: s.action,
      phase:
        s.action === "cancelled" || s.action === "superseded"
          ? "cancelled"
          : (changes.find((c) => c.change_id === s.changeId)?.phase ?? null),
      reason: s.reason,
      supersededBy: s.supersededBy,
      targetStoryHash: s.targetStoryHash,
      archiveDir: s.needsArchive && flags.archiveDirs && existsSync(path.join(flags.root, "openspec", "changes", s.changeId)),
    }));
    if (flags.json) console.log(JSON.stringify({ schema: "tide-direction-apply/v1", dryRun: true, steps: preview }, null, 2));
    else {
      console.log(`tide direction apply --dry-run: ${preview.length} 条（未写入）`);
      for (const p of preview) {
        console.log(`  ${p.action.padEnd(10)} ${p.changeId} phase→${p.phase}${p.archiveDir ? " + archiveDir" : ""}${p.reason ? ` reason=${p.reason}` : ""}`);
      }
    }
    return 0;
  }
  const applied = [];
  const failed = [];
  const archived = [];
  for (const step of steps) {
    try {
      const row = await setChangeDirection(step.changeId, {
        disposition: step.action,
        reason: step.reason,
        supersededBy: step.supersededBy,
        targetStoryHash: step.action === "keep" ? step.targetStoryHash : null,
      });
      applied.push({
        changeId: step.changeId,
        disposition: row?.disposition ?? step.action,
        phase: row?.phase ?? null,
      });
      if (step.needsArchive && flags.archiveDirs) {
        const res = archiveActiveDir(flags.root, step.changeId);
        if (res.moved) archived.push(step.changeId);
      }
    } catch (err) {
      failed.push({ changeId: step.changeId, error: String(err?.message ?? err) });
    }
  }
  const out = {
    schema: "tide-direction-apply/v1",
    dryRun: false,
    applied: applied.length,
    failed,
    archived,
    rows: applied,
  };
  if (flags.json) console.log(JSON.stringify(out, null, 2));
  else {
    console.log(`tide direction apply: applied=${applied.length} failed=${failed.length} archivedDirs=${archived.length}`);
    for (const a of applied) console.log(`  ✓ ${a.disposition.padEnd(10)} ${a.changeId} phase=${a.phase}`);
    for (const f of failed) console.log(`  ✗ ${f.changeId}: ${f.error}`);
  }
  return failed.length === 0 ? 0 : 1;
}

function residueExtraRoots() {
  return String(process.env.TIDE_RESIDUE_WORKTREE_ROOTS ?? "")
    .split(path.delimiter)
    .map((s) => s.trim())
    .filter(Boolean);
}

async function buildResidueInventoryForFlags(flags) {
  const extraRoots = residueExtraRoots();
  const worktrees = listWorktrees(flags.root);
  const changes = await listChanges({});
  const liveChangeIds = await activeResidueChangeIds();
  const scopedPaths = worktrees
    .filter((w) => !w.isMain && isResidueWorktreePath(w.path, extraRoots))
    .map((w) => w.path);
  const statsByPath = {};
  for (const wt of worktrees) {
    if (wt.isMain || !isResidueWorktreePath(wt.path, extraRoots)) continue;
    statsByPath[wt.path] = inspectWorktreeStats(wt);
  }
  const mainTip = resolveResidueMainTip({ repo: flags.root });
  const mergedHeads = new Set();
  if (mainTip?.sha) {
    for (const wt of worktrees) {
      const head = wt.head ?? statsByPath[wt.path]?.headSha ?? null;
      if (!head || mergedHeads.has(head)) continue;
      if (isCommitAncestor({ repo: flags.root, ancestorSha: head, descendantSha: mainTip.sha })) {
        mergedHeads.add(head);
      }
    }
  }
  const ps = parseLiveProcessesFromPs(readPsOutput(), scopedPaths);
  for (const id of ps.changeIds) liveChangeIds.add(String(id));
  const livePaths = new Set(ps.paths);
  const lsofCwds = readLsofCwds();
  if (lsofCwds) {
    for (const wtPath of scopedPaths) {
      const prefix = wtPath.endsWith(path.sep) ? wtPath : `${wtPath}${path.sep}`;
      for (const cwd of lsofCwds) {
        if (cwd === wtPath || cwd.startsWith(prefix)) {
          livePaths.add(wtPath);
          break;
        }
      }
    }
  }
  return {
    ...buildResidueInventory({
      worktrees,
      changes,
      liveChangeIds,
      livePaths,
      statsByPath,
      extraRoots,
      mergedHeads,
      includeOrphanMerged: Boolean(flags.includeOrphanMerged),
    }),
    main: mainTip,
  };
}

function printResidueSummary(prefix, counts) {
  console.log(
    `${prefix}: scanned=${counts.scanned} scoped=${counts.scoped} preserve=${counts.preserve}`
    + ` freeze=${counts.freeze} archiveRemove=${counts.archiveRemove} skip=${counts.skip}`
    + ` dirty=${counts.dirty} live=${counts.live} unknown=${counts.unknown}`
    + ` mergedOrphans=${counts.mergedOrphans ?? 0}`,
  );
}

function residueTraceId(row) {
  if (!row) return null;
  if (row.changeId) return row.changeId;
  if (row.orphanMerged) return orphanResidueChangeId(row);
  return null;
}

async function commandResidueList(flags) {
  const inventory = await buildResidueInventoryForFlags(flags);
  const out = {
    schema: RESIDUE_LIST_SCHEMA,
    generatedAt: Date.now(),
    main: inventory.main ?? null,
    includeOrphanMerged: Boolean(flags.includeOrphanMerged),
    counts: inventory.counts,
    rows: inventory.rows,
  };
  if (flags.json) console.log(JSON.stringify(out, null, 2));
  else {
    printResidueSummary("tide direction residue list", inventory.counts);
    for (const row of inventory.rows) {
      const flagsText = [
        row.live ? `live(${row.liveReasons.join(",")})` : "",
        row.locked ? "locked" : "",
        row.dirty ? `dirty=${row.dirtyFilesCount}` : "",
        row.inspectError ? "inspectError" : "",
      ].filter(Boolean).join(" ");
      console.log(
        `  ${row.action.padEnd(14)} ${String(row.changeId ?? "-").padEnd(46)} [${row.phase ?? "-"}/${row.disposition ?? "-"}]`
        + ` ${flagsText} ${row.worktreePath}`,
      );
    }
  }
  return 0;
}

async function commandResiduePlan(flags) {
  const inventory = await buildResidueInventoryForFlags(flags);
  const plan = {
    schema: RESIDUE_PLAN_SCHEMA,
    generatedAt: Date.now(),
    main: inventory.main ?? null,
    includeOrphanMerged: Boolean(flags.includeOrphanMerged),
    counts: inventory.counts,
    rows: inventory.rows,
  };
  if (flags.out) writeFileSync(flags.out, `${JSON.stringify(plan, null, 2)}\n`);
  if (flags.json) console.log(JSON.stringify(plan, null, 2));
  else {
    printResidueSummary("tide direction residue plan", plan.counts);
    for (const row of plan.rows) {
      const why = row.reason ? ` reason=${row.reason}` : "";
      const dirty = row.dirty ? ` dirty=${row.dirtyFilesCount}` : "";
      console.log(`  ${row.action.padEnd(14)} ${String(row.changeId ?? "-").padEnd(46)}${dirty}${why} ${row.worktreePath}`);
    }
    if (flags.out) console.log(`已写入残留计划: ${flags.out}`);
    else console.log("审阅后：tide direction residue apply --from <plan.json> --dry-run");
  }
  return 0;
}

function printResidueApply(out) {
  console.log(
    `tide direction residue apply: applied=${out.applied} failed=${out.failed.length}`
    + ` skipped=${out.skipped.length} unchanged=${out.unchanged}`,
  );
  for (const row of out.rows) {
    console.log(`  ✓ ${row.action.padEnd(14)} ${row.changeId} ${row.worktreePath}${row.archiveRef ? ` ref=${row.archiveRef}` : ""}${row.snapshotSha256 ? ` sha=${row.snapshotSha256.slice(0, 12)}` : ""}`);
  }
  for (const row of out.skipped) console.log(`  - ${row.action.padEnd(14)} ${row.changeId ?? "-"} ${row.worktreePath}: ${row.reason}`);
  for (const row of out.failed) console.log(`  ✗ ${row.changeId ?? "-"} ${row.worktreePath}: ${row.error}`);
}

async function commandResidueApply(flags) {
  if (!flags.from) {
    console.error("tide direction residue apply 需要 --from <plan.json>（先跑 tide direction residue plan --out <file>）");
    return 2;
  }
  if (!existsSync(flags.from)) {
    console.error(`tide direction residue apply: 找不到 plan 文件 ${flags.from}`);
    return 2;
  }
  let plan;
  try {
    plan = JSON.parse(readFileSync(flags.from, "utf8"));
  } catch (err) {
    console.error(`tide direction residue apply: plan 不是合法 JSON: ${err?.message ?? err}`);
    return 2;
  }
  if (!plan || plan.schema !== RESIDUE_PLAN_SCHEMA || !Array.isArray(plan.rows)) {
    console.error(`tide direction residue apply: plan 文件不是 ${RESIDUE_PLAN_SCHEMA}，或缺少 rows[]`);
    return 2;
  }
  const freshInventory = await buildResidueInventoryForFlags(flags);
  const freshByPath = new Map(freshInventory.rows.map((r) => [r.worktreePath, r]));
  const snapshotRoot = flags.snapshotDir
    || (process.env.TIDE_RESIDUE_SNAPSHOT_DIR ? path.resolve(process.env.TIDE_RESIDUE_SNAPSHOT_DIR) : null)
    || path.join(os.homedir(), ".facet", "data", "direction-residue");

  if (flags.dryRun) {
    const preview = [];
    const skipped = [];
    let unchanged = 0;
    for (const raw of plan.rows) {
      const action = String(raw?.action ?? "");
      if (action !== "freeze" && action !== "archive-remove") { unchanged += 1; continue; }
      const fresh = freshByPath.get(raw.worktreePath);
      const check = validateResiduePlanRow({ planRow: { ...raw, action }, freshRow: fresh });
      if (!check.ok) {
        skipped.push({ changeId: residueTraceId(fresh) ?? raw.changeId ?? null, worktreePath: raw.worktreePath, action, reason: check.reason });
        continue;
      }
      preview.push({
        changeId: residueTraceId(fresh),
        orphanMerged: Boolean(fresh.orphanMerged),
        action,
        worktreePath: fresh.worktreePath,
        branch: fresh.branch,
        headSha: fresh.headSha,
        dirty: fresh.dirty,
        dirtyFilesCount: fresh.dirtyFilesCount,
        reason: raw.reason ?? fresh.reason,
        snapshotRoot: action === "archive-remove" ? snapshotRoot : null,
        archiveRefPending: action === "archive-remove",
      });
    }
    const out = { schema: RESIDUE_APPLY_SCHEMA, dryRun: true, applied: 0, preview, skipped, unchanged };
    if (flags.json) console.log(JSON.stringify(out, null, 2));
    else {
      console.log(`tide direction residue apply --dry-run: preview=${preview.length} skipped=${skipped.length} unchanged=${unchanged}（未写入/未删任何 worktree）`);
      for (const row of preview) {
        console.log(`  ${row.action.padEnd(14)} ${row.changeId} ${row.worktreePath}${row.dirty ? ` dirty=${row.dirtyFilesCount}` : ""}${row.snapshotRoot ? ` snapshot→${row.snapshotRoot}` : ""}`);
      }
      for (const row of skipped) console.log(`  - ${row.action.padEnd(14)} ${row.changeId ?? "-"} ${row.worktreePath}: ${row.reason}`);
    }
    return 0;
  }

  await ensureDirectionResidueTable();
  const applied = [];
  const skipped = [];
  const failed = [];
  let unchanged = 0;
  for (const raw of plan.rows) {
    const action = String(raw?.action ?? "");
    const wtPath = String(raw?.worktreePath ?? "").trim();
    if (action !== "freeze" && action !== "archive-remove") { unchanged += 1; continue; }
    const fresh = freshByPath.get(wtPath);
    const check = validateResiduePlanRow({ planRow: { ...raw, action }, freshRow: fresh });
    if (!check.ok) {
      const cid = residueTraceId(fresh) ?? residueTraceId(raw);
      skipped.push({ changeId: cid, worktreePath: wtPath, action, reason: check.reason });
      if (cid) {
        try {
          await recordResidueEvent({
            changeId: cid,
            action,
            status: "skipped",
            worktreePath: wtPath,
            branch: fresh?.branch ?? raw?.branch ?? null,
            headSha: fresh?.headSha ?? raw?.headSha ?? null,
            dirty: Boolean(fresh?.dirty ?? raw?.dirty),
            dirtyFiles: fresh?.dirtyFilesCount ?? raw?.dirtyFilesCount ?? 0,
            planFile: flags.from,
            reason: check.reason,
            detail: { plannedAction: action, freshAction: fresh?.action ?? null, freshReason: fresh?.reason ?? null, live: Boolean(fresh?.live), locked: Boolean(fresh?.locked), orphanMerged: Boolean(fresh?.orphanMerged ?? raw?.orphanMerged) },
          });
        } catch { /* best-effort trace; skip decision still stands */ }
      }
      continue;
    }
    try {
      if (action === "freeze") {
        const ev = await recordResidueEvent({
          changeId: fresh.changeId,
          action: "freeze",
          status: "frozen",
          worktreePath: fresh.worktreePath,
          branch: fresh.branch,
          headSha: fresh.headSha,
          dirty: fresh.dirty,
          dirtyFiles: fresh.dirtyFilesCount,
          planFile: flags.from,
          reason: raw.reason ?? fresh.reason,
          detail: { disposition: fresh.disposition, phase: fresh.phase, dirtyFiles: fresh.dirtyFiles, live: fresh.live, locked: fresh.locked },
        });
        applied.push({
          changeId: fresh.changeId,
          action: "freeze",
          status: "frozen",
          worktreePath: fresh.worktreePath,
          branch: fresh.branch,
          snapshotPath: null,
          snapshotSha256: null,
          archiveRef: null,
          eventId: ev?.id ?? null,
        });
        continue;
      }
      const recordId = fresh.changeId || orphanResidueChangeId(fresh);
      const snapshot = captureResidueSnapshot({
        worktreePath: fresh.worktreePath,
        changeId: recordId,
        outputRoot: snapshotRoot,
        manifestExtra: {
          disposition: fresh.disposition,
          phase: fresh.phase,
          reason: raw.reason ?? fresh.reason,
          planFile: flags.from,
          repoRoot: flags.root,
          branch: fresh.branch,
          headSha: fresh.headSha,
          dirty: fresh.dirty,
          dirtyFiles: fresh.dirtyFiles,
          live: fresh.live,
          locked: fresh.locked,
          orphanMerged: Boolean(fresh.orphanMerged),
          mergedIntoMain: Boolean(fresh.mergedIntoMain),
        },
        now: Date.now(),
      });
      const archiveRef = preserveResidueRef({
        repo: flags.root,
        changeId: recordId,
        headSha: fresh.headSha,
        now: Date.now(),
      });
      if (fresh.headSha && !archiveRef) throw new Error("未创建 refs/tide-residue 存档 ref");
      removeWorktree({ repo: flags.root, worktreePath: fresh.worktreePath });
      if (existsSync(fresh.worktreePath)) throw new Error("git worktree remove 返回成功但目录仍存在");
      const ev = await recordResidueEvent({
        changeId: recordId,
        action: "archive-remove",
        status: "removed",
        worktreePath: fresh.worktreePath,
        branch: fresh.branch,
        headSha: fresh.headSha,
        dirty: fresh.dirty,
        dirtyFiles: fresh.dirtyFilesCount,
        archiveRef,
        snapshotPath: snapshot.snapshotPath,
        snapshotSha256: snapshot.snapshotSha256,
        planFile: flags.from,
        reason: raw.reason ?? fresh.reason,
        detail: {
          disposition: fresh.disposition,
          phase: fresh.phase,
          live: fresh.live,
          locked: fresh.locked,
          snapshotFiles: snapshot.filesCount,
          dirtyFiles: fresh.dirtyFiles,
          orphanMerged: Boolean(fresh.orphanMerged),
          mergedIntoMain: Boolean(fresh.mergedIntoMain),
        },
      });
      applied.push({
        changeId: recordId,
        orphanMerged: Boolean(fresh.orphanMerged),
        action: "archive-remove",
        status: "removed",
        worktreePath: fresh.worktreePath,
        branch: fresh.branch,
        snapshotPath: snapshot.snapshotPath,
        snapshotSha256: snapshot.snapshotSha256,
        archiveRef,
        eventId: ev?.id ?? null,
      });
    } catch (err) {
      const msg = String(err?.message ?? err);
      const failedId = residueTraceId(fresh) ?? residueTraceId(raw);
      failed.push({ changeId: failedId, worktreePath: wtPath, action, error: msg });
      if (failedId) {
        try {
          await recordResidueEvent({
            changeId: failedId,
            action,
            status: "failed",
            worktreePath: wtPath,
            branch: fresh.branch,
            headSha: fresh.headSha,
            dirty: fresh.dirty,
            dirtyFiles: fresh.dirtyFilesCount,
            planFile: flags.from,
            reason: raw.reason ?? fresh?.reason,
            detail: { error: msg, orphanMerged: Boolean(fresh?.orphanMerged ?? raw?.orphanMerged) },
          });
        } catch { /* primary failure already captured in output */ }
      }
    }
  }
  const out = { schema: RESIDUE_APPLY_SCHEMA, dryRun: false, applied: applied.length, failed, skipped, unchanged, rows: applied };
  if (flags.json) console.log(JSON.stringify(out, null, 2));
  else printResidueApply(out);
  return failed.length === 0 ? 0 : 1;
}

async function commandResidueHistory(flags) {
  await ensureDirectionResidueTable();
  const events = await listResidueEvents({ changeId: flags.change, limit: flags.limit });
  const out = { schema: "tide-direction-residue-history/v1", changeId: flags.change, count: events.length, events };
  if (flags.json) console.log(JSON.stringify(out, null, 2));
  else {
    console.log(`tide direction residue history: events=${events.length}${flags.change ? ` change=${flags.change}` : ""}`);
    for (const ev of events) {
      console.log(
        `  #${ev.id} ${new Date(ev.createdAt).toISOString()} ${ev.action}/${ev.status} ${ev.changeId} ${ev.worktreePath}`
        + `${ev.archiveRef ? ` ref=${ev.archiveRef}` : ""}${ev.snapshotSha256 ? ` sha=${ev.snapshotSha256.slice(0, 12)}` : ""}${ev.reason ? ` reason=${ev.reason}` : ""}`,
      );
    }
  }
  return 0;
}

async function residueMain(args, flags) {
  const action = args[0] ?? "list";
  if (flags.help || action === "help" || action === "--help") {
    console.log(RESIDUE_HELP);
    return 0;
  }
  try {
    if (action === "list") return await commandResidueList(flags);
    if (action === "plan") return await commandResiduePlan(flags);
    if (action === "apply") return await commandResidueApply(flags);
    if (action === "history") return await commandResidueHistory(flags);
    console.error(`tide direction residue: 未知子命令「${action}」\n${RESIDUE_HELP}`);
    return 2;
  } catch (err) {
    console.error(`tide direction residue: ${err?.message ?? err}`);
    return 2;
  }
}

export async function directionMain(argv = []) {
  const parsed = parseArgs(argv);
  if (parsed.error) {
    console.error(`tide direction: ${parsed.error}`);
    return 2;
  }
  const flags = parsed.flags;
  const sub = parsed.rest[0] ?? "status";
  if (sub === "residue") {
    if (flags.help && parsed.rest.length <= 1) {
      console.log(RESIDUE_HELP);
      return 0;
    }
    return await residueMain(parsed.rest.slice(1), flags);
  }
  if (flags.help || sub === "help" || sub === "--help") {
    console.log(HELP);
    return 0;
  }
  try {
    if (sub === "status") return await commandStatus(flags);
    if (sub === "plan") return await commandPlan(flags);
    if (sub === "apply") return await commandApply(flags);
    console.error(`tide direction: 未知子命令「${sub}」\n${HELP}`);
    return 2;
  } catch (err) {
    console.error(`tide direction: ${err?.message ?? err}`);
    return 2;
  }
}

if (isScriptEntry("tide-direction.mjs", import.meta.url)) {
  directionMain(process.argv.slice(2)).then((code) => process.exit(code)).catch((err) => {
    console.error(`tide direction: ${err?.message ?? err}`);
    process.exit(2);
  });
}