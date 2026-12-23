// scripts/tide-change-render.mjs — tide-change-db-first 1.2 + 1.3（渲染半段）
//
// changes 行 → openspec 文件渲染器。`changes` 表是 change 状态的单一真源，
// `openspec/changes/<id>/` 是它的渲染产物（proposal.md / tasks.yaml / tasks.md /
// acceptance.yaml / .openspec.yaml）。渲染等价且幂等：内容没变不重写。
//
// 立案只写 PG 行（createChange，不 commit）→ 调度下一拍 materialize 把缺的文件
// 渲染出来 → drive 的发现 / plan-gap sweep / planBuildableOf 与 run-backlog 的
// resolvePlanPathFor 都照常看得见它（不再有「change dir missing」空转）。
//
// CLI：
//   node scripts/tide-change-render.mjs --from-pg [--root <repo>]
//   node scripts/tide-change-render.mjs --change <id> [--root <repo>]
//   node scripts/tide-change-render.mjs --backfill [--root <repo>]

import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { getChange, listChanges } from "../lib/tide-change-store.js";

/** 需要由渲染器补齐的本体文件（目录/计划缺失即视为「未物化」）。 */
export const RENDER_REQUIRED_FILES = Object.freeze(["proposal.md", "tasks.md", "tasks.yaml", ".openspec.yaml"]);
/** 参与「仅 PG 立案下一拍可调度」的活跃 phase（archived/cancelled 不渲染）。 */
export const ACTIVE_MATERIALIZE_PHASES = Object.freeze(["draft", "planned", "executing", "verifying", "landing"]);

const KNOWN_TASK_KEYS = new Set(["id", "kind", "role", "change", "harness", "needs", "files", "acceptance"]);
const ACCEPTANCE_ORDER = ["id", "kind", "command", "note", "cls"];

function ymd(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return new Date().toISOString().slice(0, 10);
  return new Date(n).toISOString().slice(0, 10);
}

export function renderProposalMd(row) {
  const intent = String(row?.intent ?? "");
  // intent 就是 proposal.md 全文（含 frontmatter）：原样返回，保证「行 → 文件」
  // 与原文逐字节等价（不补换行）。
  if (intent.trim()) return intent;
  const id = String(row?.change_id ?? "change");
  return [
    `# Proposal: ${id}`,
    "",
    "## Why",
    "",
    "（changes 行 intent 为空：立案时未写 proposal 正文）",
    "",
    "## What Changes",
    "",
    "- 见 tasks.yaml / acceptance.yaml",
    "",
  ].join("\n");
}

function acceptanceItemToYaml(a) {
  const out = {};
  for (const k of ACCEPTANCE_ORDER) {
    if (a?.[k] !== undefined && a?.[k] !== null) out[k] = a[k];
  }
  if (a && typeof a === "object") {
    for (const [k, v] of Object.entries(a)) {
      if (ACCEPTANCE_ORDER.includes(k) || v === undefined || v === null) continue;
      out[k] = v;
    }
  }
  return out;
}

function taskToYaml(t) {
  const out = {};
  if (t?.id != null) out.id = String(t.id);
  if (t?.kind != null) out.kind = t.kind;
  if (t?.role != null) out.role = t.role;
  if (t?.change != null) out.change = t.change;
  if (t?.harness != null) out.harness = t.harness;
  if (Array.isArray(t?.needs) && t.needs.length) out.needs = t.needs.map(String);
  out.files = Array.isArray(t?.files) ? t.files.map(String) : [];
  out.acceptance = (Array.isArray(t?.acceptance) ? t.acceptance : []).map(acceptanceItemToYaml);
  if (t && typeof t === "object") {
    for (const [k, v] of Object.entries(t)) {
      if (KNOWN_TASK_KEYS.has(k) || v === undefined || v === null) continue;
      if (k === "needs" && Array.isArray(v) && v.length === 0) continue;
      out[k] = v;
    }
  }
  return out;
}

export function renderTasksYaml(row) {
  const acc = row?.acceptance && typeof row.acceptance === "object" ? row.acceptance : {};
  const tasks = Array.isArray(acc.tasks) ? acc.tasks : [];
  const meta = acc.meta && typeof acc.meta === "object" && !Array.isArray(acc.meta) ? acc.meta : {};
  const doc = {};
  if (Object.hasOwn(meta, "review_verify")) doc.review_verify = meta.review_verify;
  doc.tasks = tasks.map(taskToYaml);
  for (const [k, v] of Object.entries(meta)) {
    if (k === "review_verify" || k === "tasks" || v === undefined) continue;
    doc[k] = v;
  }
  return yaml.dump(doc, { lineWidth: 120, noRefs: true });
}

export function renderAcceptanceYaml(row) {
  const scenarios = Array.isArray(row?.acceptance?.scenarios) ? row.acceptance.scenarios : [];
  if (scenarios.length === 0) return null;
  return yaml.dump({ scenarios }, { lineWidth: 120, noRefs: true });
}

