#!/usr/bin/env node
// ── test-tide-commitment-chain: tide-commitment-chain-v0 1.2 验收 ─────────────
//
// ACCEPTANCE: node --test scripts/test-tide-commitment-chain.mjs (rc=0)
//
// 覆盖 tasks.yaml 1.2 判据：
//   (A1) `--file <chain.json> --json` 输出可 JSON.parse 的
//        {schema, ok, specs, change, verifyConditions, evidence, decisions, missing, violations}；
//   (A2) 五段齐全且无 violation → ok=true、missing=[]、exit 0；
//   (A3) `decisions: []` → ok=false、violations 含 code=A7、missing 含 {ring:"decision"}、
//        exit 1（stdout 仍是合法 JSON）；
//   (A4) `evidence: []` 且 legacyNotes 非空 → missing 含
//        {ring:"evidence", reason:"legacy-missing"}、exit 1；
//   (A5) 只读：运行前后夹具目录内容与 mtime 不变；脚本源码无写盘 / 台账 / 子进程调用；
//        `--file` 缺失或文件不存在 → exit 2 且 stderr 有说明。
//
// 隔离：全部夹具走 mkdtempSync 临时目录，不碰 ~/.facet/tide.db、PG 或仓库文件。
// 负例（必须红）：把 exit 1 改成 exit 0 → (A3) 红；把 missing 写死成 [] → (A3)/(A4) 红。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { SCHEMA, makeEvidenceId } from "../lib/commitment-chain.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(REPO, "scripts", "tide-commitment-chain.mjs");
const HEAD = "0123456789abcdef0123456789abcdef01234567";

function makeEv(over = {}) {
  const content = {
    vc: "vc:commitment-chain/unit",
    commit: HEAD,
    run_id: "run-1",
    observed: "pass",
    reproduce: "node --test lib/commitment-chain.test.mjs",
    harness: "doubao",
    at: "2026-12-21T08:00:00.000Z",
    ...over,
  };
  return { id: makeEvidenceId(content), ...content };
}

function goodDoc() {
  const ev = makeEv();
  return {
    schema: SCHEMA,
    change: {
      id: "change:tide-commitment-chain-v0",
      specs: ["spec:commitment-chain"],
      head: HEAD,
      state: "landed",
    },
    verifyConditions: [
      {
        id: "vc:commitment-chain/unit",
        kind: "command",
        target: "node --test lib/commitment-chain.test.mjs",
        expect: "exit-0",
        bound_to: "spec:commitment-chain",
        state: "active",
        statement: "纯函数测试全绿",
      },
    ],
    evidence: [ev],
    decisions: [
      {
        id: "dec:tide-commitment-chain-v0/1",
        issuer: "r-steward",
        verdict: "approve",
        cites: [ev.id],
        rationale: "证据齐全",
        issued_at: "2026-12-21T08:05:00.000Z",
        state: "active",
      },
    ],
  };
}

function tmpDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tide-commitment-chain-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeChain(dir, doc, name = "chain.json") {
  const p = path.join(dir, name);
  writeFileSync(p, JSON.stringify(doc, null, 2));
  return p;
}

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", cwd: REPO });
}

