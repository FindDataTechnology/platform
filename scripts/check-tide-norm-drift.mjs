#!/usr/bin/env node
// check-tide-norm-drift — tide 规范注入的四组漂移闸（add-tide-norm-injection 1.1）。
// ① ROLE_AGENTS ↔ pack agents[].id（双向）
// ② 「N 条硬约束」常量 ↔ constraints/*.md 实有文件数（数文件，不钉字面量）
// ③ 声明 tide-norm-carrier 的岗位 ↔ 四岗（implementer/reviewer/verifier/proposer）
// ④ carrier 正文两件事（同一章的两个判据）：a) 词汇正名集 ↔ 根 CONTEXT.md + paas-tide
//    CONTEXT.md 的 Language 节并集；b) `_Avoid_` 反名对拍；c) frontmatter 身份（正文能否被
//    装成同名技能，见 ④f）
// 只读 pack manifest + 本仓已有映射（ROLE_AGENTS），零网络零 token。
// rc 0 = 四组全绿；1 = 至少一组红（逐组点名）；2 = 用法/环境错误（源缺失，不静默绿）。
//
// 用法：
//   node scripts/check-tide-norm-drift.mjs --self-test
//   node scripts/check-tide-norm-drift.mjs --pack <fleet-packs 根或 tide-coding-roles 目录>
//   FLEET_PACKS_ROOT=... node scripts/check-tide-norm-drift.mjs

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const CARRIER_NAME = "tide-norm-carrier";
export const NORM_CARRIER_ROLES = Object.freeze([
  "tide-implementer",
  "tide-reviewer",
  "tide-verifier",
  "tide-proposer",
]);

const brief = (list) =>
  list.length <= 8 ? `[${list.join(", ")}]` : `[${list.slice(0, 8).join(", ")} … +${list.length - 8}]`;

// ── ① role set ↔ pack agents[].id ───────────────────────────────────────────
export function agentIdsFromPack(pack) {
  return (pack.agents ?? []).map((a) => a?.id).filter((id) => typeof id === "string" && id);
}

export function checkRoleSet(roleAgentValues, packAgentIds) {
  const paas = new Set(roleAgentValues);
  const pack = new Set(packAgentIds);
  const inPaasNotPack = [...paas].filter((r) => !pack.has(r));
  const inPackNotPaas = [...pack].filter((r) => !paas.has(r));
  return { inPaasNotPack, inPackNotPaas, ok: !inPaasNotPack.length && !inPackNotPaas.length };
}

// ── ② 「N 条硬约束」常量 ↔ constraints/*.md 实有文件数 ─────────────────────
// 中间允许短修饰（「五条工作区硬约束」），用标点作栅栏防跨句吞词、惰性防止
// 跨过相邻的「…硬约束」短语把下一个数字一起吃掉。
const COUNT_RE = /([一二三四五六七八九十\d]+)\s*条[^，。；、\n]{0,8}?硬约束/g;
// 同一个常量在真实 pack 里还有两种拼法，旧实现一种都不认（`extractNormCounts`
// 对下面两句返回 `[]`）：数字在短语之后「工作区硬约束共 7 条」，以及以 constraints
// 目录计的「以 finddata/constraints/*.md 实有文件为准，现 7 个」。只认前一种时，
// 一处「现 7 个」写成过期数字而「七条」那处恰好还对，闸就是绿的——常量与真实文件
// 已经不一致，却没有任何一组喊。三条正则都必须带边界：后置式若不带，「四条硬约束
// 五条硬约束」会从第一句的「硬约束」上再读出一个 5（把一个常数量成两个）。
const COUNT_POST_RE = /硬约束\s*(?:共|计|现有|现|有)?\s*[（(]?\s*([一二三四五六七八九十\d]+)\s*条(?=[）),，。；\n]|$)/g;
const COUNT_DIR_RE = /constraints[^\n。；]{0,24}?(?:现|共)\s*([一二三四五六七八九十\d]+)\s*个(?=[）),，。；\n]|$)/g;
const CN_DIGITS = Object.freeze({ 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 });

const toCount = (raw) => (/^\d+$/.test(raw) ? Number(raw) : CN_DIGITS[raw]);

/** 三种拼法一起读，按出现位置排序（同一份文本的读数顺序必须稳定，否则夹具不敢钉序列）。 */
export function extractNormCounts(text) {
  const hits = [];
  for (const re of [COUNT_RE, COUNT_POST_RE, COUNT_DIR_RE]) {
    for (const m of String(text).matchAll(re)) {
      const n = toCount(m[1]);
      if (Number.isFinite(n)) hits.push({ at: m.index, n });
    }
  }
  return hits.sort((a, b) => a.at - b.at).map((h) => h.n);
}

export function countConstraintFiles(dir) {
  return readdirSync(dir).filter((f) => f.endsWith(".md")).length;
}

