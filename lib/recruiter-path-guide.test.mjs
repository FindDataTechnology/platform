// lib/recruiter-path-guide.test.mjs —— career us-h-recruiter-choose-path 验收
//
// acc-h-rpath-1：只想发 JD 收简历 → 传统路径（发 JD/筛人/约面）+ 说明不做 ATS
//                 + 顺带给出「若想按判据裁决录用，可立承诺」升级选项。
// acc-h-rpath-2：要求可核的录用依据 → 承诺路径，明示代价：判据与 counterCase、
//                 期限与在险额、录用结论可被第三方复跑。
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  COMMITMENT_COSTS,
  NOT_AN_ATS,
  RecruiterPathError,
  SCHEMA,
  guideRecruiter,
  resolveIntent,
} from "./recruiter-path-guide.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(ROOT, "scripts", "recruiter-path.mjs");

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    timeout: 30_000,
  });
}

test("acc-h-rpath-1 模块：collect-resumes 给传统路径 + 不做 ATS + 可立承诺升级选项", () => {
  const report = guideRecruiter({
    intent: "collect-resumes",
    whatToHire: "平台工程师",
    habit: "传统平台发 JD 收简历",
  });
  assert.equal(report.schema, SCHEMA);
  assert.equal(report.asking, "怎么开始");
  assert.equal(report.recommended, "traditional");
  assert.equal(report.recommendedLabel, "传统平台路径");
  assert.equal(report.primaryPath.id, "traditional");
  assert.deepEqual(
    report.primaryPath.steps.map((s) => s.label),
    ["发 JD", "筛人", "约面"],
  );
  assert.equal(report.primaryPath.keepsCurrentHabit, true);

  assert.equal(report.primaryPath.boundary.isAts, false);
  assert.match(report.primaryPath.boundary.statement, /不做 ATS/);
  for (const item of ["岗位列表轰炸", "简历自动筛人", "面试流程管理"]) {
    assert.ok(report.primaryPath.boundary.statement.includes(item), `边界缺「${item}」`);
  }
  assert.equal(NOT_AN_ATS.isAts, false);

  assert.equal(report.upgradeOption.optional, true);
  assert.equal(report.upgradeOption.pathId, "commitment");
  assert.equal(report.upgradeOption.title, "若想按判据裁决录用，可立承诺");
  assert.deepEqual(report.upgradeOption.costPreview, [
    "要写判据与 counterCase",
    "要给期限与在险额",
    "录用结论可被第三方复跑",
  ]);
  assert.deepEqual(report.costs, []);
  assert.equal(report.guarantees.thirdPartyRerun, false);

  assert.equal(report.context.whatToHire, "平台工程师");
  assert.equal(report.context.habit, "传统平台发 JD 收简历");
  assert.equal(report.context.intent, "collect-resumes");
  assert.match(report.opening, /平台工程师/);
  assert.match(report.opening, /传统路径/);
  assert.equal(report.coexist.canUseBoth, true);
});

test("acc-h-rpath-2 模块：verifiable-hiring 走承诺路径并逐条明示代价", () => {
  const report = guideRecruiter({
    intent: "verifiable-hiring",
    whatToHire: "后端工程师",
    habit: "平台收简历",
  });
  assert.equal(report.recommended, "commitment");
  assert.equal(report.recommendedLabel, "可裁承诺路径");
  assert.equal(report.primaryPath.id, "commitment");
  assert.deepEqual(
    report.primaryPath.steps.map((s) => s.label),
    ["立可裁承诺", "收竞价与试作", "按判据裁决"],
  );

  assert.equal(report.costs.length, 3);
  assert.equal(report.costs, COMMITMENT_COSTS);
  for (const cost of report.costs) assert.equal(cost.required, true);
  const costText = report.costs.map((c) => `${c.label} ${c.detail}`).join("\n");
  assert.match(costText, /判据/);
  assert.match(costText, /counterCase/);
  assert.match(costText, /期限/);
  assert.match(costText, /在险额/);
  assert.match(costText, /第三方[^\n]*复跑|复跑[^\n]*第三方/);

  assert.equal(report.guarantees.verifiableHiringBasis, true);
  assert.equal(report.guarantees.thirdPartyRerun, true);
  assert.equal(report.guarantees.criteriaFrozen, true);
  assert.equal(report.upgradeOption, null);
  assert.equal(report.primaryPath.canStillUsePlatform, true);
  assert.match(report.coexist.note, /可继续发 JD 收简历/);
  assert.match(report.opening, /承诺路径/);
});

test("没说的不编造：缺省招什么/习惯方式时留空", () => {
  const report = guideRecruiter({ intent: "collect-resumes" });
  assert.equal(report.context.whatToHire, null);
  assert.equal(report.context.habit, null);
  assert.equal(
    report.opening,
    "你还没说清要招什么与习惯方式。那就继续走传统路径：发 JD → 筛人 → 约面。",
  );
});

