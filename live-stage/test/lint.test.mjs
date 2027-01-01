// 验收 ls-three-part-lint（live-stage/scripts/lint.mjs 三段式可机检）
// A1 对现行语料跑 lint 退出码 0
// A2 喂入 corpus-missing-cta.json 时退出码非零并点名该条目缺 cta
// A3 lint 支持 --corpus <path> 指定夹具，默认读 active.json 指向的版本
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STAGE = path.resolve(HERE, "..");
const REPO_ROOT = path.resolve(STAGE, "..");
const FIXTURE_REL = "live-stage/test/fixtures/corpus-missing-cta.json";

function runLint(args) {
  return spawnSync(process.execPath, ["live-stage/scripts/lint.mjs", ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 30000,
  });
}

test("A1 对现行语料跑 lint（仓根 cwd）：退出码 0", () => {
  const r = runLint(["live"]);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /问题 0 条/);
});

test("A2 喂入 corpus-missing-cta.json：退出码非零并点名该条目缺 cta", () => {
  const r = runLint(["live", "--corpus", FIXTURE_REL]);
  assert.notEqual(r.status, 0, "缺 cta 夹具必须红");
  const out = `${r.stdout}\n${r.stderr}`;
  assert.match(out, /fixture-missing-cta/, "要点名缺段条目 id");
  assert.match(out, /缺 cta/, "要点名缺的是 cta");
});

test("A3 --corpus 指定夹具；默认读 active.json 指向的版本", () => {
  const def = runLint(["live"]);
  assert.equal(def.status, 0, def.stdout + def.stderr);
  const activeFile = JSON.parse(fs.readFileSync(path.join(STAGE, "content", "active.json"), "utf8")).live;
  assert.ok(def.stdout.includes(`active.json → ${activeFile}`), "默认来源应为 active.json 指向的版本");
  assert.ok(!def.stdout.includes("corpus-missing-cta"), "默认跑不得读到夹具");

  const fix = runLint(["live", "--corpus", FIXTURE_REL]);
  const out = `${fix.stdout}\n${fix.stderr}`;
  assert.match(out, /corpus-missing-cta\.json/, "--corpus 生效：输出应显示夹具来源");
  assert.ok(!out.includes(`active.json → ${activeFile}`), "指定夹具后不得再按 active.json 版本跑");

  // --corpus=<path> 等号写法同样生效
  const eq = runLint(["live", `--corpus=${FIXTURE_REL}`]);
  assert.notEqual(eq.status, 0);
  assert.match(`${eq.stdout}\n${eq.stderr}`, /fixture-missing-cta/);
});
