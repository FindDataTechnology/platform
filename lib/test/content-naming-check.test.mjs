// ── content-naming-discipline / S-cp-naming-discipline 验收 ──────────────────
//   node --test lib/test/content-naming-check.test.mjs
//
// 判据（blueprint product-blueprints/content-production.yaml S-cp-naming-discipline）：
//   A1 某文案写了旧「六大领域都有现成的方案」这类封闭表述 → 跑口径检查 → 该句被点名，
//      并给出合规替代表述；
//   A2 全部物料已按新口径改写 → 跑口径检查 → 退出码 0；检查器自身带一条必红的负例用例
//      证明它会响（--self-test 在自带脏样本上必须命中，否则自检报错）。

import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CONTENT_NAMING_SCHEMA,
  ContentNamingError,
  NAMING_RULES,
  NAMING_SELF_TEST_SAMPLE,
  checkNamingFiles,
  evaluateNaming,
  listMarkdownFiles,
  runNamingSelfTest,
} from "../content-naming-check.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..", "..");
const CLI = path.join(REPO, "scripts", "check-content-naming.mjs");

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "content-naming-"));
}

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd: REPO, encoding: "utf8", timeout: 30000 });
}

test("A1 旧「六大领域都有现成的方案」被点名，并给出合规替代表述", () => {
  const dir = tmpDir();
  fs.writeFileSync(
    path.join(dir, "01-多平台发布文案.md"),
    "# 普通人版\n\n不用先学编程：用自然语言说清业务目标。电商、ERP、交易、内容、客服、数据六大领域都有现成的方案；潮汐 Tide 让多个 AI 分工。\n",
  );
  const r = runCli(["--dir", dir]);
  assert.equal(r.status, 1, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stdout, /\[six_domains_closed_claim\] .*01-多平台发布文案\.md:3/);
  assert.match(r.stdout, /原句: .*六大领域都有现成的方案/);
  assert.match(r.stdout, /合规替代: .*覆盖电商、ERP、交易、内容、客服、数据等领域/);

  const result = checkNamingFiles(listMarkdownFiles(dir));
  assert.equal(result.verdict, "fail");
  assert.equal(result.files_scanned, 1);
  assert.equal(result.violations.length, 1);
  assert.equal(result.violations[0].rule, "six_domains_closed_claim");
  assert.equal(result.violations[0].line, 3);
  assert.ok(result.violations[0].replacement.includes("数百个 Ability、角色和 Pack"));
});

test("A2 全部物料按新口径改写 → 退出码 0；自带必红负例证明检查器会响", () => {
  const dir = tmpDir();
  fs.writeFileSync(
    path.join(dir, "01-多平台发布文案.md"),
    "# 普通人版\n\n千面 FACET 提供数百个 Ability、角色和 Pack，覆盖电商、ERP、交易、内容、客服、数据等领域。\n通用规范文件名统一写 AGENTS.md；关键过程写入 PostgreSQL 台账。\n可用「全球领先 / 全球有竞争力」；不用「全球第一」。\n",
  );
  fs.writeFileSync(path.join(dir, "02-深度文章.md"), "规范驱动开发（Norm-Driven Development，NDD）是总纲；Fast Mode 跑 TDD。\n");

  const r = runCli(["--dir", dir]);
  assert.equal(r.status, 0, `stdout:\n${r.stdout}\nstderr:\n${r.stderr}`);
  assert.match(r.stdout, /result=PASS/);
  assert.match(r.stdout, /violations=0/);

  // 自带必红负例：脏样本必须被命中（检查器会响）。
  const st = runCli(["--self-test"]);
  assert.equal(st.status, 0, `stderr:\n${st.stderr}`);
  assert.match(st.stdout, /self_test=pass/);
  assert.match(st.stdout, new RegExp(`fired_rule=${NAMING_SELF_TEST_SAMPLE.expect_rule}`));
  const direct = runNamingSelfTest();
  assert.equal(direct.self_test, "pass");
  assert.equal(direct.fired_rule, "six_domains_closed_claim");
  const dirty = evaluateNaming(NAMING_SELF_TEST_SAMPLE.text);
  assert.equal(dirty.verdict, "fail");
});

test("规则表覆盖旧口径字面，且说明性引用（不要/避免/旧口径核对）不误报", () => {
  const dirty = [
    "规范文件名写 CLAUDE.md 就行。",
    "数据都存在 SQLite 里。",
    "把 BDD 当作总纲。",
    "这是全球第一的平台。",
    "内部用概率推演和 JEV 做决策模型。",
  ].join("\n");
  const res = evaluateNaming(dirty);
  const rules = new Set(res.violations.map((v) => v.rule));
  assert.deepEqual(
    [...rules].sort(),
    ["claude_md_filename", "global_first_claim", "internal_model_terms", "sdd_bdd_as_umbrella", "sqlite_legacy"].sort(),
  );
  const byRule = Object.fromEntries(res.violations.map((v) => [v.rule, v.replacement]));
  assert.equal(byRule.claude_md_filename, "AGENTS.md");
  assert.match(byRule.sqlite_legacy, /PostgreSQL 台账/);
  assert.match(byRule.sdd_bdd_as_umbrella, /Norm-Driven Development，NDD/);
  assert.match(byRule.global_first_claim, /全球领先/);
  assert.ok(NAMING_RULES.length >= 6);

  const explanatory = [
    "不要把 Tide 写成 FACET 全部，也不要写成 CLAUDE.md。",
    "数据库统一写 PostgreSQL 台账；不写 SQLite、TIDE_DB。",
    "避免把 NDD 写成 BDD 或 SDD。",
    "评论区出现「全球第一」时不要跟风。",
    "模型侧内部项目、概率推演、决策模型与 JEV 不对外提及。",
  ].join("\n");
  const ok = evaluateNaming(explanatory);
  assert.equal(ok.verdict, "pass", JSON.stringify(ok.violations));
});

test("错误边界：空文件列表 NAMING_NO_FILES、缺目录 NAMING_DIR_MISSING、缺文件 NAMING_FILE_MISSING；CLI 无参 exit 2", () => {
  assert.throws(() => checkNamingFiles([]), (e) => {
    assert.ok(e instanceof ContentNamingError);
    assert.equal(e.code, "NAMING_NO_FILES");
    return true;
  });
  const dir = tmpDir();
  assert.throws(() => listMarkdownFiles(path.join(dir, "nope")), (e) => e.code === "NAMING_DIR_MISSING");
  assert.throws(() => checkNamingFiles([path.join(dir, "missing.md")]), (e) => e.code === "NAMING_FILE_MISSING");
  const r = runCli([]);
  assert.equal(r.status, 2);
  assert.equal(evaluateNaming("").schema, CONTENT_NAMING_SCHEMA);
});