// ② 的扫描范围：只有「声明字段」里的 N 条硬约束才算常量——persona / 技能正文 /
// promptTemplate / 岗位 description。自由文本里的「加了一条可判的 UI 硬约束」是叙述不是
// 常量声明；真实 pack 的 `.notes` 就有一句，被扫就会造出假红（旧实现实测报
// `.notes says 1 条硬约束`，而 pack 与 constraints 都没漂）。假红比漏判更坏：闸一旦喊过
// 狼来了，真漂移也读不动。
const COUNT_SCOPE_FIELD = /(?:^|\.)(persona|promptTemplate|content|description)$/;
const COUNT_SCOPE_EXCLUDED = /(?:^|\.)notes(?:\.|$)/;

export function isCountScopePath(p) {
  return COUNT_SCOPE_FIELD.test(p) && !COUNT_SCOPE_EXCLUDED.test(p);
}

export function scopedCountStrings(strings) {
  return strings.filter((s) => isCountScopePath(s.path));
}

export function checkNormCounts(strings, expected) {
  const findings = [];
  for (const { file, path: where, text } of strings) {
    for (const actual of extractNormCounts(text)) {
      if (actual !== expected) findings.push({ file, path: where, expected, actual });
    }
  }
  return findings;
}

// ── ②b 指针身份：数对了不等于指对了 ────────────────────────────────────────
// 只比条数时，`constraints/subproject-task.md` 改名为 `constraints/subproject-scope.md`
// 而文本不动 = 条数仍是 7、七条指针全断（真实 pack 的 `tide-constraint-reflex` 就逐条写着
// `finddata/constraints/<name>.md`，7 条）。数字对、名字错，判据看不出来。所以声明字段里
// 每个 `constraints/<name>.md` 引用都必须落到实有文件上；通配 `constraints/*.md` 与
// 占位 `constraints/<name>.md` 不是具体指针，不收。
const CONSTRAINT_REF_RE = /constraints\/([\w.-]+\.md)/g;

export function extractConstraintRefs(strings) {
  const refs = [];
  for (const { file, path: where, text } of strings) {
    for (const m of String(text).matchAll(CONSTRAINT_REF_RE)) {
      refs.push({ file, path: where, name: m[1] });
    }
  }
  return refs;
}

