#!/usr/bin/env node
// workspace-only: 要真 openspec/changes/ 与 archive/ 在场判归档目录命名——
// make-public-snapshot 剪掉 openspec/changes/，公开快照仓跑不了这条（t.skip）。
//
// tide-ghost-change-dispatch-guard 1.1 的判据：
//   (a) 无目录的 change 被判 ghost_change_no_dir（正例：有目录的 change 不被判）；
//   (b) **归档目录（<YYYY-MM-DD>-<id>）必须按裸 id 计入已知**——否则每个已归档
//       change 每轮都被当幽灵跳过（2026-12-21 实测：一轮 drive 里 ~30 行
//       `ghost_change_no_dir` 全是归档件）。这是本用例的突变自证点：把
//       archive 前缀剥离去掉，(b) 即红。
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { ghostChangeSkips } from "./tide-drive.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "ghost-guard-"));
  const changes = path.join(root, "openspec", "changes");
  const archive = path.join(changes, "archive");
  mkdirSync(path.join(changes, "live-change"), { recursive: true });
  mkdirSync(path.join(archive, "2026-12-19-archived-change"), { recursive: true });
  writeFileSync(path.join(changes, "live-change", "proposal.md"), "---\nstories: [us-x]\n---\n");
  writeFileSync(path.join(archive, "2026-12-19-archived-change", "proposal.md"), "---\nstories: [us-y]\n---\n");
  return root;
}

test("ghostChangeSkips：无目录判幽灵、有目录与已归档都不判", (t) => {
  if (!path.isAbsolute(REPO)) return t.skip("unreachable repo root");
  const root = fixture();
  try {
    const skips = ghostChangeSkips(
      ["live-change", "archived-change", "ghost-x"],
      { repoRoots: [root] },
    );
    const ids = skips.map((s) => s.changeId).sort();
    assert.deepEqual(
      ids,
      ["ghost-x"],
      `只有真幽灵该被跳过；归档件必须按裸 id 认出来。实际：${JSON.stringify(skips)}`,
    );
    for (const s of skips) assert.equal(s.reason, "ghost_change_no_dir");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ghostChangeSkips：多个 root 的已知集合并（卫星仓也算）", (t) => {
  const a = fixture();
  const b = fixture();
  try {
    mkdirSync(path.join(b, "openspec", "changes", "only-in-b"), { recursive: true });
    const skips = ghostChangeSkips(["only-in-b", "live-change", "nope"], { repoRoots: [a, b] });
    assert.deepEqual(skips.map((s) => s.changeId), ["nope"]);
  } finally {
    rmSync(a, { recursive: true, force: true });
    rmSync(b, { recursive: true, force: true });
  }
});
