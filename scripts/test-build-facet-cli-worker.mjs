#!/usr/bin/env node
// ── tide-bundle-cli-pg-worker 回归：bundle 必须落盘 pg-sync worker ────────────
//
//   node --test scripts/test-build-facet-cli-worker.mjs
//
// 两件事：
//   1. 静态：build-facet-cli.mjs 的 worker 拷贝必须覆盖 distDir 与
//      boardStageDirs（默认空；FACET_BUILD_BOARD=1 时才含 dist/board），且拷贝后有
//      「缺 / 空 → 非 0 退出 + 点名路径」的断言（改前必红：只拷 3 个 JSON、
//      dist 里没有 pg-sync-worker.js）。
//   2. 实测：跑一次真实构建（约 5s，env 清掉 TIDE_PG_* 走 SQLite 冒烟路径），
//      断言 dist/（以及 FACET_BUILD_BOARD=1 时的 dist/board/）两处
//      pg-sync-worker.js / pg-sync-result.js 非空。
//      缺它时 PG 后端下 bundle 每个查询等 120s 超时回空（巡检 #29 实证）。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const scriptPath = path.join(repoRoot, "scripts", "build-facet-cli.mjs");
const source = readFileSync(scriptPath, "utf8");

test("build script copies the pg-sync worker into distDir and boardStageDirs", () => {
  assert.match(source, /const boardStageDirs = buildBoard \? \[path\.dirname\(boardOut\)\] : \[\]/, "board stage must be opt-in (slim default package)");
  const loop = source.match(/for \(const dest of \[distDir, \.\.\.boardStageDirs\]\) \{[\s\S]*?\n\}/);
  assert.ok(loop, "worker copy loop over [distDir, ...boardStageDirs] must exist");
  const block = loop[0];
  assert.match(block, /pg-sync-worker\.js/, "copy loop must cover pg-sync-worker.js");
  assert.match(block, /pg-sync-result\.js/, "copy loop must cover pg-sync-result.js (worker imports it at module load)");
  assert.match(block, /copyFileSync\(src, path\.join\(dest, name\)\)/, "copy target must be per-dest (both bundle roots)");
});

test("build fails loudly (stderr + non-zero exit) when the copied worker is missing or empty", () => {
  assert.match(source, /missing \$\{out\} — bundled pg-sync worker would stall PG queries/);
  assert.match(source, /statSync\(out\)\.size === 0/, "assertion must reject empty worker files");
  // The assertion block sits after the copy loop and exits non-zero.
  const idx = source.search(/missing \$\{out\}/);
  assert.ok(idx > 0);
  const tail = source.slice(idx, idx + 400);
  assert.match(tail, /process\.exit\(1\)/);
});

test("real build lands non-empty pg-sync worker in every built bundle root", { timeout: 120_000 }, () => {
  const env = { ...process.env };
  for (const key of ["TIDE_PG_HOST", "TIDE_PG_PORT", "TIDE_PG_DATABASE", "TIDE_PG_USER"]) delete env[key];
  const buildBoard = env.FACET_BUILD_BOARD === "1";
  const r = spawnSync(process.execPath, [scriptPath], { cwd: repoRoot, env, encoding: "utf8", timeout: 110_000 });
  assert.equal(r.status, 0, `build-facet-cli failed\nstdout tail:${(r.stdout || "").slice(-800)}\nstderr tail:${(r.stderr || "").slice(-800)}`);
  const expected = [
    "facet/cli/dist/pg-sync-worker.js",
    "facet/cli/dist/pg-sync-result.js",
    ...(buildBoard
      ? ["facet/cli/dist/board/pg-sync-worker.js", "facet/cli/dist/board/pg-sync-result.js"]
      : []),
  ];
  for (const rel of expected) {
    const abs = path.join(repoRoot, rel);
    assert.ok(existsSync(abs), `${rel} must exist after build`);
    assert.ok(statSync(abs).size > 0, `${rel} must be non-empty after build`);
  }
  if (!buildBoard) {
    assert.ok(!existsSync(path.join(repoRoot, "facet/cli/dist/board")), "default (slim) build must not ship dist/board");
  }
});