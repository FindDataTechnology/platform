// RBAC 规则层离线重放（P2）：语料必须全绿，且 CLI build/run/status 可复跑。
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCorpus, runCorpus } from "../scripts/rbac-replay.mjs";

const SCRIPT = join(import.meta.dirname, "..", "scripts", "rbac-replay.mjs");

test("rbac-replay: 冻结语料 31 条全部命中期望（纯函数，无 DB）", () => {
  const corpus = buildCorpus();
  assert.equal(corpus.schema, "rbac-replay/v1");
  assert.equal(corpus.cases.length, 31);
  const ids = corpus.cases.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length, "语料 id 必须唯一");
  const summary = runCorpus(corpus);
  assert.equal(summary.failed, 0, JSON.stringify(summary.results.filter((r) => !r.ok), null, 2));
  assert.equal(summary.total, 31);
  assert.equal(summary.passed, 31);
  assert.equal(summary.pass_rate, 100);
});

test("rbac-replay CLI: build → run → status 输出 RBAC_REPLAY_OK 31/31 并留最新结果与历史", () => {
  const d = mkdtempSync(join(tmpdir(), "rbac-replay-"));
  try {
    const out1 = execFileSync(process.execPath, [SCRIPT, "build", "--dir", d], { encoding: "utf8" });
    assert.match(out1, /RBAC replay corpus: 31 cases/);
    const out2 = execFileSync(process.execPath, [SCRIPT, "run", "--dir", d], { encoding: "utf8" });
    assert.match(out2, /RBAC_REPLAY_OK 31\/31 passed \(100%\)/);
    const latest = JSON.parse(readFileSync(join(d, "replay-latest.json"), "utf8"));
    assert.equal(latest.failed, 0);
    assert.equal(latest.passed, 31);
    assert.equal(latest.total, 31);
    assert.equal(latest.pass_rate, 100);
    const history1 = readFileSync(join(d, "replay-history.jsonl"), "utf8").trim().split("\n");
    assert.equal(history1.length, 1);
    const first = JSON.parse(history1[0]);
    assert.equal(first.passed, 31);
    assert.equal(first.total, 31);
    assert.equal(first.pass_rate, 100);
    // 复跑追加历史（append-only），不是覆盖
    execFileSync(process.execPath, [SCRIPT, "run", "--dir", d], { encoding: "utf8" });
    const history2 = readFileSync(join(d, "replay-history.jsonl"), "utf8").trim().split("\n");
    assert.equal(history2.length, 2);
    const out3 = execFileSync(process.execPath, [SCRIPT, "status", "--dir", d], { encoding: "utf8" });
    assert.match(out3, /"total": 31/);
    assert.match(out3, /"passed": 31/);
    assert.match(out3, /"failed": 0/);
    assert.match(out3, /"pass_rate": 100/);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("rbac-replay CLI: 默认留档到 ~/.facet/rbac/（replay-latest + replay-history）", () => {
  const home = mkdtempSync(join(tmpdir(), "rbac-replay-home-"));
  try {
    const env = { ...process.env, HOME: home };
    const built = execFileSync(process.execPath, [SCRIPT, "build"], { encoding: "utf8", env });
    assert.match(built, /RBAC replay corpus: 31 cases/);
    const out = execFileSync(process.execPath, [SCRIPT, "run"], { encoding: "utf8", env });
    assert.match(out, /RBAC_REPLAY_OK 31\/31 passed \(100%\)/);
    const dir = join(home, ".facet", "rbac");
    assert.ok(existsSync(join(dir, "replay-corpus.json")));
    assert.ok(existsSync(join(dir, "replay-latest.json")));
    assert.ok(existsSync(join(dir, "replay-history.jsonl")));
    const latest = JSON.parse(readFileSync(join(dir, "replay-latest.json"), "utf8"));
    assert.equal(latest.passed, 31);
    assert.equal(latest.failed, 0);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("rbac-replay CLI: 冻结期望被打破（规则层退化）时重放失败并 exit 1", () => {
  const d = mkdtempSync(join(tmpdir(), "rbac-replay-fail-"));
  try {
    execFileSync(process.execPath, [SCRIPT, "build", "--dir", d], { encoding: "utf8" });
    const file = join(d, "replay-corpus.json");
    const corpus = JSON.parse(readFileSync(file, "utf8"));
    const target = corpus.cases.find((c) => c.id === "explicit-allow");
    assert.ok(target, "语料必须含 explicit-allow");
    // 模拟规则层回归：冻结期望仍是 allow，实际裁决变成 deny。
    target.expected = { ...target.expected, decision: false, verdict: "deny" };
    writeFileSync(file, JSON.stringify(corpus, null, 2));
    const r = spawnSync(process.execPath, [SCRIPT, "run", "--dir", d], { encoding: "utf8" });
    assert.equal(r.status, 1, `规则退化必须 exit 1\nstdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
    assert.match(r.stdout, /RBAC_REPLAY_FAIL 30\/31 passed/);
    assert.match(r.stderr, /FAIL explicit-allow/);
    const latest = JSON.parse(readFileSync(join(d, "replay-latest.json"), "utf8"));
    assert.equal(latest.failed, 1);
    assert.equal(latest.passed, 30);
    assert.equal(latest.results.find((x) => x.id === "explicit-allow").ok, false);
    const st = spawnSync(process.execPath, [SCRIPT, "status", "--dir", d], { encoding: "utf8" });
    assert.equal(st.status, 1);
    assert.match(st.stdout, /explicit-allow/);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});