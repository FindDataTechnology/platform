// RBAC 规则层离线重放（P2）：语料必须全绿，且 CLI build/run/status 可复跑。
import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCorpus, runCorpus } from "../scripts/rbac-replay.mjs";

test("rbac-replay: 冻结语料 31 条全部命中期望（纯函数，无 DB）", () => {
  const corpus = buildCorpus();
  assert.equal(corpus.schema, "rbac-replay/v1");
  assert.ok(corpus.cases.length >= 30);
  const summary = runCorpus(corpus);
  assert.equal(summary.failed, 0, JSON.stringify(summary.results.filter((r) => !r.ok), null, 2));
  assert.equal(summary.total, corpus.cases.length);
  assert.equal(summary.pass_rate, 100);
});

test("rbac-replay CLI: build → run → status 写最新结果与历史", () => {
  const d = mkdtempSync(join(tmpdir(), "rbac-replay-"));
  try {
    const script = join(import.meta.dirname, "..", "scripts", "rbac-replay.mjs");
    const out1 = execFileSync(process.execPath, [script, "build", "--dir", d], { encoding: "utf8" });
    assert.match(out1, /RBAC replay corpus: \d+ cases/);
    const out2 = execFileSync(process.execPath, [script, "run", "--dir", d], { encoding: "utf8" });
    assert.match(out2, /RBAC_REPLAY_OK \d+\/\d+ passed \(100%\)/);
    const latest = JSON.parse(readFileSync(join(d, "replay-latest.json"), "utf8"));
    assert.equal(latest.failed, 0);
    assert.equal(latest.passed, latest.total);
    const out3 = execFileSync(process.execPath, [script, "status", "--dir", d], { encoding: "utf8" });
    assert.match(out3, /"pass_rate": 100/);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});