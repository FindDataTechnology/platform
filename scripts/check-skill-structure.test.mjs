#!/usr/bin/env node
// 单元测试：只调闸自己的判定函数（不抄第二份规则）。
// 覆盖七条规则的正/负例、三态退出码、BASELINE_GREW / BASELINE_STALE、REFERENCE_UNDERFIT、
// 以及一条真实负例（当期 tide-status 必须报出四条）与一条真实存量对账（白名单 == 真实红）。
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir, homedir } from "node:os";
import path from "node:path";

import {
  judgeSkillStructure,
  countStateBranches,
  countExecutableBranches,
  danglingReferences,
  splitLines,
  evaluateAgainstBaseline,
  runGate,
  parseArgs,
  REPO_ROOT,
  CODES,
} from "./check-skill-structure.mjs";

const SCRIPT = path.join(REPO_ROOT, "scripts", "check-skill-structure.mjs");

// ── fixture：六条齐备的样板技能（分块拼装，负例按块删）──────────────────────
const HEAD = [
  "---",
  "name: demo-skill",
  "description: 六条骨架齐备的样板技能（测试 fixture，不是真实技能）",
  "---",
  "",
  "# 演示（demo-skill）",
  "",
];
const SELFCHECK = [
  "> **第 0 步：入口自检**：`tide status --json` 只读探测；`root: null` 是合法回答，不要创建 root。",
  "",
];
const INPUT = [
  "**Input**：可选传一个 change 名；缺省时从会话上下文推断；多个候选有歧义时必须提示用户选。",
  "",
];
const STATES = [
  "## Handle states",
  "- **If `state: \"blocked\"`:** 报缺失项并暂停；`tide ask <id> \"缺什么\"` 问清再动。",
  "- **If `state: \"all_done\"`:** 报告全完成，建议归档。",
  "",
];
const OUTPUT = [
  "## Output On Success",
  "```markdown",
  "## 完成：<change-name>",
  "- 改了哪些文件",
  "```",
  "",
];
const GUARD = ["## Guardrails", "- 不合并 main。", "- 不跑全量测试。", ""];
const ENTRY = [
  "## 入口分型",
  "- 模糊进入（vague）：先澄清再动手。",
  "- 明确点名（explicit）：直接按名字执行。",
  "",
];

function compose(blocks) {
  return blocks.flat().join("\n");
}
function fullFixture(omit = []) {
  const all = [
    ["HEAD", HEAD],
    ["SELFCHECK", SELFCHECK],
    ["INPUT", INPUT],
    ["STATES", STATES],
    ["OUTPUT", OUTPUT],
    ["GUARD", GUARD],
    ["ENTRY", ENTRY],
  ];
  return compose(all.filter(([name]) => !omit.includes(name)).map(([, lines]) => lines));
}

// ── 七条规则：正例 ──────────────────────────────────────────────────────────
test("六条齐备的样板 → 无 finding", () => {
  const verdict = judgeSkillStructure(fullFixture());
  assert.deepEqual(verdict.codes, []);
  assert.deepEqual(verdict.reasons, {});
});

// ── 六条骨架：逐条负例（删掉哪块就只报哪条；第七条见下方 REFERENCE_DANGLING 用例）────────────────────────────────
const NEGATIVES = [
  ["SELFCHECK", "ENTRY_SELFCHECK"],
  ["INPUT", "INPUT_CONTRACT"],
  ["STATES", "HANDLE_STATES"],
  ["OUTPUT", "OUTPUT_CONTRACT"],
  ["GUARD", "GUARDRAILS"],
  ["ENTRY", "ENTRY_TYPES"],
];

for (const [block, code] of NEGATIVES) {
  test(`删掉 ${block} 只报 ${code}`, () => {
    const verdict = judgeSkillStructure(fullFixture([block]));
    assert.deepEqual(verdict.codes, [code]);
    assert.ok(verdict.reasons[code].length > 0);
  });
}

// ── 校准决定都要有测试钉住 ─────────────────────────────────────────────────
test("失败清单散文不算 state→动作分支（tide-status 的误命中形态）", () => {
  const md = compose([
    HEAD,
    SELFCHECK,
    INPUT,
    ["## 失败了怎么办", "- `no task <id>`：用 `tide list --all` 找真实 taskId。", "- 什么都显示不出来：核对 `--wave`。", ""],
    OUTPUT,
    GUARD,
    ENTRY,
  ]);
  assert.equal(countStateBranches(splitLines(md)), 0);
  assert.deepEqual(judgeSkillStructure(md).codes, ["HANDLE_STATES"]);
});

