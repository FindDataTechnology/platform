#!/usr/bin/env node
// ── test-tide-eval-replay: 离线重放语料与执行 ─────────────────────────────────
// ACCEPTANCE: node --test scripts/test-tide-eval-replay.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { replayableCheck, corpusFromRows, parseArgs } from "./tide-eval-replay.mjs";

const NOW = 1_800_000_000_000;

test("replayableCheck：file-contains 保留；网络命令剔除；别的 kind 不认", () => {
  assert.deepEqual(replayableCheck({ id: "c1", kind: "file-contains", target: "a.md", expect: "hello" }), { id: "c1", kind: "file-contains", target: "a.md", expect: "hello" });
  assert.equal(replayableCheck({ id: "c2", kind: "command-succeeds", target: "gh run view 123 -R x/y" }), null);
  assert.equal(replayableCheck({ id: "c3", kind: "command-succeeds", target: "curl http://x" }), null);
  assert.deepEqual(replayableCheck({ id: "c4", kind: "command-succeeds", target: "node --test a.mjs" }), { id: "c4", kind: "command-succeeds", target: "node --test a.mjs" });
  assert.equal(replayableCheck({ id: "c5", kind: "human-judgement", target: "x" }), null);
});

test("corpusFromRows：去重 signature / 每 change 上限 / merge 卡与过期行排除", () => {
  const rows = [
    { task_id: "bl-a--1.1", change_id: "a", updated_at: NOW - 1000, acceptance: [{ id: "x", kind: "command-succeeds", target: "node --test a.mjs" }] },
    { task_id: "bl-a--1.2", change_id: "a", updated_at: NOW - 2000, acceptance: [{ id: "x", kind: "command-succeeds", target: "node --test a.mjs" }] }, // 同 signature → 跳过
    { task_id: "bl-a--1.3", change_id: "a", updated_at: NOW - 3000, acceptance: [{ id: "y", kind: "command-succeeds", target: "node --test b.mjs" }] },
    { task_id: "bl-a--1.4", change_id: "a", updated_at: NOW - 4000, acceptance: [{ id: "z", kind: "command-succeeds", target: "node --test c.mjs" }] }, // per-change=2 之后 → 跳过
    { task_id: "bl-a--merge", change_id: "a", updated_at: NOW - 500, acceptance: [{ id: "m", kind: "command-succeeds", target: "node --test m.mjs" }] },
    { task_id: "bl-old--1.1", change_id: "old", updated_at: NOW - 40 * 86_400_000, acceptance: [{ id: "o", kind: "command-succeeds", target: "node --test o.mjs" }] },
  ];
  const c = corpusFromRows(rows, { now: NOW, days: 14, limit: 30, perChange: 2 });
  assert.deepEqual(c.items.map((i) => i.card), ["bl-a--1.1", "bl-a--1.3"]);
  assert.equal(c.schema, "tide-eval-corpus/v1");
});

test("parseArgs：默认子命令 run，build/run/status 取值", () => {
  assert.equal(parseArgs(["build", "--days", "7"]).cmd, "build");
  assert.equal(parseArgs(["build", "--days", "7"]).values.days, "7");
  assert.equal(parseArgs(["--limit", "5"]).cmd, "run");
});

test("CLI run：在临时工作区真实执行 file-contains + command-succeeds，pass@1 计入历史", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tide-replay-"));
  try {
    const ws = path.join(tmp, "ws");
    fs.mkdirSync(ws);
    fs.writeFileSync(path.join(ws, "note.md"), "hello replay\n");
    const corpus = {
      schema: "tide-eval-corpus/v1",
      builtAt: NOW,
      items: [
        { card: "c-ok--1.1", change: "ok", checks: [{ id: "a", kind: "file-contains", target: "note.md", expect: "hello" }, { id: "b", kind: "command-succeeds", target: "node -e \"process.exit(0)\"" }] },
        { card: "c-red--1.1", change: "red", checks: [{ id: "a", kind: "file-contains", target: "note.md", expect: "absent-text" }] },
      ],
    };
    const corpusFile = path.join(tmp, "corpus.json");
    fs.writeFileSync(corpusFile, JSON.stringify(corpus));
    const script = path.join(path.dirname(new URL(import.meta.url).pathname), "tide-eval-replay.mjs");
    const out = execFileSync(process.execPath, [script, "run", "--corpus", corpusFile, "--workdir", ws, "--json"], {
      encoding: "utf8",
      env: { ...process.env, HOME: tmp, TIDE_EVAL_DIR: "" },
    });
    const rep = JSON.parse(out);
    assert.equal(rep.total, 2);
    assert.equal(rep.passed, 1);
    assert.equal(rep.pass_rate, 50);
    assert.equal(rep.failed[0].card, "c-red--1.1");
    const hist = fs.readFileSync(path.join(tmp, ".facet", "eval", "replay-history.jsonl"), "utf8").trim().split("\n");
    assert.equal(hist.length, 1);
    assert.equal(JSON.parse(hist[0]).passed, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});