test("意图闭集：别名归一，未知/缺失 fail-closed 不猜", () => {
  assert.equal(resolveIntent("collect-resumes").id, "collect-resumes");
  assert.equal(resolveIntent("post-jd").id, "collect-resumes");
  assert.equal(resolveIntent(" 收简历 ").id, "collect-resumes");
  assert.equal(resolveIntent("verifiable-hiring").id, "verifiable-hiring");
  assert.equal(resolveIntent("verifiable_hiring").id, "verifiable-hiring");
  assert.equal(resolveIntent("commitment").id, "verifiable-hiring");

  assert.throws(
    () => resolveIntent("随便招招"),
    (err) => err instanceof RecruiterPathError && err.code === "RECRUITER_PATH_UNKNOWN_INTENT" && err.allowed.length === 2,
  );
  assert.throws(
    () => resolveIntent("   "),
    (err) => err instanceof RecruiterPathError && err.code === "RECRUITER_PATH_INTENT_REQUIRED",
  );
});

test("CLI acc-h-rpath-1：--json 输出传统路径 + 不做 ATS + 升级选项", () => {
  const res = runCli([
    "guide",
    "--intent",
    "collect-resumes",
    "--what",
    "平台工程师",
    "--habit",
    "传统平台发 JD",
    "--json",
  ]);
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(res.stdout);
  assert.equal(report.schema, SCHEMA);
  assert.equal(report.recommended, "traditional");
  assert.deepEqual(
    report.primaryPath.steps.map((s) => s.label),
    ["发 JD", "筛人", "约面"],
  );
  assert.equal(report.primaryPath.boundary.isAts, false);
  assert.match(report.primaryPath.boundary.statement, /本产品不做 ATS/);
  assert.equal(report.upgradeOption.title, "若想按判据裁决录用，可立承诺");
  assert.equal(report.context.whatToHire, "平台工程师");
});

test("CLI acc-h-rpath-2：--json 输出承诺路径并明示三项代价", () => {
  const res = runCli(["guide", "--intent", "verifiable-hiring", "--json"]);
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(res.stdout);
  assert.equal(report.recommended, "commitment");
  const labels = report.costs.map((c) => c.label);
  assert.deepEqual(labels, [
    "要写判据与 counterCase",
    "要给期限与在险额",
    "录用结论可被第三方复跑",
  ]);
  assert.equal(report.guarantees.thirdPartyRerun, true);
});

test("CLI 人读文本与 JSON 同源：关键结论直接可见", () => {
  const trad = runCli(["guide", "--intent", "collect-resumes"]);
  assert.equal(trad.status, 0, trad.stderr);
  for (const phrase of ["发 JD", "筛人", "约面", "本产品不做 ATS", "若想按判据裁决录用，可立承诺"]) {
    assert.ok(trad.stdout.includes(phrase), `传统路径文本缺「${phrase}」`);
  }
  const comm = runCli(["guide", "--intent", "verifiable-hiring"]);
  assert.equal(comm.status, 0, comm.stderr);
  for (const phrase of ["明示代价", "要写判据与 counterCase", "要给期限与在险额", "录用结论可被第三方复跑"]) {
    assert.ok(comm.stdout.includes(phrase), `承诺路径文本缺「${phrase}」`);
  }
});

test("CLI 错误面：缺少/未知意图 exit 2 并输出结构化错误", () => {
  const missing = runCli(["guide", "--json"]);
  assert.equal(missing.status, 2);
  const missingErr = JSON.parse(missing.stderr);
  assert.equal(missingErr.ok, false);
  assert.equal(missingErr.error.code, "RECRUITER_PATH_INTENT_REQUIRED");
  assert.deepEqual(missingErr.error.allowed, ["collect-resumes", "verifiable-hiring"]);

  const unknown = runCli(["guide", "--intent", "whatever", "--json"]);
  assert.equal(unknown.status, 2);
  const unknownErr = JSON.parse(unknown.stderr);
  assert.equal(unknownErr.error.code, "RECRUITER_PATH_UNKNOWN_INTENT");
  assert.deepEqual(unknownErr.error.allowed, ["collect-resumes", "verifiable-hiring"]);

  const badFlag = runCli(["guide", "--intent", "collect-resumes", "--bogus"]);
  assert.equal(badFlag.status, 2);
  assert.equal(JSON.parse(badFlag.stderr).error.code, "USAGE");

  const badCommand = runCli(["start", "--intent", "collect-resumes"]);
  assert.equal(badCommand.status, 2);
  assert.equal(JSON.parse(badCommand.stderr).error.code, "USAGE");
});

test("CLI --out 原子写入 JSON 报告（留证）", (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), "recruiter-path-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const out = path.join(dir, "nested", "guide.json");
  const res = runCli(["guide", "--intent", "verifiable-hiring", "--out", out, "--json"]);
  assert.equal(res.status, 0, res.stderr);
  assert.ok(existsSync(out));
  const fromFile = JSON.parse(readFileSync(out, "utf8"));
  const fromStdout = JSON.parse(res.stdout);
  assert.equal(fromFile.out, path.resolve(out));
  assert.deepEqual(fromFile, fromStdout);
  assert.equal(fromFile.recommended, "commitment");
  assert.equal(fromFile.costs.length, 3);
});