test("「真实输出」示例块不算输出契约（只是样板，不是完成后要报什么）", () => {
  const md = compose([
    HEAD,
    SELFCHECK,
    INPUT,
    STATES,
    ["## 真实输出（本机实跑）", "```text", "$ tide status", "facet-components  ready=1/1", "```", ""],
    GUARD,
    ENTRY,
  ]);
  assert.deepEqual(judgeSkillStructure(md).codes, ["OUTPUT_CONTRACT"]);
});

test("收尾验证回环可以替代显式输出块（openspec apply 的形态）", () => {
  const md = compose([
    HEAD,
    SELFCHECK,
    INPUT,
    STATES,
    ["6. 每做完一条任务，rerun 一次 instructions 并确认 progress 变了。", ""],
    GUARD,
    ENTRY,
  ]);
  assert.deepEqual(judgeSkillStructure(md).codes, []);
});

test("两行以上的 If 分支才算状态分支；只有一条仍报 HANDLE_STATES", () => {
  const md = compose([
    HEAD,
    SELFCHECK,
    INPUT,
    ["## Handle states", "- **If `state: \"blocked\"`:** 暂停。", ""],
    OUTPUT,
    GUARD,
    ENTRY,
  ]);
  assert.deepEqual(judgeSkillStructure(md).codes, ["HANDLE_STATES"]);
});

test("状态分支的动作部分全是散文 → 仍报 HANDLE_STATES（不能只靠 If 关键词过闸）", () => {
  const md = compose([
    HEAD,
    SELFCHECK,
    INPUT,
    ["## Handle states", "- **If blocked:** 先停一停，看看情况。", "- **If all_done:** 总结一下就好。", ""],
    OUTPUT,
    GUARD,
    ENTRY,
  ]);
  const lines = splitLines(md);
  assert.equal(countStateBranches(lines), 2, "关键词层面仍有两条分支");
  assert.equal(countExecutableBranches(lines), 0, "但动作部分没有一条落到可执行动作");
  const verdict = judgeSkillStructure(md);
  assert.deepEqual(verdict.codes, ["HANDLE_STATES"]);
  assert.match(verdict.reasons.HANDLE_STATES, /可执行/);
});

test("可执行动作认反引号命令 / exit N / 大写错误码，不要求非粗体分支", () => {
  const md = compose([
    HEAD,
    SELFCHECK,
    INPUT,
    ["## Handle states", "- If blocked: 跑 `tide list --all` 找真 id。", "- If all_done: 汇报并归档。", ""],
    OUTPUT,
    GUARD,
    ENTRY,
  ]);
  assert.equal(countExecutableBranches(splitLines(md)), 1);
  assert.deepEqual(judgeSkillStructure(md).codes, []);
  const exitForm = compose([
    HEAD,
    SELFCHECK,
    INPUT,
    ["## Handle states", "- **If exit 0:** 全绿，报波次。", "- **If exit 2:** 修参数再派。", ""],
    OUTPUT,
    GUARD,
    ENTRY,
  ]);
  assert.equal(countExecutableBranches(splitLines(exitForm)), 2, "exit N 也算可执行信号");
  assert.deepEqual(judgeSkillStructure(exitForm).codes, []);
});

test("REFERENCE_DANGLING：正文提到不存在的 references 文件 → 报红；文件补上后转绿", () => {
  const dir = tempDir();
  const skillDir = writeSkill(dir, "alpha", `${fullFixture()}\n细节读 \`references/alpha-internals.md\`。\n`);
  const md = readFileSync(path.join(skillDir, "SKILL.md"), "utf8");
  const missing = judgeSkillStructure(md, { skillDir, repoRoot: dir });
  assert.deepEqual(missing.codes, ["REFERENCE_DANGLING"]);
  assert.match(missing.reasons.REFERENCE_DANGLING, /references\/alpha-internals\.md/);
  assert.deepEqual(danglingReferences(splitLines(md), { skillDir, repoRoot: dir }), ["references/alpha-internals.md"]);

  mkdirSync(path.join(skillDir, "references"), { recursive: true });
  writeFileSync(path.join(skillDir, "references", "alpha-internals.md"), "# ok\n");
  assert.deepEqual(judgeSkillStructure(md, { skillDir, repoRoot: dir }).codes, []);
});

