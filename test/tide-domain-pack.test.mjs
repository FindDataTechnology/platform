// ── tide-domain-pack.test.mjs ───────────────────────────────────────────────
//
// 路线第 5 步：跨领域 domain pack（domains/research-note，投研备忘）。
// 验三件事：
//   1. 内核不改、只换领域语言：五段链直接过 lintChain，且 CLI --file 退出 0；
//   2. 证据真可复现：数据快照指纹 = change.head；执行器 stdout 指纹 = evidence.run_id；
//   3. 反例真的会转红：负收益样本 → 执行器 exit 1；把观察降为 fail 后仍 approve → A5；
//      改证据内容不改 id → A4。
//   node --test test/tide-domain-pack.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { lintChain, makeEvidenceId } from "../lib/commitment-chain.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PACK = path.join(REPO, "domains", "research-note");
const CHAIN_FILE = path.join(PACK, "notes", "2026-12-21-momentum", "commitment.json");
const VERIFY = path.join(PACK, "verify.mjs");
const CSV = path.join(PACK, "data", "returns-sample.csv");
const CLI = path.join(REPO, "scripts", "tide-commitment-chain.mjs");

const tmpDirs = [];
after(() => {
  for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
});

const loadChain = () => JSON.parse(readFileSync(CHAIN_FILE, "utf8"));
const sha = (value) => createHash("sha256").update(value).digest("hex");

test("移植性：投研备忘五段链不改内核直接过 lintChain，CLI --file 退出 0", () => {
  const doc = loadChain();
  const lint = lintChain(doc, { now: Date.parse("2026-12-21T18:30:00+08:00") });
  assert.deepEqual(lint.violations, []);
  assert.deepEqual(lint.missing, []);
  assert.equal(lint.ok, true);

  const r = spawnSync(process.execPath, [CLI, "--file", CHAIN_FILE], { encoding: "utf8", timeout: 30_000 });
  assert.equal(r.status, 0, `stderr=${r.stderr}`);
  assert.match(r.stdout, /ok: true/);
});

test("可复现：数据快照 = change.head；执行器 stdout 指纹 = evidence.run_id，exit 0", () => {
  const doc = loadChain();
  const snapshot = `snapshot:sha256:${sha(readFileSync(CSV)).slice(0, 12)}`;
  assert.equal(doc.change.head, snapshot);
  assert.equal(doc.evidence[0].commit, snapshot);

  const r = spawnSync(process.execPath, [VERIFY], { encoding: "utf8", timeout: 30_000 });
  assert.equal(r.status, 0, `stderr=${r.stderr}`);
  const stdout = r.stdout.trim();
  assert.equal(stdout, '{"n":12,"mean_return":0.012833,"win_rate":0.6667}');
  assert.equal(doc.evidence[0].run_id, `obs:sha256:${sha(stdout).slice(0, 12)}`);
  assert.equal(doc.evidence[0].reproduce, "node domains/research-note/verify.mjs");
});

test("反例转红：负收益样本让证伪执行器 exit 1", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tide-domain-negative-"));
  tmpDirs.push(dir);
  const csv = path.join(dir, "negative.csv");
  writeFileSync(
    csv,
    "month,return\n2026-01,-0.0200\n2026-02,-0.0100\n2026-03,-0.0300\n2026-04,0.0050\n",
  );
  const r = spawnSync(process.execPath, [VERIFY, "--data", csv], { encoding: "utf8", timeout: 30_000 });
  assert.equal(r.status, 1, `stdout=${r.stdout} stderr=${r.stderr}`);
  const out = JSON.parse(r.stdout);
  assert.ok(out.mean_return < 0);
  assert.equal(out.n, 4);
});

test("反例转红：观察为 fail 时仍 approve → A5；改证据不改 id → A4", () => {
  const doc = loadChain();
  const ev = doc.evidence[0];
  const failEv = { ...ev, observed: "fail" };
  delete failEv.id;
  failEv.id = makeEvidenceId(failEv);
  const forgedApprove = {
    ...doc,
    evidence: [failEv],
    decisions: [{ ...doc.decisions[0], cites: [failEv.id] }],
  };
  const lintFail = lintChain(forgedApprove, { now: Date.parse("2026-12-21T18:30:00+08:00") });
  assert.equal(lintFail.ok, false);
  assert.ok(lintFail.violations.some((v) => v.code === "A5"), JSON.stringify(lintFail.violations));

  const tampered = {
    ...doc,
    evidence: [{ ...ev, note: `${ev.note}（事后改写）` }],
  };
  const lintTamper = lintChain(tampered, { now: Date.parse("2026-12-21T18:30:00+08:00") });
  assert.equal(lintTamper.ok, false);
  assert.ok(lintTamper.violations.some((v) => v.code === "A4"), JSON.stringify(lintTamper.violations));
});