export function checkConstraintRefs(refs, dir) {
  const dead = [];
  const seen = new Set();
  for (const ref of refs) {
    const key = `${ref.file}\u0000${ref.path}\u0000${ref.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!existsSync(path.join(dir, ref.name))) dead.push(ref);
  }
  return dead;
}

// ── ③ carrier 注入岗位 ──────────────────────────────────────────────────────
export function carrierRolesFromPack(pack) {
  const roles = new Set();
  for (const a of pack.agents ?? []) {
    if ((a?.resources?.skills ?? []).includes(CARRIER_NAME)) roles.add(a.id);
  }
  return roles;
}

export function checkCarrierRoles(roles) {
  const missing = NORM_CARRIER_ROLES.filter((r) => !roles.has(r));
  const extra = [...roles].filter((r) => !NORM_CARRIER_ROLES.includes(r));
  return { missing, extra, ok: !missing.length && !extra.length };
}

// ── ④ 词汇正名集 ───────────────────────────────────────────────────────────
// spec 要求「每对一行」，而 ≤2_500 字符的预算是硬的（D3）：忠实副本迟早要压成
// `**正名 (Name)** — _Avoid_: 甲、乙` 这种一行一对的形状。只认「粗体独占一行 + 下一行
// `_Avoid_:`」的解析器对这种形状一个都读不出来——副本一字不差也会被判「全部缺失」，
// 即判据在真实数据上恒红。这里按行解析：粗体起头 + 余下为空/仅标点 → 正名条目；
// 余下含 `_Avoid_` 子句 → 正名条目并就地取反名；余下是散文（技术节的指针行，如
// `**AGENTS.md::验证真实性** —— 动作前先证前提`）→ 不是词汇条目，且不承接后续 `_Avoid_`。
const TERM_LINE_RE = /^\*\*([^*]+)\*\*\s*[:：]?\s*(.*)$/;
const AVOID_LINE_RE = /`?_Avoid_`?\s*[:：]\s*(.+)$/;
const ONLY_PUNCT_RE = /^[：:、,，—–\-\s]*$/;

/** `## Language` 节正文：到下一个 H2 为止（源文件后面还有别的 H2，不截会多收）。 */
export function languageSection(text) {
  const lines = String(text).split("\n");
  const start = lines.findIndex((l) => /^##\s+Language\s*$/.test(l));
  if (start < 0) return "";
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^##\s/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join("\n");
}

export function parseLanguageNames(sectionText) {
  return new Set(parseTermEntries(sectionText).keys());
}

export function checkVocabulary(carrierNames, sourceNames) {
  const missing = [...sourceNames].filter((n) => !carrierNames.has(n));
  const extra = [...carrierNames].filter((n) => !sourceNames.has(n));
  return { missing, extra, ok: !missing.length && !extra.length };
}

// ── ④b `_Avoid_` 反名对拍 ──────────────────────────────────────────────────
// 正名集合相同、反名改了一个字，是这条闸最容易漏的漂移：proposal 明写
// 「把一个 `_Avoid_` 改一个字 → 必红」，但只比正名时它恒绿——副本被悄悄改写而闸不响，
// 等于把词表交给运气。这里按「carrier 覆盖了哪个正名，该正名的反名表就得逐项等于源」判：
// 只内联部分正名是设计允许的（design D1「高风险条目内联」），但内联了就必须抄对。

const splitAliases = (raw) =>
  String(raw)
    .split(/[、，,；;]/)
    .map((s) => s.trim())
    .filter(Boolean);

/**
 * 逐行扫词汇节 → Map<正名, 反名[]>。正名与反名同源一次解析：两个函数各扫一遍时，
 * 「名字认得、反名认不得」这类不一致正是漏判的温床。
 * 一行两种合法形状（源文件是前者，≤2_500 字符的 carrier 只能是后者）：
 *   `**正名 (Name)**:` + 后随定义行 + `_Avoid_: 甲、乙`
 *   `**正名 (Name)** — _Avoid_: 甲、乙`
 */
export function parseTermEntries(sectionText) {
  const entries = new Map();
  let current = null;
  for (const raw of String(sectionText).split("\n")) {
    const line = raw.trim();
    const term = TERM_LINE_RE.exec(line);
    if (term) {
      const name = term[1].trim();
      const rest = term[2].trim();
      const inline = AVOID_LINE_RE.exec(rest);
      if (inline) {
        current = name;
        if (!entries.has(name)) entries.set(name, []);
        entries.get(name).push(...splitAliases(inline[1]));
        continue;
      }
      if (rest === "" || ONLY_PUNCT_RE.test(rest)) {
        current = name;
        if (!entries.has(name)) entries.set(name, []);
        continue;
      }
      // 粗体起头但余下是散文：技术节的指针行不是词汇条目，也不承接下一行的 `_Avoid_`
      current = null;
      continue;
    }
    const avoid = AVOID_LINE_RE.exec(line);
    if (avoid && current) entries.get(current).push(...splitAliases(avoid[1]));
  }
  return entries;
}

export function parseAvoidAliases(sectionText) {
  return parseTermEntries(sectionText);
}

// ── ④c carrier 的词汇节 ────────────────────────────────────────────────────
// carrier 正文有两节：词汇节（内联正名/反名）与技术节（指针 + 判据命令）。整篇当词汇扫，
// 技术节里的粗体指针（`**AGENTS.md::验证真实性** —— …`）会被当成「源里没有的正名」而造假红。
// 所以先切出词汇节再判；切不出来（没有该标题）时退回全文，并靠 checkVocabulary 的
// 「全缺失」把它判红，而不是静默绿。
const VOCAB_HEADING_RE = /^(#{1,6})\s+.*(?:词汇|词表|术语|Language)/i;

export function carrierVocabularySection(text) {
  const lines = String(text).split("\n");
  const start = lines.findIndex((l) => VOCAB_HEADING_RE.test(l.trim()));
  if (start < 0) return String(text);
  const level = VOCAB_HEADING_RE.exec(lines[start].trim())[1].length;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i += 1) {
    const h = /^(#{1,6})\s/.exec(lines[i].trim());
    if (h && h[1].length <= level) {
      end = i;
      break;
    }
  }
  return lines.slice(start + 1, end).join("\n");
}

export function checkAvoidAliases(carrierAliases, sourceAliases) {
  const drift = [];
  let covered = 0;
  for (const [name, terms] of carrierAliases) {
    if (!terms.length) continue;
    covered += 1;
    const source = new Set(sourceAliases.get(name) ?? []);
    const mine = new Set(terms);
    const missing = [...source].filter((t) => !mine.has(t));
    const extra = [...mine].filter((t) => !source.has(t));
    if (missing.length || extra.length) drift.push({ name, missing, extra, source: [...source] });
  }
  return { covered, drift, ok: covered > 0 && drift.length === 0 };
}

// ── ④f 载体 frontmatter 身份：正文能不能被装成同名技能 ──────────────────────
// spec 的「技能内联且长度受控」要求 content「以 YAML frontmatter（name/description）开头」；
// pack 对另两件随包技能（`tide-openspec-workflow` 与 operator playbook）用
// `server/tide-topology.js::frontmatterOk` 判的是同一条（"full SKILL.md content (frontmatter
// name+description)"）——只有 carrier 没人判。实测两种漂移四组都读不出来（只报 group 1）：
//   ① 整块 frontmatter 删掉；② `name:` 写成别的名字。
// ② 更坏：`agent-runner/compose.js::withSkillFrontmatter` 明确写「authored frontmatter wins」——
// 有 frontmatter 就原样透传，而落盘目录是 `skills/<skills[] 条目名>/`；于是 SKILL.md 的
// `name:` ≠ 目录名，dsh 的 skill provider 按 frontmatter 索引，装出来的技能对不上号。
// 只判事实、不改包侧正文（改正文是 1.2 的边界）。
const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

/** 只认「以 `---` 开头」的那一块（spec 要求「开头」，闭合 `---` 缺失即没有 frontmatter）。 */
export function parseSkillFrontmatter(text) {
  const body = String(text ?? "").replace(/^\uFEFF/, "");
  const m = FRONTMATTER_RE.exec(body);
  if (!m) return null;
  const fields = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*)\s*:\s*(.*)$/.exec(line.trim());
    if (!kv) continue;
    const value = kv[2]
      .trim()
      .replace(/^"(.*)"$/, "$1")
      .replace(/^'(.*)'$/, "$1")
      .trim();
    if (value) fields[kv[1]] = value;
  }
  return fields;
}

/** carrier 的 frontmatter 必须点名自己：`name` == skills[] 条目名，`description` 非空。 */
export function checkCarrierFrontmatter(skill) {
  const expected = String(skill?.name ?? "");
  const findings = [];
  const fm = parseSkillFrontmatter(skill?.content);
  if (!fm) {
    findings.push({
      code: "no-frontmatter",
      message: "carrier skill body does not start with a closed YAML frontmatter block (--- name/description ---)",
    });
    return { ok: false, findings };
  }
  if (!fm.name) findings.push({ code: "missing-name", message: "carrier frontmatter has no non-empty 'name:' line" });
  else if (fm.name !== expected) {
    findings.push({
      code: "name-mismatch",
      message: `carrier frontmatter name '${fm.name}' ≠ skills[] entry name '${expected}' (materialized SKILL.md would not match its skills/<name>/ directory)`,
    });
  }
  if (!fm.description) {
    findings.push({ code: "missing-description", message: "carrier frontmatter has no non-empty 'description:' line" });
  }
  return { ok: findings.length === 0, findings };
}

// ── manifest 字符串遍历（persona/技能正文/promptTemplate 全在里面） ─────────
export function walkStrings(value, file, prefix = "") {
  const out = [];
  if (typeof value === "string") out.push({ file, path: prefix, text: value });
  else if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) out.push(...walkStrings(value[i], file, `${prefix}[${i}]`));
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) out.push(...walkStrings(v, file, `${prefix}.${k}`));
  }
  return out;
}