test("REFERENCE_DANGLING：跨技能相对路径 ../<skill>/references/<x>.md 跟着技能目录解析", () => {
  const dir = tempDir();
  const otherDir = writeSkill(dir, "beta", fullFixture());
  mkdirSync(path.join(otherDir, "references"), { recursive: true });
  writeFileSync(path.join(otherDir, "references", "beta-internals.md"), "# ok\n");
  const okMd = `${fullFixture()}\n矩阵读 \`../beta/references/beta-internals.md\`。\n`;
  const okSkill = writeSkill(dir, "alpha", okMd);
  const md = readFileSync(path.join(okSkill, "SKILL.md"), "utf8");
  assert.deepEqual(judgeSkillStructure(md, { skillDir: okSkill, repoRoot: dir }).codes, []);
  const badMd = `${fullFixture()}\n矩阵读 \`../beta/references/nope.md\`。\n`;
  writeFileSync(path.join(okSkill, "SKILL.md"), badMd);
  assert.deepEqual(judgeSkillStructure(badMd, { skillDir: okSkill, repoRoot: dir }).codes, ["REFERENCE_DANGLING"]);
});

test("REFERENCE_DANGLING：没有 ctx（判不出技能目录）时不报红；代码块里的提及不算", () => {
  const md = `${fullFixture()}\n细节读 \`references/nope.md\`。\n`;
  assert.deepEqual(judgeSkillStructure(md).codes, [], "无 ctx 判不出发言权，不报红");
  const dir = tempDir();
  const fenced = `${fullFixture()}\n\`\`\`md\n见 references/example-placeholder.md\n\`\`\`\n`;
  const skillDir = writeSkill(dir, "alpha", fenced);
  assert.deepEqual(judgeSkillStructure(fenced, { skillDir, repoRoot: dir }).codes, []);
});

test("入口分型必须同时有模糊与明确两条", () => {
  const md = compose([HEAD, SELFCHECK, INPUT, STATES, OUTPUT, GUARD, ["## 入口", "- 模糊进入（vague）：先澄清。", ""]]);
  assert.deepEqual(judgeSkillStructure(md).codes, ["ENTRY_TYPES"]);
});

// ── 真实负例：当期 tide-explore ─────────────────────────────────────────────
// 2026-12-15: 原 fixture 是 tide-status——1.2 把它改写绿后负例失效（正确的失效：
// 判据对象变了）。换 tide-explore：它由 tide-skill-suite 在闸上线前交付，六条里
// 缺五条（非 ENTRY_SELFCHECK），是当前真实的存量负例。
// ── 真实负例：冻结的历史样本 ────────────────────────────────────────────────
// 2026-12-15: 负例两次轮换——tide-status 被 1.2 改绿、tide-explore 被 2.2 改绿，
// 「当前真实存量」不再有红可当负例（这本身是 goal 达成的信号）。冻结 2.2 改写前
// 的 explore 原件为 fixture：它是真实产出（非手写合成），形态与改写前完全一致。
test("真实负例：pre-rewrite explore 样本必须报出五条", () => {
  const file = path.join(REPO_ROOT, "scripts", "fixtures", "skill-structure", "pre-rewrite-explore.md");
  assert.ok(existsSync(file), `missing fixture ${file}`);
  const { codes } = judgeSkillStructure(readFileSync(file, "utf8"));
  for (const code of ["INPUT_CONTRACT", "HANDLE_STATES", "OUTPUT_CONTRACT", "GUARDRAILS", "ENTRY_TYPES"]) {
    assert.ok(codes.includes(code), `pre-rewrite explore should report ${code}; got ${codes.join(",")}`);
  }
});

// ── 真实存量对账：白名单 == 真实红（不虚报不掩盖）──────────────────────────
test("真实存量：两 pack 的红数 == 白名单条目数，且无白名单外新红", () => {
  const { rc, report } = runGate({
    packs: ["packs/tide-guide", "packs/facet-guide"],
    only: [],
    json: true,
    strict: false,
    dryRun: false,
    referenceDir: null,
    referenceMatch: null,
    baseline: path.join(REPO_ROOT, "scripts", "skill-structure-baseline.json"),
  });
  assert.equal(report.baseline.exists, true);
  assert.equal(report.summary.unlisted, 0, "白名单外不得有红");
  assert.equal(report.summary.stale, 0, "白名单不得虚报已消的债");
  assert.equal(report.baseline.inScope.entries, report.summary.debtFiles);
  assert.equal(report.baseline.inScope.codes, report.summary.findings);
  assert.equal(report.baseline.grew, false);
  assert.equal(rc, 0);
});