/**
 * tasks.md：给人和 legacy 读面（classifyOpenTasks）看的清单。派发真源是
 * tasks.yaml；这里按任务 id/kind/role 生成稳定文本，重复渲染字节一致。
 */
export function renderTasksMd(row) {
  const tasks = Array.isArray(row?.acceptance?.tasks) ? row.acceptance.tasks : [];
  const lines = [`# 任务：${String(row?.change_id ?? "change")}`, ""];
  if (tasks.length === 0) {
    lines.push("- [ ] （changes 行尚未声明任务）", "");
    return lines.join("\n");
  }
  for (const t of tasks) {
    const accIds = (Array.isArray(t.acceptance) ? t.acceptance : [])
      .map((a) => a?.id)
      .filter(Boolean)
      .join(", ");
    const role = t.role ? ` ${t.role}` : "";
    const suffix = accIds ? `（验收：${accIds}）` : "";
    lines.push(`- [ ] ${t.id} ${t.kind ?? "task"}${role}${suffix}`);
  }
  lines.push("");
  return lines.join("\n");
}

export function renderOpenspecMetaYaml(row) {
  const created = ymd(row?.created_at);
  return `schema: spec-driven\ncreated: ${created}\n`;
}

/**
 * 行 → { 文件名: 内容 }。不碰盘：纯函数（单测直接对拍等价性）。
 * acceptance.yaml 仅在有 scenarios 时产出（原仓也有 change 没有它）。
 */
export function renderChangeFiles(row) {
  const files = {
    "proposal.md": renderProposalMd(row),
    "tasks.yaml": renderTasksYaml(row),
    "tasks.md": renderTasksMd(row),
    ".openspec.yaml": renderOpenspecMetaYaml(row),
  };
  const acc = renderAcceptanceYaml(row);
  if (acc != null) files["acceptance.yaml"] = acc;
  return files;
}

/** 该 change 在本仓 archive/ 里有没有归档目录（有 → 已落地归档，绝不渲染回 active）。 */
export function archiveEntryFor(root, changeId) {
  const archiveRoot = path.join(path.resolve(root), "openspec", "changes", "archive");
  let names = [];
  try {
    names = fs.readdirSync(archiveRoot);
  } catch {
    return null;
  }
  return names.find((n) => n === changeId || n.endsWith(`-${changeId}`)) ?? null;
}

const CHANGE_SOURCE_FILES = ["proposal.md", "tasks.md", "tasks.yaml"];
function hasOnDiskChangeSource(dir) {
  return CHANGE_SOURCE_FILES.some((f) => fs.existsSync(path.join(dir, f)));
}

/** 该 change 目录里当前缺哪些本体文件（渲染器只补缺的，不覆盖已在盘上的内容）。 */
export function missingRenderFiles(dir, row = null) {
  const missing = RENDER_REQUIRED_FILES.filter((name) => !fs.existsSync(path.join(dir, name)));
  // acceptance.yaml 只在行声明了场景时要求存在
  const scenarios = Array.isArray(row?.acceptance?.scenarios) ? row.acceptance.scenarios : [];
  if (scenarios.length > 0 && !fs.existsSync(path.join(dir, "acceptance.yaml"))) {
    missing.push("acceptance.yaml");
  }
  return missing;
}

/**
 * 把行渲染进 `<root>/openspec/changes/<change_id>/`。
 * files: 只写这些文件（缺什么补什么）；省略则写全部。
 * 幂等：内容与盘上一致 → 计入 unchanged，不写盘。
 */
export function renderChangeToDir(row, { root = ".", files: onlyFiles = null } = {}) {
  const changeId = String(row?.change_id ?? "").trim();
  if (!changeId) throw new Error("renderChangeToDir: row.change_id is required");
  const dir = path.join(path.resolve(root), "openspec", "changes", changeId);
  const wanted = renderChangeFiles(row);
  const written = [];
  const unchanged = [];
  const skipped = [];
  for (const [name, content] of Object.entries(wanted)) {
    if (Array.isArray(onlyFiles) && !onlyFiles.includes(name)) continue;
    const file = path.join(dir, name);
    let current = null;
    try {
      current = fs.readFileSync(file, "utf8");
    } catch {
      current = null;
    }
    if (current === content) {
      unchanged.push(name);
      continue;
    }
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, content, "utf8");
    written.push(name);
  }
  return { changeId, dir, written, unchanged, skipped };
}

/**
 * 单条 PG 行 → 目录（只补缺文件）。行不存在 / 非活跃 phase / 无缺文件 → null。
 * 供 run-backlog 在 lane 仓看不到 change 目录时兜底（旧文件缺失仍可调度）。
 */
