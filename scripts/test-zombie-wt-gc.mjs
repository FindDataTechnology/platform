// tide-lane-orphan-reap 验收面：quarantine worktree（/tmp/zombie-wt-*）必须可回收。
// Run: node --test scripts/test-zombie-wt-gc.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

import {
  isZombieWtName,
  zombieReclaimDecision,
} from "./tide-worktree-gc.mjs";

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const SCRIPT = path.join(REPO, "scripts", "tide-worktree-gc.mjs");

test("只认 zombie-wt-* 命名", () => {
  assert.equal(isZombieWtName("zombie-wt-component-library-base-ui-abc"), true);
  assert.equal(isZombieWtName("mutprobe33"), false);
  assert.equal(isZombieWtName("zombie-wt"), false);
  assert.equal(isZombieWtName(""), false);
});

test("决策：够老 + 无活进程 cwd → 可回收", () => {
  const now = 1_800_000_000_000;
  const d = zombieReclaimDecision({
    name: "zombie-wt-x-0",
    mtimeMs: now - 31 * 60_000,
    root: "/tmp",
    now,
    minAgeMs: 30 * 60_000,
    liveCwds: ["/var/tmp/paas-tide-pump-wt"],
  });
  assert.equal(d.ok, true);
  assert.equal(d.path, "/tmp/zombie-wt-x-0");
});

test("决策：太新不删（避免删掉刚 mv 出去的 quarantine）", () => {
  const now = 1_800_000_000_000;
  const d = zombieReclaimDecision({
    name: "zombie-wt-x-0",
    mtimeMs: now - 29 * 60_000,
    root: "/tmp",
    now,
    minAgeMs: 30 * 60_000,
  });
  assert.equal(d.ok, false);
  assert.equal(d.why, "too recent");
});

test("决策：活进程 cwd 在目录内（含子目录）→ 不删", () => {
  const now = 1_800_000_000_000;
  const base = { name: "zombie-wt-x-0", mtimeMs: now - 60 * 60_000, root: "/tmp", now, minAgeMs: 0 };
  assert.equal(zombieReclaimDecision({ ...base, liveCwds: ["/tmp/zombie-wt-x-0"] }).ok, false);
  assert.equal(zombieReclaimDecision({ ...base, liveCwds: ["/tmp/zombie-wt-x-0/pkg"] }).ok, false);
  assert.equal(zombieReclaimDecision({ ...base, liveCwds: ["/tmp/zombie-wt-x-0-old"] }).ok, true);
});

test("真跑 --zombie-only --apply：删老目录、留新目录", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zombie-gc-test-"));
  const oldDir = path.join(root, "zombie-wt-old-1");
  const newDir = path.join(root, "zombie-wt-new-1");
  const otherDir = path.join(root, "other-large-dir");
  for (const d of [oldDir, newDir, otherDir]) fs.mkdirSync(d, { recursive: true });
  const old = new Date(Date.now() - 2 * 3600_000);
  fs.utimesSync(oldDir, old, old);
  fs.utimesSync(otherDir, old, old);
  try {
    const r = spawnSync(process.execPath, [SCRIPT, "--zombie-only", "--apply"], {
      encoding: "utf8",
      timeout: 30_000,
      env: { ...process.env, TIDE_ZOMBIE_ROOT: root },
    });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.equal(fs.existsSync(oldDir), false, "超龄 zombie-wt 应被删");
    assert.equal(fs.existsSync(newDir), true, "新目录必须保留");
    assert.equal(fs.existsSync(otherDir), true, "非 zombie-wt 名称绝不碰");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});