// ── CLI：三态退出码 + ratchet 负例 ─────────────────────────────────────────
function runCli(args, options = {}) {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT, ...args], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      ...options,
    });
    return { status: 0, stdout, stderr: "" };
  } catch (error) {
    return { status: error.status ?? 1, stdout: error.stdout ?? "", stderr: error.stderr ?? "" };
  }
}

function tempDir() {
  return mkdtempSync(path.join(tmpdir(), "skill-structure-"));
}

function writeSkill(dir, name, markdown) {
  const skillDir = path.join(dir, "skills", name);
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(path.join(skillDir, "SKILL.md"), markdown);
  return skillDir;
}

// 参照系目录形态：<dir>/<skill>/SKILL.md（直接挂在目录下，不是 pack 的 skills/ 层）。
function writeRefSkill(dir, name, markdown) {
  const skillDir = path.join(dir, name);
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(path.join(skillDir, "SKILL.md"), markdown);
  return skillDir;
}

function writeBaseline(file, entries, maxEntries, maxCodes) {
  writeFileSync(
    file,
    `${JSON.stringify({ schema: "tide-skill-structure-baseline/v1", ratchet: { maxEntries, maxCodes }, entries }, null, 2)}\n`,
  );
}

// 临时 pack 在仓外：toRepoPath() 对仓外文件原样返回绝对路径，白名单键就用它。
function toRel(dir, name) {
  return path.join(dir, "skills", name, "SKILL.md");
}

test("CLI rc=0：全绿 pack + 空白名单", () => {
  const dir = tempDir();
  writeSkill(dir, "alpha", fullFixture());
  const baseline = path.join(dir, "baseline.json");
  writeBaseline(baseline, {}, 0, 0);
  const { status, stdout } = runCli(["--pack", dir, "--baseline", baseline]);
  assert.equal(status, 0);
  assert.match(stdout, /✓ demo-skill/);
  assert.match(stdout, /rc=0/);
});

test("CLI rc=1：悬空 references 被点名（file + REFERENCE_DANGLING），补文件后转绿", () => {
  const dir = tempDir();
  const skillDir = writeSkill(dir, "alpha", `${fullFixture()}\n细节读 \`references/alpha-internals.md\`。\n`);
  const baseline = path.join(dir, "baseline.json");
  writeBaseline(baseline, {}, 0, 0);
  const { status, stdout } = runCli(["--pack", dir, "--baseline", baseline]);
  assert.equal(status, 1);
  assert.match(stdout, /REFERENCE_DANGLING/);
  assert.match(stdout, /references\/alpha-internals\.md/);
  mkdirSync(path.join(skillDir, "references"), { recursive: true });
  writeFileSync(path.join(skillDir, "references", "alpha-internals.md"), "# ok\n");
  assert.equal(runCli(["--pack", dir, "--baseline", baseline]).status, 0);
});

test("CLI rc=1：白名单外的红被逐条点名（file + code）", () => {
  const dir = tempDir();
  writeSkill(dir, "alpha", fullFixture(["GUARD"]));
  const baseline = path.join(dir, "baseline.json");
  writeBaseline(baseline, {}, 0, 0);
  const { status, stdout } = runCli(["--pack", dir, "--baseline", baseline]);
  assert.equal(status, 1);
  assert.match(stdout, /alpha\/SKILL\.md — GUARDRAILS/);
  assert.match(stdout, /UNLISTED_DEBT/);
});

test("CLI rc=2：pack 不存在", () => {
  const { status, stderr } = runCli(["--pack", path.join(tempDir(), "nope")]);
  assert.equal(status, 2);
  assert.match(stderr, /not found/);
});

test("CLI rc=2：目录里没有 SKILL.md", () => {
  const dir = tempDir();
  mkdirSync(path.join(dir, "skills"), { recursive: true });
  const { status, stderr } = runCli(["--pack", dir]);
  assert.equal(status, 2);
  assert.match(stderr, /no SKILL\.md/);
});

test("CLI rc=2：未知参数不猜语义", () => {
  const { status, stderr } = runCli(["--pack", "packs/tide-guide", "--wat"]);
  assert.equal(status, 2);
  assert.match(stderr, /unknown argument/);
});

