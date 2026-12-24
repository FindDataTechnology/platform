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
import path from "node:path";
import { isScriptEntry } from "./lib/entrypoint.mjs";
import { loadBlueprints } from "./check-product-blueprint.mjs";
import {
  DIRECTION_DISPOSITIONS,
  contractHashForStories,
  planDirection,
  storyMapOfBlueprints,
  storyIdsOfChange,
} from "../lib/direction-evolution.js";
import { listChanges, setChangeDirection } from "../lib/tide-change-store.js";

const HELP = `用法:
  tide direction status [--json] [--root <repo>]
  tide direction plan   [--out <file>] [--json] [--root <repo>]
  tide direction apply  --from <file> [--dry-run] [--json] [--root <repo>] [--no-archive-dirs]

  plan 只读，产出一张 change 处置表；修改 rows[].action / reason / supersededBy（如需）后
  用 apply 批量落库。默认 apply 会把 cancelled/superseded 的活跃 openspec 目录归档到
  openspec/changes/archive/<date>-<changeId>/（--no-archive-dirs 关闭）。`;

function parseArgs(argv) {
  const flags = {
    json: false,
    root: process.cwd(),
    out: null,
    from: null,
    dryRun: false,
    archiveDirs: true,
    help: false,
  };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") flags.json = true;
    else if (arg === "--help" || arg === "-h") flags.help = true;
    else if (arg === "--dry-run") flags.dryRun = true;
    else if (arg === "--no-archive-dirs") flags.archiveDirs = false;
    else if (arg === "--root") flags.root = path.resolve(argv[++i] ?? "");
    else if (arg.startsWith("--root=")) flags.root = path.resolve(arg.slice("--root=".length));
    else if (arg === "--out") flags.out = path.resolve(argv[++i] ?? "");
    else if (arg.startsWith("--out=")) flags.out = path.resolve(arg.slice("--out=".length));
    else if (arg === "--from" || arg === "--plan") flags.from = path.resolve(argv[++i] ?? "");
    else if (arg.startsWith("--from=")) flags.from = path.resolve(arg.slice("--from=".length));
    else if (arg.startsWith("--plan=")) flags.from = path.resolve(arg.slice("--plan=".length));
    else if (arg.startsWith("-")) return { error: `未知参数: ${arg}` };
    else rest.push(arg);
  }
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
      const missing = ids.filter((sid) => !storiesById.has(String(sid)));
      const inactive = ids.filter((sid) => {
        const st = storiesById.get(String(sid));
        return st && (st.lifecycle === "retired" || st.lifecycle === "superseded");
      });
      if (ids.length === 0 || missing.length > 0 || inactive.length > 0) {
        errors.push(`${id}: keep 需要全部 story 存在且 active（missing=${missing.join(",") || "-"}; inactive=${inactive.join(",") || "-"}）`);
        continue;
      }
      targetStoryHash = raw.targetStoryHash || contractHashForStories(ids, storiesById);
      if (!targetStoryHash) {
        errors.push(`${id}: 无法计算 targetStoryHash`);
        continue;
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

export async function directionMain(argv = []) {
  const parsed = parseArgs(argv);
  if (parsed.error) {
    console.error(`tide direction: ${parsed.error}`);
    return 2;
  }
  const flags = parsed.flags;
  const sub = parsed.rest[0] ?? "status";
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