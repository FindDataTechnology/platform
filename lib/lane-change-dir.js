// lib/lane-change-dir.js —— tide-lane-seed-change-dir 1.1
// lane worktree 缺 openspec/changes/<change> 时，从派发源树（planRootRepo）把
// 「计划面」文件补齐进 lane 树：.openspec.yaml / proposal.md / tasks.yaml /
// design.md / acceptance.yaml / specs/（递归）。notes/ 不复制。
// 目标目录已有计划面文件 → 不覆盖（reason=exists）；目标目录**只**躺着 gate 写的
// notes/verify-*.md（真实病历：二次派发时 lane 树里只剩 notes/）→ 照样补齐
// （reason=exists_planless），否则 hasSpec=true 但 proposal/tasks/specs 全缺；
// 两处都没有 → 不建空目录（保持 change_dir_missing 语义）。
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

export const PLAN_SURFACE_FILES = Object.freeze([
  ".openspec.yaml",
  "proposal.md",
  "tasks.yaml",
  "design.md",
  "acceptance.yaml",
]);
export const PLAN_SURFACE_DIRS = Object.freeze(["specs"]);

function collectDirFiles(srcDir, name, out) {
  for (const ent of readdirSync(srcDir, { withFileTypes: true })) {
    const full = path.join(srcDir, ent.name);
    const rel = `${name}/${ent.name}`;
    if (ent.isDirectory()) {
      collectDirFiles(full, rel, out);
    } else if (ent.isFile()) {
      out.push({ src: full, rel });
    }
  }
}

// 目标目录里是否已有「计划面」条目。notes/ 不算：那是 gate 写的产物，
// 不能因为它的存在就把一个缺 proposal/tasks/specs 的目录当成「已有 change」。
export function hasLanePlanSurface(dir) {
  for (const name of PLAN_SURFACE_FILES) if (existsSync(path.join(dir, name))) return true;
  for (const name of PLAN_SURFACE_DIRS) if (existsSync(path.join(dir, name))) return true;
  return false;
}

export function seedLaneChangeDir({ repoRoot, planRootRepo, openspecRoot = "openspec", change }) {
  const targetRoot = path.resolve(repoRoot, openspecRoot, "changes", change);
  const sourceRoot = path.resolve(planRootRepo, openspecRoot, "changes", change);
  if (targetRoot === sourceRoot) return { seeded: false, reason: "same_tree", files: [] };
  const targetExists = existsSync(targetRoot);
  if (targetExists && hasLanePlanSurface(targetRoot)) return { seeded: false, reason: "exists", files: [] };
  if (!existsSync(sourceRoot)) return { seeded: false, reason: "missing", files: [] };

  const files = [];
  for (const name of PLAN_SURFACE_FILES) {
    const src = path.join(sourceRoot, name);
    if (existsSync(src) && statSync(src).isFile()) files.push({ src, rel: name });
  }
  for (const name of PLAN_SURFACE_DIRS) {
    const src = path.join(sourceRoot, name);
    if (existsSync(src) && statSync(src).isDirectory()) collectDirFiles(src, name, files);
  }
  if (files.length === 0) return { seeded: false, reason: "empty", files: [] };

  for (const { src, rel } of files) {
    const dst = path.join(targetRoot, rel);
    mkdirSync(path.dirname(dst), { recursive: true });
    copyFileSync(src, dst);
  }
  // reason 区分「整目录新建」与「补进已有 notes-only 目录」，供调用侧日志说明。
  return { seeded: true, reason: targetExists ? "exists_planless" : "seeded", files: files.map((f) => f.rel).sort() };
}