test("BASELINE_GREW：新债进白名单（条目数超过 genesis 上限）→ rc=1", () => {
  const dir = tempDir();
  writeSkill(dir, "alpha", fullFixture(["GUARD"]));
  const baseline = path.join(dir, "baseline.json");
  // 白名单记着这条红，但 genesis 上限是 0：条目数比上限大 = 新债。
  writeBaseline(baseline, { [toRel(dir, "alpha")]: ["GUARDRAILS"] }, 0, 1);
  const { status, stdout } = runCli(["--pack", dir, "--baseline", baseline]);
  assert.equal(status, 1);
  assert.match(stdout, /BASELINE_GREW/);
});

test("BASELINE_GREW：给已有条目追加 code（代码数超过上限）→ rc=1", () => {
  const dir = tempDir();
  writeSkill(dir, "alpha", fullFixture(["GUARD", "ENTRY"]));
  const baseline = path.join(dir, "baseline.json");
  writeBaseline(baseline, { [toRel(dir, "alpha")]: ["GUARDRAILS", "ENTRY_TYPES"] }, 1, 1);
  const { status, stdout } = runCli(["--pack", dir, "--baseline", baseline]);
  assert.equal(status, 1);
  assert.match(stdout, /BASELINE_GREW/);
});

test("BASELINE_STALE：技能已修好但白名单没删 → rc=1（压白名单数）", () => {
  const dir = tempDir();
  writeSkill(dir, "alpha", fullFixture());
  const baseline = path.join(dir, "baseline.json");
  writeBaseline(baseline, { [toRel(dir, "alpha")]: ["GUARDRAILS"] }, 1, 1);
  const { status, stdout } = runCli(["--pack", dir, "--baseline", baseline]);
  assert.equal(status, 1);
  assert.match(stdout, /BASELINE_STALE/);
});

test("BASELINE_STALE：条目里留着已消的 code → rc=1（白名单不得虚报）", () => {
  const dir = tempDir();
  writeSkill(dir, "alpha", fullFixture(["GUARD"]));
  const baseline = path.join(dir, "baseline.json");
  // 真实只剩 GUARDRAILS，白名单却还记着 ENTRY_TYPES：虚报一条。
  writeBaseline(baseline, { [toRel(dir, "alpha")]: ["GUARDRAILS", "ENTRY_TYPES"] }, 1, 2);
  const { status, stdout } = runCli(["--pack", dir, "--baseline", baseline]);
  assert.equal(status, 1);
  assert.match(stdout, /BASELINE_STALE/);
  assert.match(stdout, /ENTRY_TYPES/);
});

test("默认模式白名单内债不计红；--strict 全红", () => {
  const dir = tempDir();
  writeSkill(dir, "alpha", fullFixture(["GUARD"]));
  const baseline = path.join(dir, "baseline.json");
  writeBaseline(baseline, { [toRel(dir, "alpha")]: ["GUARDRAILS"] }, 1, 1);
  assert.equal(runCli(["--pack", dir, "--baseline", baseline]).status, 0);
  const strict = runCli(["--pack", dir, "--baseline", baseline, "--strict"]);
  assert.equal(strict.status, 1);
  assert.match(strict.stdout, /GUARDRAILS/);
});

test("--json 输出可被脚本消费（rc 与 findings 同源）", () => {
  const dir = tempDir();
  writeSkill(dir, "alpha", fullFixture(["OUTPUT"]));
  const baseline = path.join(dir, "baseline.json");
  writeBaseline(baseline, {}, 0, 0);
  const { status, stdout } = runCli(["--pack", dir, "--baseline", baseline, "--json"]);
  assert.equal(status, 1);
  const report = JSON.parse(stdout);
  assert.equal(report.rc, 1);
  assert.equal(report.summary.debtFiles, 1);
  assert.equal(report.findings.length, 1);
  assert.equal(report.findings[0].code, "OUTPUT_CONTRACT");
  assert.ok(report.findings[0].file.endsWith("skills/alpha/SKILL.md"));
  assert.equal(report.baseline.unlisted.length, 1);
});

test("--only 只判指定技能，不把别的技能算进范围", () => {
  const dir = tempDir();
  writeSkill(dir, "alpha", fullFixture());
  writeSkill(dir, "beta", fullFixture(["GUARD"]));
  const baseline = path.join(dir, "baseline.json");
  writeBaseline(baseline, {}, 0, 0);
  const only = runCli(["--pack", dir, "--baseline", baseline, "--only", "alpha"]);
  assert.equal(only.status, 0);
  const all = runCli(["--pack", dir, "--baseline", baseline]);
  assert.equal(all.status, 1);
});