// ── self-test：四组各一条负向夹具（unit 车道同一组夹具再跑一遍） ────────────
export function selfTest() {
  // ①
  assert.deepEqual(checkRoleSet(["tide-implementer", "tide-reviewer"], ["tide-implementer", "tide-reviewer"]), {
    inPaasNotPack: [],
    inPackNotPaas: [],
    ok: true,
  });
  assert.deepEqual(checkRoleSet(["tide-implementer", "tide-planner"], ["tide-implementer"]).inPaasNotPack, ["tide-planner"]);
  assert.equal(checkRoleSet(["tide-implementer"], ["tide-implementer", "tide-operator"]).ok, false);

  // ②
  assert.deepEqual(extractNormCounts("四条硬约束 五条硬约束 7 条硬约束 五条工作区硬约束"), [4, 5, 7, 5]);
  // ② 的另外两种真实拼法：数字在短语之后、以 constraints 目录计。
  assert.deepEqual(extractNormCounts("工作区硬约束共 7 条"), [7]);
  assert.deepEqual(extractNormCounts("硬约束（七条）"), [7]);
  assert.deepEqual(extractNormCounts("以 finddata/constraints/*.md 实有文件为准，现 7 个"), [7]);
  assert.deepEqual(extractNormCounts("constraints/ 现 7 个，subproject-task 第五条"), [7]);
  // 后置式必须带边界，否则相邻两个短语会被数成一个（「四条硬约束 五条硬约束」→ 4,5 不是 4,5,5）
  assert.deepEqual(extractNormCounts("四条硬约束 五条硬约束"), [4, 5]);
  // 「第五条」是位置不是条数：「subproject-task 第五条」不产生常量
  assert.deepEqual(extractNormCounts("constraints/ 现 7 个，subproject-task 第五条"), [7]);
  assert.deepEqual(checkNormCounts([{ file: "m.json", path: ".x", text: "五条硬约束" }], 5), []);
  assert.deepEqual(checkNormCounts([{ file: "m.json", path: ".x", text: "五条硬约束" }], 7), [
    { file: "m.json", path: ".x", expected: 7, actual: 5 },
  ]);
  // ②b 指针身份：数对、名字不存在 → 红（只比条数的旧实现过不了这一条）
  {
    const dir = mkdtempSync(path.join(tmpdir(), "norm-drift-refs-"));
    try {
      writeFileSync(path.join(dir, "a.md"), "# a\n");
      const strings = walkStrings({ skills: [{ content: "见 `constraints/a.md` 与 `constraints/*.md`" }] }, "m.json");
      const scoped = scopedCountStrings(strings);
      assert.equal(extractConstraintRefs(scoped).length, 1); // 通配不收
      assert.deepEqual(checkConstraintRefs(extractConstraintRefs(scoped), dir), []);
      rmSync(path.join(dir, "a.md"));
      const dead = checkConstraintRefs(extractConstraintRefs(scoped), dir);
      assert.deepEqual(dead.map((d) => d.name), ["a.md"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  // 判据必须跟随真实文件集体移动，不是钉字面量：临时目录 5 → 6 个 .md，
  // 同一个「五条」先绿后红（钉死 5 的实现过不了这一条）。
  {
    const dir = mkdtempSync(path.join(tmpdir(), "norm-drift-count-"));
    try {
      for (let i = 0; i < 5; i += 1) writeFileSync(path.join(dir, `c${i}.md`), "# c\n");
      writeFileSync(path.join(dir, "ignored.txt"), "x");
      assert.equal(countConstraintFiles(dir), 5);
      assert.deepEqual(checkNormCounts([{ file: "m.json", path: ".x", text: "五条硬约束" }], countConstraintFiles(dir)), []);
      writeFileSync(path.join(dir, "sixth.md"), "# c\n");
      assert.equal(countConstraintFiles(dir), 6);
      assert.equal(checkNormCounts([{ file: "m.json", path: ".x", text: "五条硬约束" }], countConstraintFiles(dir)).length, 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  // ② 的范围：声明字段算常量，变更记录里的叙述不算（真实 pack 的 .notes 有一句
  // 「加了一条可判的 UI 硬约束」，按全字段扫会误判成 1 条硬约束）。
  assert.equal(isCountScopePath(".notes"), false);
  assert.equal(isCountScopePath(".agents[3].persona"), true);
  assert.equal(isCountScopePath(".skills[9].content"), true);
  assert.equal(isCountScopePath(".fleet.members[3].cadence.promptTemplate"), true);
  assert.equal(isCountScopePath(".description"), true);
  {
    const strings = walkStrings(
      { notes: "加了一条可判的 UI 硬约束", agents: [{ persona: "工作区七条硬约束" }] },
      "m.json",
    );
    const out = scopedCountStrings(strings);
    assert.deepEqual(out.map((s) => s.path), [".agents[0].persona"]);
    assert.deepEqual(checkNormCounts(out, 7), []);
    // 同一份文本全字段扫会红（假红），证这条范围判定真的改变了结论。
    assert.equal(checkNormCounts(strings, 7).length, 1);
  }

  // ③
  assert.deepEqual(checkCarrierRoles(new Set(NORM_CARRIER_ROLES)), { missing: [], extra: [], ok: true });
  assert.deepEqual(checkCarrierRoles(new Set(["tide-implementer"])).missing, NORM_CARRIER_ROLES.slice(1));
  assert.deepEqual(checkCarrierRoles(new Set([...NORM_CARRIER_ROLES, "tide-steward"])).extra, ["tide-steward"]);
  // runFull 判的是 .ok 标志本身，所以 .ok 也必须被负例钉住（只钉数组会漏）。
  assert.equal(checkCarrierRoles(new Set(["tide-implementer"])).ok, false);
  assert.equal(checkCarrierRoles(new Set([...NORM_CARRIER_ROLES, "tide-steward"])).ok, false);

  // ④
  assert.deepEqual(checkVocabulary(new Set(["A", "B"]), new Set(["A", "B"])), { missing: [], extra: [], ok: true });
  assert.deepEqual(checkVocabulary(new Set(["A"]), new Set(["A", "B"])).missing, ["B"]);
  assert.deepEqual(checkVocabulary(new Set(["A", "C"]), new Set(["A", "B"])).extra, ["C"]);
  assert.equal(checkVocabulary(new Set(["A"]), new Set(["A", "B"])).ok, false);
  assert.equal(checkVocabulary(new Set(["A", "C"]), new Set(["A", "B"])).ok, false);
  const lang = "## Language\n**正名甲（A）**:\n说明\n_Avoid_: 乙\n\n## 别的\n**不该计入**:\n";
  assert.deepEqual([...parseLanguageNames(languageSection(lang))], ["正名甲（A）"]);

  // ④b 反名：正名一字不动、只改一个 `_Avoid_` 字，必须红。
  const carrierSection = "**集群主人 (Owner)**\n_Avoid_: 用户、管理员、操作员\n**访客 (Visitor)**\n_Avoid_: 用户（泛指）\n";
  const sourceSection = "**集群主人 (Owner)**:\n说明\n_Avoid_: 用户、管理员、操作员\n**访客 (Visitor)**:\n说明\n_Avoid_: 用户（泛指）\n";
  const ok4b = checkAvoidAliases(parseAvoidAliases(carrierSection), parseAvoidAliases(sourceSection));
  assert.equal(ok4b.ok, true);
  assert.equal(ok4b.covered, 2);
  const drifted = checkAvoidAliases(
    parseAvoidAliases(carrierSection.replace("管理员", "管理员员")),
    parseAvoidAliases(sourceSection),
  );
  assert.equal(drifted.ok, false);
  assert.deepEqual(drifted.drift[0].extra, ["管理员员"]);
  assert.deepEqual(drifted.drift[0].missing, ["管理员"]);
  // 自造一个源里没有的反名同样红
  assert.equal(
    checkAvoidAliases(parseAvoidAliases("**访客 (Visitor)**\n_Avoid_: 侧边栏用户\n"), parseAvoidAliases(sourceSection)).ok,
    false,
  );
  // 一条反名都不内联 = 空转绿，不许算通过
  assert.equal(checkAvoidAliases(parseAvoidAliases("**访客 (Visitor)**\n"), parseAvoidAliases(sourceSection)).ok, false);

  // ④d 压缩形状（spec「每对一行」+ ≤2_500 字符预算下的唯一可能形状）：
  // 正名与反名同一行，解析器必须与分行的源形状读出同一个结论。
  const compact = "**集群主人 (Owner)** — _Avoid_: 用户、管理员、操作员\n**访客 (Visitor)**: _Avoid_: 用户（泛指）\n";
  const compactEntries = parseTermEntries(compact);
  assert.deepEqual([...compactEntries.keys()], ["集群主人 (Owner)", "访客 (Visitor)"]);
  assert.deepEqual([...compactEntries.get("集群主人 (Owner)")], ["用户", "管理员", "操作员"]);
  const compactVsSource = checkAvoidAliases(compactEntries, parseAvoidAliases(sourceSection));
  assert.equal(compactVsSource.covered, 2);
  assert.equal(compactVsSource.ok, true);
  // 压缩形状里改一个字同样是漂移（不能因为「解析不到」而恒红或恒绿）
  assert.equal(
    checkAvoidAliases(parseTermEntries(compact.replace("管理员", "管理员员")), parseAvoidAliases(sourceSection)).ok,
    false,
  );

  // ④e 技术节的指针行不是词表：粗体起头但余下是散文 → 不收正名，也不承接下一行 `_Avoid_`
  const withPointers = [
    "## 词汇",
    "**集群主人 (Owner)**",
    "_Avoid_: 用户、管理员、操作员",
    "## 技术规范",
    "**AGENTS.md::验证真实性** —— 动作前先证前提",
    "_Avoid_: 凭印象说「已验证」",
  ].join("\n");
  const vocabOnly = carrierVocabularySection(withPointers);
  assert.deepEqual([...parseTermEntries(vocabOnly).keys()], ["集群主人 (Owner)"]);
  assert.deepEqual([...parseTermEntries(vocabOnly).get("集群主人 (Owner)")], ["用户", "管理员", "操作员"]);
  // 整篇当词汇读时，指针行也不会被当成正名，也不会把 `_Avoid_` 挂到别人名下
  const wholeDoc = parseTermEntries(withPointers);
  assert.deepEqual([...wholeDoc.keys()], ["集群主人 (Owner)"]);
  assert.deepEqual([...wholeDoc.get("集群主人 (Owner)")], ["用户", "管理员", "操作员"]);
  // 没有词汇节标题时退回全文（不静默返回空）
  assert.match(carrierVocabularySection("**甲**\n_Avoid_: 乙\n"), /甲/);
  // 词汇节到下一个同级/更高级标题为止，子标题不截断
  const nested = "## 词汇\n### 品牌\n**甲**\n## 技术\n**乙**\n";
  assert.deepEqual([...parseTermEntries(carrierVocabularySection(nested)).keys()], ["甲"]);

  // ④f 载体 frontmatter 身份：正文能被装成「同名」技能吗。
  // 实测在真实 pack 上删掉整块 frontmatter、或把 `name:` 改成别的名字，四组全绿——
  // 这两条负例就是补上 ④f 的原因（spec「技能内联且长度受控」要求以 frontmatter 开头；
  // compose.js 又原样透传 authored frontmatter，名字错 = SKILL.md 与目录名对不上）。
  assert.deepEqual(parseSkillFrontmatter("---\nname: a\ndescription: b\n---\n\nbody"), {
    name: "a",
    description: "b",
  });
  // 不以 `---` 开头 = 没有（spec 要「开头」）；闭合 `---` 缺失 = 没有
  assert.equal(parseSkillFrontmatter("\n## 词汇\n**甲**\n"), null);
  assert.equal(parseSkillFrontmatter("---\nname: a\ndescription: b\n"), null);
  // 值带引号时去掉引号（YAML 允许），空值不算字段
  assert.deepEqual(parseSkillFrontmatter('---\nname: "a"\ndescription:\n---\n'), { name: "a" });
  const fmOk = `---\nname: ${CARRIER_NAME}\ndescription: 词汇正名受闸副本\n---\n\n## 词汇\n`;
  assert.equal(checkCarrierFrontmatter({ name: CARRIER_NAME, content: fmOk }).ok, true);
  assert.deepEqual(checkCarrierFrontmatter({ name: CARRIER_NAME, content: fmOk }).findings, []);
  const fmCodes = (content) =>
    checkCarrierFrontmatter({ name: CARRIER_NAME, content }).findings.map((f) => f.code);
  assert.deepEqual(fmCodes("## 词汇\n**甲**\n"), ["no-frontmatter"]);
  assert.equal(checkCarrierFrontmatter({ name: CARRIER_NAME, content: "## 词汇\n**甲**\n" }).ok, false);
  // `name:` 写成别的名字 = 装出来的 SKILL.md 与 skills/<条目名>/ 不一致
  assert.deepEqual(fmCodes(`---\nname: ${CARRIER_NAME}X\ndescription: d\n---\n`), ["name-mismatch"]);
  assert.deepEqual(fmCodes(`---\ndescription: d\n---\n`), ["missing-name"]);
  assert.deepEqual(fmCodes(`---\nname: ${CARRIER_NAME}\ndescription:   \n---\n`), ["missing-description"]);
}

// ── 真 pack 四组 ────────────────────────────────────────────────────────────
/** 接受两种根：fleet-packs 根（`<root>/tide/tide-coding-roles/manifest.json`）或 roles 包目录。 */
export function locatePack(dir) {
  const attempts = [
    {
      roles: path.join(dir, "tide", "tide-coding-roles", "manifest.json"),
      fleet: path.join(dir, "tide", "tide-coding-fleet", "manifest.json"),
    },
    {
      roles: path.join(dir, "manifest.json"),
      fleet: path.join(dir, "..", "tide-coding-fleet", "manifest.json"),
    },
  ];
  return attempts.find((a) => existsSync(a.roles)) ?? null;
}

export function defaultConstraintsDir() {
  return process.env.FIND_DATA_ROOT
    ? path.join(process.env.FIND_DATA_ROOT, "constraints")
    : path.resolve(REPO_ROOT, "..", "constraints");
}

export function defaultRootContext() {
  return path.join(process.env.FIND_DATA_ROOT || path.resolve(REPO_ROOT, ".."), "CONTEXT.md");
}

async function runFull(dir) {
  const loc = locatePack(dir);
  if (!loc || !existsSync(loc.roles) || !existsSync(loc.fleet)) {
    console.error(
      `check-tide-norm-drift: pack manifests missing under ${dir} (expected <root>/tide/tide-coding-{roles,fleet}/manifest.json, or a tide-coding-roles dir with a sibling fleet pack)`,
    );
    return 2;
  }
  const constraintsDir = defaultConstraintsDir();
  if (!existsSync(constraintsDir)) {
    console.error(`check-tide-norm-drift: constraints directory missing: ${constraintsDir}`);
    return 2;
  }
  const rootContext = defaultRootContext();
  const paasContext = path.join(REPO_ROOT, "CONTEXT.md");
  for (const f of [rootContext, paasContext]) {
    if (!existsSync(f)) {
      console.error(`check-tide-norm-drift: CONTEXT source missing: ${f}`);
      return 2;
    }
  }

  const { ROLE_AGENTS } = await import("./tide-run-backlog.mjs");
  const roles = JSON.parse(readFileSync(loc.roles, "utf8"));
  const fleet = JSON.parse(readFileSync(loc.fleet, "utf8"));
  const label = (p) => `${path.basename(path.dirname(p))}/${path.basename(p)}`;
  const findings = [];

  const g1 = checkRoleSet(Object.values(ROLE_AGENTS), agentIdsFromPack(roles));
  if (!g1.ok) {
    findings.push(
      `group 1 role set drift: in ROLE_AGENTS not in pack ${brief(g1.inPaasNotPack)}; in pack not in ROLE_AGENTS ${brief(g1.inPackNotPaas)}`,
    );
  }

  const expected = countConstraintFiles(constraintsDir);
  const strings = [...walkStrings(roles, label(loc.roles)), ...walkStrings(fleet, label(loc.fleet))];
  const scoped = scopedCountStrings(strings);
  const declared = scoped.flatMap((s) => extractNormCounts(s.text));
  if (!declared.length) {
    // 一条常量都找不到时，「四组全绿」是空转绿：persona 里的「N 条硬约束」整句被删掉，
    // 漂移恰恰最大，而逐条比对没有对象。所以零命中本身就是红。
    findings.push(
      "group 2 no 「N 条硬约束」constant found in persona/skill/promptTemplate/description fields — the declared count vanished (vacuous green)",
    );
  }
  for (const f of checkNormCounts(scoped, expected)) {
    findings.push(
      `group 2 ${f.file} ${f.path} says ${f.actual} 条硬约束, constraints/*.md has ${f.expected} file(s)`,
    );
  }
  // 条数对、名字断：改名不动文本时 count 恒等，只有身份能看出来（7 条指针各自点名）。
  for (const d of checkConstraintRefs(extractConstraintRefs(scoped), constraintsDir)) {
    findings.push(
      `group 2 ${d.file} ${d.path} points at constraints/${d.name}, which does not exist in ${constraintsDir} (dead pointer)`,
    );
  }

  const g3 = checkCarrierRoles(carrierRolesFromPack(roles));
  if (!g3.ok) {
    findings.push(`group 3 carrier injection drift: missing ${brief(g3.missing)}; extra ${brief(g3.extra)}`);
  }

  const carrierSkill = (roles.skills ?? []).find((s) => s?.name === CARRIER_NAME);
  const carrier = carrierSkill?.content ?? "";
  if (!carrier) {
    findings.push(`group 4 carrier skill '${CARRIER_NAME}' absent from pack skills[]`);
  } else {
    // ④f 先判身份：正文装不成同名技能时，后面的词汇判据读得再对也没有意义。
    for (const f of checkCarrierFrontmatter(carrierSkill).findings) {
      findings.push(`group 4 ${f.message}`);
    }
    // 只判词汇节：技术节的指针行不是词表（见 carrierVocabularySection）。
    const carrierVocab = carrierVocabularySection(carrier);
    const sourceNames = new Set([
      ...parseLanguageNames(languageSection(readFileSync(rootContext, "utf8"))),
      ...parseLanguageNames(languageSection(readFileSync(paasContext, "utf8"))),
    ]);
    const g4 = checkVocabulary(parseLanguageNames(carrierVocab), sourceNames);
    if (!g4.ok) {
      findings.push(
        `group 4 vocabulary drift: missing from carrier ${brief(g4.missing)}; extra in carrier ${brief(g4.extra)}`,
      );
    }

    // ④b 反名对拍：正名一致但 `_Avoid_` 被改写，旧实现恒绿。
    const sourceAliases = new Map();
    for (const f of [rootContext, paasContext]) {
      for (const [name, terms] of parseAvoidAliases(languageSection(readFileSync(f, "utf8")))) {
        sourceAliases.set(name, [...new Set([...(sourceAliases.get(name) ?? []), ...terms])]);
      }
    }
    const g4b = checkAvoidAliases(parseAvoidAliases(carrierVocab), sourceAliases);
    if (!g4b.covered) {
      findings.push(
        `group 4 carrier inlines no \`_Avoid_\` alias at all — the high-risk alias copy is gone (vacuous green)`,
      );
    }
    for (const d of g4b.drift) {
      findings.push(
        `group 4 \`_Avoid_\` drift for 「${d.name}」: missing from carrier ${brief(d.missing)}; not in source ${brief(d.extra)} (source: ${brief(d.source)})`,
      );
    }
  }

  if (findings.length) {
    for (const f of findings) console.error(`check-tide-norm-drift: ${f}`);
    return 1;
  }
  console.log(
    `check-tide-norm-drift: four groups green (${expected} constraints, ${NORM_CARRIER_ROLES.length} carrier roles)`,
  );
  return 0;
}

function main(argv) {
  if (argv.includes("--self-test")) {
    // 自证红是「判据不成立」（rc=1），不是环境错误（rc=2）——别让断言抛出
    // 落到顶层 catch 被当成 usage/env 错。
    try {
      selfTest();
    } catch (err) {
      console.error(`check-tide-norm-drift: self-test FAILED: ${err?.message ?? err}`);
      return 1;
    }
    console.log("check-tide-norm-drift: self-test OK");
    return 0;
  }
  const i = argv.indexOf("--pack");
  const packArg =
    i >= 0
      ? argv[i + 1]
      : process.env.FLEET_PACKS_ROOT || process.env.TIDE_PACK_DIR || path.resolve(REPO_ROOT, "..", "fleet-packs");
  if (!packArg || packArg.startsWith("--")) {
    console.error("check-tide-norm-drift: --pack needs a directory");
    return 2;
  }
  return runFull(path.resolve(packArg));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  Promise.resolve()
    .then(() => main(process.argv.slice(2)))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(`check-tide-norm-drift: ${err?.stack ?? err}`);
      process.exitCode = 2;
    });
}
