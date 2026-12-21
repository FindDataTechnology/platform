// ── tide-commitment-chain-write.test.mjs ───────────────────────────────────
//
// 写面（tide-commitment-chain-write）：
//   1. 纯函数：init → vc → evidence（内容寻址幂等）→ decision（编号递增）→ set-state
//      建出的链必须过 lintChain；非法输入一律抛错；
//   2. 写 CLI：在夹具 change 目录从零走完全流程，写后回报 chain 读数；落地文件可被
//      只读 CLI `--change` 判 ok=true；
//   3. 拒绝：重复 vc / 非法 verdict / 覆盖 init → exit 1 且文件字节不变；用法错 exit 2。
//   node --test test/tide-commitment-chain-write.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { lintChain } from "../lib/commitment-chain.js";
import {
  appendDecision,
  appendEvidence,
  appendVerifyCondition,
  initChainDoc,
  setChangeState,
} from "../lib/commitment-chain-write.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const WRITE_CLI = path.join(REPO, "scripts", "tide-commitment-write.mjs");
const READ_CLI = path.join(REPO, "scripts", "tide-commitment-chain.mjs");
const CHANGE = "demo-write";
const HEAD = "0123456789abcdef0123456789abcdef01234567";
const NOW = { now: Date.parse("2026-12-21T19:00:00+08:00") };

const tmpDirs = [];
after(() => {
  for (const dir of tmpDirs) rmSync(dir, { recursive: true, force: true });
});

function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), "tide-cc-write-"));
  tmpDirs.push(root);
  mkdirSync(path.join(root, "openspec", "changes", CHANGE, "specs", "commitment-chain"), { recursive: true });
  return root;
}

function runWrite(args, root) {
  return spawnSync(process.execPath, [WRITE_CLI, ...args, "--change", CHANGE, "--root", root, "--json"], {
    encoding: "utf8",
    timeout: 30_000,
  });
}

function runRead(root) {
  return spawnSync(process.execPath, [READ_CLI, "--change", CHANGE, "--json"], {
    encoding: "utf8",
    timeout: 30_000,
    env: { ...process.env, TIDE_OPENSPEC_LOCAL_ROOT: root },
  });
}

function chainFile(root) {
  return path.join(root, "openspec", "changes", CHANGE, "commitment.json");
}

test("纯函数：init → vc → evidence（幂等）→ decision（编号递增）→ set-state 建出 ok 链", () => {
  let doc = initChainDoc({ changeId: "demo-x", specs: ["spec:commitment-chain"], head: HEAD, state: "proposed" });
  assert.equal(doc.schema, "tide-commitment/v0");
  assert.equal(doc.change.id, "change:demo-x");
  const before = lintChain(doc, NOW);
  assert.equal(before.ok, false);
  assert.deepEqual(
    before.missing.map((m) => m.ring).sort(),
    ["decision", "evidence", "verify-condition"],
  );

  const vc = appendVerifyCondition(doc, {
    id: "vc:demo-x/unit",
    kind: "command",
    target: "node -v",
    expect: "exit-0",
    bound_to: "spec:commitment-chain",
  });
  assert.equal(vc.vc.state, "active");
  assert.throws(() => appendVerifyCondition(vc.doc, { ...vc.vc }), /已存在/);
  assert.throws(
    () => appendVerifyCondition(vc.doc, { ...vc.vc, id: "vc:demo-x/bad", bound_to: "nowhere" }),
    /bound_to/,
  );
  doc = vc.doc;

  const ev1 = appendEvidence(doc, {
    vc: "vc:demo-x/unit",
    commit: HEAD,
    run_id: "run-1",
    observed: "pass",
    reproduce: "node -v",
  });
  assert.equal(ev1.added, true);
  assert.match(ev1.evidence.id, /^ev:sha256:[0-9a-f]{12}$/);
  const ev2 = appendEvidence(ev1.doc, {
    vc: "vc:demo-x/unit",
    commit: HEAD,
    run_id: "run-1",
    observed: "pass",
    reproduce: "node -v",
  });
  assert.equal(ev2.added, false);
  assert.equal(ev2.doc, ev1.doc, "同内容幂等：doc 原样返回");
  assert.throws(
    () => appendEvidence(doc, { vc: "vc:demo-x/missing", commit: HEAD, run_id: "r", observed: "pass", reproduce: "x" }),
    /找不到 VerifyCondition/,
  );
  assert.throws(
    () => appendEvidence(doc, { vc: "vc:demo-x/unit", commit: HEAD, run_id: "r", observed: "maybe", reproduce: "x" }),
    /observed/,
  );
  doc = ev1.doc;

  assert.throws(
    () => appendDecision(doc, { issuer: "role:reviewer", verdict: "approve", rationale: "x", cites: [] }),
    /approve 必须引用/,
  );
  assert.throws(
    () => appendDecision(doc, { issuer: "role:reviewer", verdict: "reject", rationale: "x" }),
    /reason_code/,
  );
  const d1 = appendDecision(doc, {
    issuer: "role:reviewer",
    verdict: "approve",
    rationale: "ok",
    cites: [ev1.evidence.id],
    issued_at: "2026-12-21T18:30:00+08:00",
  });
  assert.equal(d1.decision.id, "dec:demo-x/1");
  doc = d1.doc;
  const d2 = appendDecision(doc, {
    issuer: "role:reviewer",
    verdict: "defer",
    rationale: "等二轮",
    issued_at: "2026-12-21T18:31:00+08:00",
  });
  assert.equal(d2.decision.id, "dec:demo-x/2", "编号自动递增不覆盖历史");
  doc = d2.doc;

  const settled = setChangeState(doc, { state: "decided", head: HEAD, ancestors: [HEAD] });
  assert.equal(settled.doc.change.state, "decided");
  assert.deepEqual(settled.doc.change.ancestors, [HEAD]);
  assert.throws(() => setChangeState(doc, { state: "nope" }), /change\.state/);

  const after = lintChain(settled.doc, NOW);
  assert.deepEqual(after.violations, []);
  assert.deepEqual(after.missing, []);
  assert.equal(after.ok, true);
});