// 1.2/1.3 的验收形态是 `node scripts/check-skill-structure.mjs --only <skill>`（不带 --pack）。
// 只认显式 --pack 会让这条被承诺的命令 rc=2「判不出」——验收命令写对了却不成立。
test("--only 单独使用：默认判两个 guide pack，而不是 rc=2 判不出", () => {
  const { status, stdout } = runCli(["--only", "tide-status", "--json"]);
  const report = JSON.parse(stdout);
  assert.equal(status, report.rc, "CLI rc 必须与 --json 的 rc 同源");
  assert.equal(report.mode, "packs");
  assert.deepEqual(report.packs, ["packs/tide-guide", "packs/facet-guide"]);
  assert.equal(report.skills.length, 1, "--only 之外不得有技能进范围");
  assert.equal(report.skills[0].name, "tide-status");
});

test("--only 单独使用：点名的技能不存在 → rc=2，不静默绿", () => {
  const { status, stderr } = runCli(["--only", "no-such-skill"]);
  assert.equal(status, 2);
  assert.match(stderr, /no SKILL\.md matched --only no-such-skill/);
});

test("REFERENCE_UNDERFIT：参照系达标不足 80% 时点名（规则过严信号）", () => {
  const dir = tempDir();
  for (const name of ["ref-a", "ref-b", "ref-c", "ref-d", "ref-e"]) {
    writeRefSkill(dir, name, fullFixture(["INPUT", "GUARD"]));
  }
  const { status, stdout } = runCli(["--reference-dir", dir]);
  assert.equal(status, 1);
  assert.match(stdout, /REFERENCE_UNDERFIT/);
});

test("参照系达标 4/5 时不报 UNDERFIT（openspec 参照系的容差）", () => {
  const dir = tempDir();
  for (const name of ["ref-a", "ref-b", "ref-c", "ref-d"]) writeRefSkill(dir, name, fullFixture());
  writeRefSkill(dir, "ref-e", fullFixture(["STATES"]));
  const { status, stdout } = runCli(["--reference-dir", dir]);
  assert.equal(status, 0);
  assert.doesNotMatch(stdout, /REFERENCE_UNDERFIT/);
});

// ── 真实参照系校准（有 openspec 技能时才跑；CI 上没有就跳过）─────────────────
const OPENSPEC_DIR = path.join(homedir(), ".claude", "skills");
const hasOpenspec = existsSync(path.join(OPENSPEC_DIR, "openspec-apply-change", "SKILL.md"));

test("真实参照系：openspec-* 五份达标 >= 4/5（规则不靠改参照系过）", { skip: !hasOpenspec }, () => {
  const { rc: status, report } = runGate({
    packs: [],
    only: [],
    json: true,
    strict: false,
    dryRun: false,
    referenceDir: OPENSPEC_DIR,
    referenceMatch: "openspec-",
    baseline: path.join(REPO_ROOT, "scripts", "skill-structure-baseline.json"),
  });
  assert.ok(report.reference.files >= 5, `expected >=5 openspec skills, got ${report.reference.files}`);
  assert.equal(report.reference.underfit, false);
  assert.equal(status, 0);
});

// ── 纯函数：白名单对账的精确性 ──────────────────────────────────────────────
test("evaluateAgainstBaseline 不把白名单外的红算进条目内", () => {
  const evaluation = evaluateAgainstBaseline({
    findingsByFile: new Map([["a/SKILL.md", ["GUARDRAILS", "ENTRY_TYPES"]]]),
    baseline: { entries: { "a/SKILL.md": ["GUARDRAILS"] }, maxEntries: 1, maxCodes: 2 },
    scannedFiles: new Set(["a/SKILL.md"]),
  });
  assert.deepEqual(evaluation.unlisted, [{ file: "a/SKILL.md", code: "ENTRY_TYPES" }]);
  assert.equal(evaluation.grew, false);
});

test("parseArgs：缺 --pack 值时抛错而不是猜", () => {
  assert.throws(() => parseArgs(["--pack"]), /needs a value/);
});

test("CODES 顺序固定（JSON 消费方按序读）", () => {
  assert.deepEqual(CODES, [
    "ENTRY_SELFCHECK",
    "INPUT_CONTRACT",
    "HANDLE_STATES",
    "OUTPUT_CONTRACT",
    "GUARDRAILS",
    "ENTRY_TYPES",
    "REFERENCE_DANGLING",
  ]);
});