test("(A1)(A2) 五段齐全的链 → JSON 字段齐全、ok=true、missing=[]、violations=[]、exit 0", (t) => {
  const dir = tmpDir(t);
  const file = writeChain(dir, goodDoc());
  const r = runCli(["--file", file, "--json"]);
  assert.equal(r.status, 0, `exit 应为 0，stderr=${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.equal(out.schema, SCHEMA);
  assert.equal(out.ok, true);
  for (const k of [
    "specs",
    "change",
    "verifyConditions",
    "evidence",
    "decisions",
    "missing",
    "violations",
  ]) {
    assert.ok(Object.hasOwn(out, k), `输出缺字段 ${k}`);
  }
  assert.deepEqual(out.specs, ["spec:commitment-chain"]);
  assert.equal(out.verifyConditions.length, 1);
  assert.equal(out.evidence.length, 1);
  assert.equal(out.decisions.length, 1);
  assert.deepEqual(out.missing, []);
  assert.deepEqual(out.violations, []);
});

test("(A3) decisions: [] → ok=false、violations 含 A7、missing 含 decision、exit 1、stdout 合法 JSON", (t) => {
  const dir = tmpDir(t);
  const doc = goodDoc();
  doc.decisions = [];
  const file = writeChain(dir, doc);
  const r = runCli(["--file", file, "--json"]);
  assert.equal(r.status, 1, `exit 应为 1，实际 ${r.status}`);
  const out = JSON.parse(r.stdout); // 必须仍可解析
  assert.equal(out.ok, false);
  assert.ok(out.violations.some((v) => v.code === "A7"), JSON.stringify(out.violations));
  assert.ok(out.missing.some((m) => m.ring === "decision"), JSON.stringify(out.missing));
});

test("(A4) evidence: [] 且 legacyNotes 非空 → missing 含 legacy-missing、exit 1", (t) => {
  const dir = tmpDir(t);
  const doc = goodDoc();
  doc.change.state = "verifying";
  doc.evidence = [];
  doc.decisions = [];
  doc.legacyNotes = ["notes/verify-1797803410850.md"];
  const file = writeChain(dir, doc);
  const r = runCli(["--file", file, "--json"]);
  assert.equal(r.status, 1);
  const out = JSON.parse(r.stdout);
  assert.equal(out.ok, false);
  assert.ok(
    out.missing.some((m) => m.ring === "evidence" && m.reason === "legacy-missing"),
    JSON.stringify(out.missing),
  );
  assert.ok(out.violations.some((v) => v.code === "A12"));
});

test("(A5) 只读：运行前后夹具目录内容与 mtime 不变；脚本无写盘/台账/子进程调用", (t) => {
  const dir = tmpDir(t);
  const file = writeChain(dir, goodDoc());
  const snapshot = () => ({
    listing: readdirSync(dir, { withFileTypes: true })
      .map((e) => `${e.name}:${e.isFile()}`)
      .sort(),
    content: readFileSync(file, "utf8"),
    mtimeMs: statSync(file).mtimeMs,
  });
  const before = snapshot();
  runCli(["--file", file, "--json"]);
  runCli(["--file", file]);
  assert.deepEqual(snapshot(), before, "CLI 不得改动夹具文件/目录");

  const src = readFileSync(CLI, "utf8");
  const forbidden = [
    "writeFile",
    "appendFile",
    "createWriteStream",
    "unlinkSync",
    "renameSync",
    "rmSync",
    "mkdirSync",
    "execSync",
    "execFileSync",
    "spawnSync",
    "tide-sync-db",
    "better-sqlite3",
  ];
  for (const token of forbidden) {
    assert.equal(src.includes(token), false, `CLI 源码不应出现 ${token}`);
  }
  assert.ok(src.includes("readFileSync"), "只读入口应为 readFileSync");
});

test("(A5) 用法错误 / 文件不存在 / JSON 损坏 → exit 2 且 stderr 有说明", (t) => {
  const dir = tmpDir(t);

  const noFile = runCli(["--json"]);
  assert.equal(noFile.status, 2);
  assert.match(noFile.stderr, /--file/);

  const missingFile = runCli(["--file", path.join(dir, "nope.json"), "--json"]);
  assert.equal(missingFile.status, 2);
  assert.ok(missingFile.stderr.trim().length > 0);

  const badJson = path.join(dir, "bad.json");
  writeFileSync(badJson, "{ not-json");
  const malformed = runCli(["--file", badJson, "--json"]);
  assert.equal(malformed.status, 2);
  assert.match(malformed.stderr, /JSON/);

  const unknown = runCli(["--wat"]);
  assert.equal(unknown.status, 2);
});

test("坏链：approve 漏掉必需 VerifyCondition → violations 含 A5、exit 1", (t) => {
  const dir = tmpDir(t);
  const doc = goodDoc();
  doc.verifyConditions.push({
    ...doc.verifyConditions[0],
    id: "vc:commitment-chain/extra",
    target: "node --test extra.mjs",
  });
  const file = writeChain(dir, doc);
  const r = runCli(["--file", file, "--json"]);
  assert.equal(r.status, 1);
  const out = JSON.parse(r.stdout);
  assert.ok(out.violations.some((v) => v.code === "A5"), JSON.stringify(out.violations));
});

test("人读模式（无 --json）也能给出 ok 与 missing 结论", (t) => {
  const dir = tmpDir(t);
  const doc = goodDoc();
  doc.decisions = [];
  const file = writeChain(dir, doc);
  const r = runCli(["--file", file]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /ok: false/);
  assert.match(r.stdout, /missing: .*decision/);
});