test("纯函数：文档省略 change.id 时用 opts.changeId 生成 Decision 编号", () => {
  let doc = initChainDoc({ changeId: "demo-y", specs: ["spec:commitment-chain"], state: "verifying" });
  doc = appendVerifyCondition(doc, {
    id: "vc:demo-y/unit",
    kind: "command",
    target: "node -v",
    expect: "exit-0",
    bound_to: "spec:commitment-chain",
  }).doc;
  const ev = appendEvidence(doc, {
    vc: "vc:demo-y/unit",
    commit: HEAD,
    run_id: "run-1",
    observed: "pass",
    reproduce: "node -v",
  });
  doc = ev.doc;
  const bare = { ...doc, change: { specs: doc.change.specs, state: doc.change.state } };
  const out = appendDecision(
    bare,
    { issuer: "role:reviewer", verdict: "approve", rationale: "ok", cites: [ev.evidence.id] },
    { changeId: "demo-y" },
  );
  assert.equal(out.decision.id, "dec:demo-y/1");
});

test("写 CLI：init → vc-add → evidence-add（幂等）→ decision-add → set-state，只读 CLI 判 ok=true", () => {
  const root = fixture();
  const file = chainFile(root);

  const rInit = runWrite(["init", "--state", "proposed", "--head", HEAD], root);
  assert.equal(rInit.status, 0, rInit.stderr);
  const jInit = JSON.parse(rInit.stdout);
  assert.equal(jInit.ok, true);
  assert.equal(jInit.chain.ok, false);
  assert.ok(jInit.chain.missing.some((m) => m.ring === "decision"));

  const vcArgs = [
    "vc-add",
    "--id",
    "vc:demo-write/unit",
    "--kind",
    "command",
    "--target",
    "node --test test/tide-commitment-chain-write.test.mjs",
    "--expect",
    "exit-0",
    "--bound-to",
    "spec:commitment-chain",
  ];
  const rVc = runWrite(vcArgs, root);
  assert.equal(rVc.status, 0, rVc.stderr);
  assert.equal(JSON.parse(rVc.stdout).id, "vc:demo-write/unit");

  const evArgs = [
    "evidence-add",
    "--vc",
    "vc:demo-write/unit",
    "--commit",
    HEAD,
    "--run-id",
    "run-1",
    "--observed",
    "pass",
    "--reproduce",
    "node --test test/tide-commitment-chain-write.test.mjs",
  ];
  const rEv1 = runWrite(evArgs, root);
  assert.equal(rEv1.status, 0, rEv1.stderr);
  const jEv1 = JSON.parse(rEv1.stdout);
  assert.equal(jEv1.added, true);
  assert.match(jEv1.id, /^ev:sha256:[0-9a-f]{12}$/);
  const bytesAfterEv1 = readFileSync(file, "utf8");

  const rEv2 = runWrite(evArgs, root);
  assert.equal(rEv2.status, 0, rEv2.stderr);
  const jEv2 = JSON.parse(rEv2.stdout);
  assert.equal(jEv2.added, false);
  assert.equal(jEv2.id, jEv1.id);
  assert.equal(readFileSync(file, "utf8"), bytesAfterEv1, "幂等重复写入不改文件字节");

  const decArgs = [
    "decision-add",
    "--issuer",
    "role:tide-verifier",
    "--verdict",
    "approve",
    "--rationale",
    "夹具：写面从零建链，测试通过",
    "--cites",
    jEv1.id,
    "--issued-at",
    "2026-12-21T18:40:00+08:00",
  ];
  const rDec = runWrite(decArgs, root);
  assert.equal(rDec.status, 0, rDec.stderr);
  const jDec = JSON.parse(rDec.stdout);
  assert.equal(jDec.id, "dec:demo-write/1");
  assert.equal(jDec.chain.ok, true);

  const rState = runWrite(["set-state", "--state", "decided", "--head", HEAD, "--ancestor", HEAD], root);
  assert.equal(rState.status, 0, rState.stderr);
  assert.equal(JSON.parse(rState.stdout).chain.ok, true);

  const read = runRead(root);
  assert.equal(read.status, 0, read.stderr);
  const out = JSON.parse(read.stdout);
  assert.equal(out.ok, true);
  assert.equal(out.change.id, `change:${CHANGE}`);
  assert.equal(out.evidence.length, 1);
  assert.equal(out.decisions.length, 1);
});