export async function materializeChangeFromPgById(changeId, { root = ".", db, requireMissingSource = false } = {}) {
  const id = String(changeId ?? "").trim();
  if (!id) return null;
  const row = await getChange(id, { db });
  if (!row) return null;
  if (!ACTIVE_MATERIALIZE_PHASES.includes(row.phase)) return null;
  // 已归档的 change：即使 PG 行 phase 还没跟上（归档→phase 同步尚未接），
  // 也绝不渲染回 active —— 否则每拍都把归档 change 复活成「新 change」。
  if (archiveEntryFor(root, id)) return null;
  const dir = path.join(path.resolve(root), "openspec", "changes", id);
  // 调度兜底场景（requireMissingSource）：盘上已有本体文件的老 change（如只有
  // 散文式 tasks.md、无 tasks.yaml）不补渲染——补了会把共享主树写成 untracked
  // 脏文件，而且这些老 change 本就该走旧路径。只帮「纯 PG 立案 / 只剩 notes 残骸」
  // 的 change 落盘。
  if (requireMissingSource && fs.existsSync(dir) && hasOnDiskChangeSource(dir)) return null;
  const missing = missingRenderFiles(dir, row);
  if (missing.length === 0) return null;
  return renderChangeToDir(row, { root, files: missing });
}

/**
 * 把所有活跃 phase 的 PG 行里「openspec 目录缺文件」的补齐渲染。
 * 只写缺的，不覆盖已有内容（工作区里人工编辑的 tasks.yaml 不会被行覆盖）。
 */
export async function materializeMissingChangesFromPg({
  root = ".",
  db,
  phases = ACTIVE_MATERIALIZE_PHASES,
  topUpExisting = false,
} = {}) {
  const rows = await listChanges({ db });
  const allowed = new Set(phases);
  const materialized = [];
  for (const row of rows) {
    if (!row?.change_id || !allowed.has(row.phase)) continue;
    // 归档优先于渲染（phase 尚未跟上的归档 change 不得被复活成 active）。
    if (archiveEntryFor(root, row.change_id)) continue;
    const dir = path.join(path.resolve(root), "openspec", "changes", row.change_id);
    // 磁盘上已有本体的存量 change 不批量补文件：老 change 常只有散文式 tasks.md
    //（无 tasks.yaml），批量补会把几十个老 change 写成 untracked 脏文件、污染
    // 共享主树（2026-12-24 在 pump 树实测 50 个文件）。批量只渲染「纯 PG 立案 /
    // 只剩 notes 残骸」这类目录里一份本体都没有的 change；给存量 change 补缺走
    // 逐 id 的 materializeChangeFromPgById 或显式 topUpExisting:true。
    if (!topUpExisting && hasOnDiskChangeSource(dir)) continue;
    const missing = missingRenderFiles(dir, row);
    if (missing.length === 0) continue;
    const res = renderChangeToDir(row, { root, files: missing });
    if (res.written.length > 0) {
      materialized.push({ changeId: row.change_id, written: res.written });
    }
  }
  return { scanned: rows.length, materialized };
}

// ── CLI ───────────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const out = { root: process.cwd(), fromPg: false, backfill: false, change: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--from-pg") out.fromPg = true;
    else if (a === "--backfill") out.backfill = true;
    else if (a === "--change") out.change = argv[++i] ?? null;
    else if (a === "--root") out.root = path.resolve(argv[++i] ?? ".");
  }
  return out;
}

async function main(argv) {
  const args = parseArgs(argv);
  if (args.backfill) {
    const { backfillChangesFromDisk } = await import("../lib/tide-change-store.js");
    const res = await backfillChangesFromDisk({ root: args.root });
    console.log(JSON.stringify({ ok: true, backfill: { scanned: res.scanned, total: res.total } }));
    return 0;
  }
  if (args.change) {
    const res = await materializeChangeFromPgById(args.change, { root: args.root });
    console.log(JSON.stringify({ ok: true, change: args.change, rendered: res ? res.written : [] }));
    return 0;
  }
  if (args.fromPg) {
    const res = await materializeMissingChangesFromPg({ root: args.root });
    console.log(JSON.stringify({ ok: true, ...res }));
    return 0;
  }
  console.error("usage: node scripts/tide-change-render.mjs [--from-pg | --change <id> | --backfill] [--root <repo>]");
  return 2;
}

// Guard by invoked filename, not import.meta.url equality: when this module is
// bundled into facet/cli/dist/facet.js, import.meta.url becomes the bundle URL
// and equals process.argv[1], so an equality guard would execute this CLI main
// on every import and (2026-12-24) make `tide dispatch` exit 2 during build smoke.
const invokedDirectly = Boolean(process.argv[1] && path.basename(process.argv[1]) === "tide-change-render.mjs");
if (invokedDirectly) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code ?? 0),
    (err) => {
      console.error(`tide-change-render: ${err?.stack ?? err}`);
      process.exit(1);
    },
  );
}