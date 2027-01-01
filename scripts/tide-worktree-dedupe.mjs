#!/usr/bin/env node
// ── worktree 重目录 clone 去重（磁盘回收，不删任何产物）─────────────────────
//
// 用法：
//   node scripts/tide-worktree-dedupe.mjs [--apply] [--idle-days 7] [--root DIR] [--json]
//
// 它做的事：找出 root 下的 worktree（默认 ~/finddata/*-wt），对**干净**的树把
// `openspec/` 等重目录用 APFS clone 重建（内容逐字节相同、写入各自分叉），
// 把 110 份重复副本压成 1 份实占。只读模式（不带 --apply）只报可省多少。
//
// 为什么不是 sparse-checkout 排除：Tide 把变更记录写进
// `<worktree>/openspec/changes/<id>/`，排除掉会直接坏掉任务实施。
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  cloneSupported,
  dedupeDirs,
  dedupeWorktree,
  dirSizeKb,
  manifestDigest,
} from "./lib/worktree-clone-dedupe.mjs";

const argv = process.argv.slice(2);
const has = (n) => argv.includes(`--${n}`);
const value = (n, dflt) => {
  const i = argv.indexOf(`--${n}`);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};

const apply = has("apply");
const asJson = has("json");
const root = path.resolve(value("root", path.join(os.homedir(), "finddata")));
const idleDays = Number(process.env.TIDE_WORKTREE_DEDUPE_IDLE_DAYS || value("idle-days", "0"));
const dirs = dedupeDirs();

function listWorktrees(dir) {
  let ents = [];
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const ent of ents) {
    if (!ent.isDirectory() || !/-wt($|-)/.test(ent.name)) continue;
    const p = path.join(dir, ent.name);
    if (!fs.existsSync(path.join(p, ".git"))) continue;
    out.push(p);
  }
  return out;
}

function lastActivityMs(wtPath) {
  let newest = 0;
  for (const rel of [".git", ".git/index", "openspec"]) {
    try {
      const st = fs.statSync(path.join(wtPath, rel));
      newest = Math.max(newest, st.mtimeMs);
    } catch {
      /* missing is fine */
    }
  }
  return newest;
}

function main() {
  const trees = listWorktrees(root).filter((p) => idleDays <= 0 || lastActivityMs(p) <= Date.now() - idleDays * 86_400_000);
  const rows = [];
  let totalBeforeKb = 0;
  let totalSavedKb = 0;
  let probeOk = null;

  // 按 (目录, 内容摘要) 分组：只有同一目录、逐条清单完全一致的树才能互为
  // clone 源。（踩过：拿主仓库 working tree 当源，主树与 worktree 不同 commit，
  //  clone 完直接把 17000 个文件显示成「已删除」——所以源必须内容相等。）
  for (const rel of dirs) {
    const groups = new Map();
    for (const wtPath of trees) {
      const abs = path.join(wtPath, rel);
      if (!fs.existsSync(abs)) continue;
      let digest;
      try {
        digest = manifestDigest(abs);
      } catch {
        continue;
      }
      if (!groups.has(digest)) groups.set(digest, []);
      groups.get(digest).push(wtPath);
    }
    for (const [, members] of groups) {
      if (members.length < 2) continue;
      if (probeOk === null) probeOk = cloneSupported(members[0]);
      if (!probeOk) {
        rows.push({ wt: members[0], skipped: "volume does not support APFS clone" });
        continue;
      }
      const source = members[0]; // 组内第一棵保持原样，它就是 clone 源
      for (const wtPath of members.slice(1)) {
        const beforeKb = dirSizeKb(path.join(wtPath, rel));
        totalBeforeKb += beforeKb ?? 0;
        const res = dedupeWorktree({ wtPath, sourcePath: source, dirs: [rel], apply });
        for (const r of res.results) totalSavedKb += r.savedKb ?? 0;
        rows.push({ wt: wtPath, apply, groupSize: members.length, why: res.why ?? null, results: res.results });
      }
    }
  }

  if (asJson) {
    console.log(JSON.stringify({ root, apply, dirs, idleDays, worktrees: trees.length, scanned: rows.length, totalBeforeKb, totalSavedKb, rows }, null, 1));
    return 0;
  }
  const mb = (kb) => `${(kb / 1024).toFixed(0)}MB`;
  console.log(`tide-worktree-dedupe: root=${root} 目录=${dirs.join(",")} apply=${apply}${idleDays ? ` idle≥${idleDays}d` : ""}`);
  console.log(`  worktree 总数 ${trees.length}，参与 ${rows.length}，涉及重目录 ${mb(totalBeforeKb)}${apply ? `，已省 ${mb(totalSavedKb)}` : ""}`);
  for (const r of rows) {
    const body = r.results?.length
      ? r.results.map((x) => (x.error ? `${x.rel}:ERR ${x.error}` : x.deduped ? `${x.rel}:${mb(x.savedKb ?? 0)}` : x.wouldDedupe ? `${x.rel}:would ${mb(x.beforeKb ?? 0)}` : `${x.rel}:skip ${x.skipped}`)).join(" ")
      : r.skipped || "";
    if (body) console.log(`  ${r.apply ? "·" : "·"} ${path.basename(r.wt)} — ${body}${r.why ? ` [${r.why}]` : ""}`);
  }
  return 0;
}

process.exitCode = main();