test("写 CLI 拒绝：重复 vc / 覆盖 init / reject 缺 reason_code → exit 1 文件不变；用法错 exit 2", () => {
  const root = fixture();
  const file = chainFile(root);
  assert.equal(runWrite(["init"], root).status, 0);
  const vcArgs = [
    "vc-add",
    "--id",
    "vc:demo-write/unit",
    "--kind",
    "command",
    "--target",
    "node -v",
    "--expect",
    "exit-0",
    "--bound-to",
    "spec:commitment-chain",
  ];
  assert.equal(runWrite(vcArgs, root).status, 0);
  const before = readFileSync(file, "utf8");

  const dup = runWrite(vcArgs, root);
  assert.equal(dup.status, 1);
  assert.match(dup.stderr, /拒绝写入/);
  assert.equal(readFileSync(file, "utf8"), before);

  const reinit = runWrite(["init"], root);
  assert.equal(reinit.status, 1);
  assert.match(reinit.stderr, /已存在/);
  assert.equal(readFileSync(file, "utf8"), before);

  const badReject = runWrite(
    ["decision-add", "--issuer", "role:r", "--verdict", "reject", "--rationale", "不行"],
    root,
  );
  assert.equal(badReject.status, 1);
  assert.match(badReject.stderr, /reason_code/);
  assert.equal(readFileSync(file, "utf8"), before);

  const badFlag = spawnSync(process.execPath, [WRITE_CLI, "init", "--change", CHANGE, "--root", root, "--nope", "1"], {
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(badFlag.status, 2);

  const noChangeDir = spawnSync(
    process.execPath,
    [WRITE_CLI, "init", "--change", "no-such-change", "--root", root, "--json"],
    { encoding: "utf8", timeout: 30_000 },
  );
  assert.equal(noChangeDir.status, 1);
  assert.match(noChangeDir.stderr, /找不到 change 目录/);

  const corrupt = path.join(root, "openspec", "changes", CHANGE, "commitment.json");
  writeFileSync(corrupt, "{ not json");
  const badJson = runWrite(["set-state", "--state", "decided"], root);
  assert.equal(badJson.status, 2);
});