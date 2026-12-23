import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  CARRIER_NAME,
  NORM_CARRIER_ROLES,
  agentIdsFromPack,
  carrierRolesFromPack,
  carrierVocabularySection,
  checkAvoidAliases,
  checkCarrierFrontmatter,
  checkCarrierRoles,
  checkConstraintRefs,
  checkNormCounts,
  checkRoleSet,
  checkVocabulary,
  countConstraintFiles,
  extractConstraintRefs,
  extractNormCounts,
  isCountScopePath,
  languageSection,
  locatePack,
  parseAvoidAliases,
  parseLanguageNames,
  parseSkillFrontmatter,
  parseTermEntries,
  scopedCountStrings,
  walkStrings,
} from "./check-tide-norm-drift.mjs";

const GATE = fileURLToPath(new URL("./check-tide-norm-drift.mjs", import.meta.url));
const REPO_ROOT = path.resolve(path.dirname(GATE), "..");
const PAAS_CONTEXT = path.join(REPO_ROOT, "CONTEXT.md");

const healthy = (n) => `${n} 条硬约束`;
const PAAS_LANGUAGE = languageSection(readFileSync(PAAS_CONTEXT, "utf8"));

function runGate(args, env = {}) {
  try {
    const stdout = execFileSync(process.execPath, [GATE, ...args], {
      encoding: "utf8",
      stdio: "pipe",
      env: { ...process.env, ...env },
    });
    return { rc: 0, stdout, stderr: "" };
  } catch (err) {
    return { rc: err.status ?? -1, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
  }
}

test("contract pins: carrier name and exactly the four injection roles", () => {
  assert.equal(CARRIER_NAME, "tide-norm-carrier");
  assert.deepEqual([...NORM_CARRIER_ROLES].sort(), [
    "tide-implementer",
    "tide-proposer",
    "tide-reviewer",
    "tide-verifier",
  ]);
});

test("CLI --self-test runs its four negative fixtures and exits 0", () => {
  const out = runGate(["--self-test"]);
  assert.equal(out.rc, 0, out.stderr);
  assert.match(out.stdout, /self-test OK/);
});

test("group 1: role set check is bidirectional", () => {
  const aligned = ["tide-implementer", "tide-reviewer"];
  assert.deepEqual(checkRoleSet(aligned, ["tide-implementer", "tide-reviewer"]), {
    inPaasNotPack: [],
    inPackNotPaas: [],
    ok: true,
  });
  const missingInPack = checkRoleSet([...aligned, "tide-planner"], aligned);
  assert.deepEqual(missingInPack.inPaasNotPack, ["tide-planner"]);
  assert.equal(missingInPack.ok, false);
  const extraInPack = checkRoleSet(aligned, [...aligned, "tide-operator"]);
  assert.deepEqual(extraInPack.inPackNotPaas, ["tide-operator"]);
  assert.equal(extraInPack.ok, false);
  assert.deepEqual(agentIdsFromPack({ agents: [{ id: "a" }, {}, { id: "" }, { id: "b" }] }), ["a", "b"]);
});

test("group 2: norm-count extraction reads the number off the phrase", () => {
  assert.deepEqual(extractNormCounts("四条硬约束 五条硬约束 7 条硬约束 五条工作区硬约束"), [4, 5, 7, 5]);
  // a count must not swallow the next phrase across punctuation
  assert.deepEqual(extractNormCounts("五条硬约束；四条硬约束"), [5, 4]);
  assert.deepEqual(extractNormCounts("没有硬约束常量"), []);
});

test("group 2: the two other real spellings of the same constant are read", () => {
  // 真实 pack 里同一个常量有三种写法；旧实现只认第一种，另两种读出 [] ⇒
  // 「现 7 个」过期而「七条」还对时，闸是绿的。
  assert.deepEqual(extractNormCounts("工作区硬约束共 7 条"), [7]);
  assert.deepEqual(extractNormCounts("硬约束（七条）"), [7]);
  assert.deepEqual(extractNormCounts("以 finddata/constraints/*.md 实有文件为准，现 7 个"), [7]);
  // 后置式必须带边界：否则「四条硬约束 五条硬约束」会被量成 4,5,5
  assert.deepEqual(extractNormCounts("四条硬约束 五条硬约束"), [4, 5]);
  // 「第五条」是位置，不是条数
  assert.deepEqual(extractNormCounts("constraints/ 现 7 个，subproject-task 第五条"), [7]);
  // 读数按出现位置排序，夹具才敢钉序列
  assert.deepEqual(extractNormCounts("constraints/ 现 6 个，工作区七条硬约束"), [6, 7]);
  // 目录式同样要带边界：「现 6 个」后面跟着散文不是一次声明
  assert.deepEqual(extractNormCounts("constraints/ 现 6 个开发中"), []);
});

test("group 2b: constraint pointers must land on real files, not just a matching count", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "tide-norm-refs-"));
  try {
    writeFileSync(path.join(dir, "subproject-task.md"), "# c\n");
    const strings = walkStrings(
      { skills: [{ content: "指针 `constraints/subproject-task.md`；通配 `constraints/*.md`；占位 `constraints/<name>.md`" }] },
      "manifest.json",
    );
    const scoped = scopedCountStrings(strings);
    // 通配与占位不是具体指针，不收
    assert.deepEqual(
      extractConstraintRefs(scoped).map((r) => r.name),
      ["subproject-task.md"],
    );
    assert.deepEqual(checkConstraintRefs(extractConstraintRefs(scoped), dir), []);
    // 改名：目录里文件数不变（5 → 5 那类），条数判据全绿，只有身份判据看得出指针断了
    rmSync(path.join(dir, "subproject-task.md"));
    writeFileSync(path.join(dir, "subproject-scope.md"), "# c\n");
    assert.equal(countConstraintFiles(dir), 1);
    assert.deepEqual(
      checkConstraintRefs(extractConstraintRefs(scoped), dir).map((r) => r.name),
      ["subproject-task.md"],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("group 2: expected count follows the real .md file population, not a fixed literal", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "tide-norm-count-"));
  try {
    for (let i = 0; i < 5; i += 1) writeFileSync(path.join(tmp, `c${i}.md`), "# c\n");
    assert.equal(countConstraintFiles(tmp), 5);
    writeFileSync(path.join(tmp, "sixth.md"), "# c\n");
    assert.equal(countConstraintFiles(tmp), 6); // adding a file moves the judge
    writeFileSync(path.join(tmp, "ignored.txt"), "x");
    assert.equal(countConstraintFiles(tmp), 6);
    // a fresh 5-file dir makes "五条" green; a 6-file dir makes the same string red.
    const strings = walkStrings({ skills: [{ content: healthy(5) }] }, "manifest.json");
    assert.deepEqual(checkNormCounts(strings, 5), []);
    assert.deepEqual(checkNormCounts(strings, 6), [
      { file: "manifest.json", path: ".skills[0].content", expected: 6, actual: 5 },
    ]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("group 3: exactly the four injection roles declare the carrier", () => {
  assert.deepEqual(checkCarrierRoles(new Set(NORM_CARRIER_ROLES)), { missing: [], extra: [], ok: true });
  assert.deepEqual(checkCarrierRoles(new Set(["tide-implementer"])).missing, NORM_CARRIER_ROLES.slice(1));
  assert.deepEqual(checkCarrierRoles(new Set([...NORM_CARRIER_ROLES, "tide-steward"])).extra, ["tide-steward"]);
  const pack = {
    agents: [
      { id: "tide-implementer", resources: { skills: [CARRIER_NAME] } },
      { id: "tide-dispatch", resources: { skills: ["tide-openspec-workflow"] } },
    ],
  };
  assert.deepEqual([...carrierRolesFromPack(pack)], ["tide-implementer"]);
});

test("group 4: vocabulary compares carrier names against the source union", () => {
  const source = new Set(["甲", "乙"]);
  assert.deepEqual(checkVocabulary(new Set(["甲", "乙"]), source), { missing: [], extra: [], ok: true });
  assert.deepEqual(checkVocabulary(new Set(["甲"]), source).missing, ["乙"]);
  assert.deepEqual(checkVocabulary(new Set(["甲", "丙"]), source).extra, ["丙"]);
});

test("group 2: scope is declaration fields only — changelog prose is not a constant", () => {
  assert.equal(isCountScopePath(".notes"), false);
  assert.equal(isCountScopePath(".agents[3].persona"), true);
  assert.equal(isCountScopePath(".skills[9].content"), true);
  assert.equal(isCountScopePath(".fleet.members[3].cadence.promptTemplate"), true);
  assert.equal(isCountScopePath(".description"), true);
  assert.equal(isCountScopePath(".skills[2].whenToUse"), false);

  const strings = walkStrings(
    { notes: "加了一条可判的 UI 硬约束", agents: [{ persona: "工作区七条硬约束" }] },
    "manifest.json",
  );
  const scoped = scopedCountStrings(strings);
  assert.deepEqual(
    scoped.map((s) => s.path),
    [".agents[0].persona"],
  );
  assert.deepEqual(checkNormCounts(scoped, 7), []);
  // 同一份文本全字段扫会红——证明范围判定真的改变了结论，而不是一段死代码。
  assert.equal(checkNormCounts(strings, 7).length, 1);
});

test("group 4b: `_Avoid_` aliases are judged, not just the canonical names", () => {
  const source = parseAvoidAliases("**集群主人 (Owner)**:\n说明\n_Avoid_: 用户、管理员、操作员\n");
  assert.deepEqual([...source.get("集群主人 (Owner)")], ["用户", "管理员", "操作员"]);

  const faithful = checkAvoidAliases(
    parseAvoidAliases("**集群主人 (Owner)**\n_Avoid_: 用户、管理员、操作员\n"),
    source,
  );
  assert.deepEqual(faithful, { covered: 1, drift: [], ok: true });

  // 正名一字不动、反名改一个字 = 漂移（proposal 点名的负向对照）
  const changed = checkAvoidAliases(
    parseAvoidAliases("**集群主人 (Owner)**\n_Avoid_: 用戸、管理员、操作员\n"),
    source,
  );
  assert.equal(changed.ok, false);
  assert.deepEqual(changed.drift[0].extra, ["用戸"]);
  assert.deepEqual(changed.drift[0].missing, ["用户"]);

  // 自造一个源里没有的反名
  assert.equal(
    checkAvoidAliases(parseAvoidAliases("**集群主人 (Owner)**\n_Avoid_: 侧边栏用户\n"), source).ok,
    false,
  );

  // 一条反名都不内联 = 空转绿，不许算通过
  assert.equal(checkAvoidAliases(parseAvoidAliases("**集群主人 (Owner)**\n说明\n"), source).ok, false);
});

test("group 4f: the carrier body must carry frontmatter that names itself", () => {
  // 真实 pack 上实测：删掉整块 frontmatter、或把 `name:` 改成别的名字，四组全绿——
  // 只报 group 1（role 集合）。这条判据就是补那个洞：正文装不成同名技能时，词汇读得再对也没用
  // （compose.js::withSkillFrontmatter「authored frontmatter wins」原样透传，落盘目录却是
  // skills/<条目名>/，于是 SKILL.md 的 name ≠ 目录名）。
  const body = "## 词汇（受闸副本）\n**产品线 (Line)**\n";
  assert.deepEqual(parseSkillFrontmatter(`---\nname: ${CARRIER_NAME}\ndescription: d\n---\n\n${body}`), {
    name: CARRIER_NAME,
    description: "d",
  });
  // spec 要「以 frontmatter 开头」：前导空行 / 未闭合都不算
  assert.equal(parseSkillFrontmatter(`\n---\nname: ${CARRIER_NAME}\n---\n`), null);
  assert.equal(parseSkillFrontmatter(`---\nname: ${CARRIER_NAME}\ndescription: d\n`), null);
  assert.equal(parseSkillFrontmatter(undefined), null);
  // 引号包裹的值按 YAML 语义去掉引号；空值不算「有该字段」
  assert.deepEqual(parseSkillFrontmatter('---\nname: "a b"\ndescription:\n---\n'), { name: "a b" });

  const codes = (content) => checkCarrierFrontmatter({ name: CARRIER_NAME, content }).findings.map((f) => f.code);
  assert.equal(checkCarrierFrontmatter({ name: CARRIER_NAME, content: `---\nname: ${CARRIER_NAME}\ndescription: d\n---\n` }).ok, true);
  assert.deepEqual(codes(body), ["no-frontmatter"]);
  assert.deepEqual(codes(`---\nname: ${CARRIER_NAME}X\ndescription: d\n---\n`), ["name-mismatch"]);
  assert.deepEqual(codes(`---\ndescription: d\n---\n`), ["missing-name"]);
  assert.deepEqual(codes(`---\nname: ${CARRIER_NAME}\ndescription:  \n---\n`), ["missing-description"]);
  // 名字对、描述空 —— 只报一条，不把两条都当同一次漂移
  assert.equal(codes(`---\nname: ${CARRIER_NAME}\ndescription:  \n---\n`).length, 1);
  assert.equal(checkCarrierFrontmatter({ name: CARRIER_NAME, content: body }).ok, false);
});

test("group 4: a compressed one-line carrier (每对一行) is read, not silently all-missing", () => {
  // spec R2 要求「每对一行」，而 D3 的 ≤2_500 字符预算让分行定义写不下——真实 carrier
  // 必然是「正名 + 反名」同一行。旧解析器（粗体必须独占一行、`_Avoid_` 必须在行首）
  // 对这份忠实副本读出 0 个正名 0 条反名，即判据在真实数据上恒红。
  const source =
    "**集群主人 (Owner)**:\n说明\n_Avoid_: 用户、管理员、操作员\n\n**访客 (Visitor)**:\n说明\n_Avoid_: 用户（泛指）\n";
  const compact =
    "**集群主人 (Owner)** — _Avoid_: 用户、管理员、操作员\n**访客 (Visitor)**: _Avoid_: 用户（泛指）\n";

  const names = parseLanguageNames(compact);
  assert.deepEqual([...names], ["集群主人 (Owner)", "访客 (Visitor)"]);
  assert.deepEqual(checkVocabulary(names, parseLanguageNames(source)), { missing: [], extra: [], ok: true });
  assert.deepEqual(checkAvoidAliases(parseAvoidAliases(compact), parseAvoidAliases(source)), {
    covered: 2,
    drift: [],
    ok: true,
  });

  // 压缩形状同样要有区分力：改一个字必须红（否则等于「解析不到就别判」）
  const drifted = parseAvoidAliases(compact.replace("管理员", "管理员员"));
  assert.equal(checkAvoidAliases(drifted, parseAvoidAliases(source)).ok, false);

  // 去掉一个正名 → 必红（缺失要能点名，不是静默）
  const dropped = checkVocabulary(parseLanguageNames(compact.split("\n")[0]), parseLanguageNames(source));
  assert.deepEqual(dropped.missing, ["访客 (Visitor)"]);
  assert.equal(dropped.ok, false);
});

test("group 4: the technical section's pointer lines are not vocabulary entries", () => {
  // 技术节是「粗体指针 + 散文」形状（`**AGENTS.md::验证真实性** —— 动作前先证前提`）。
  // 整篇当词汇扫会把它当「源里没有的正名」→ 假红；扫描范围必须先切词汇节。
  const carrier = [
    "---",
    `name: ${CARRIER_NAME}`,
    "---",
    "",
    "## 词汇规范",
    "**集群主人 (Owner)**",
    "_Avoid_: 用户、管理员、操作员",
    "",
    "## 技术规范",
    "**AGENTS.md::验证真实性** —— 动作前先证前提",
    "**constraints/criterion-must-fire-on-real-data.md**",
    "_Avoid_: 凭印象说「已验证」",
  ].join("\n");

  const vocab = carrierVocabularySection(carrier);
  assert.deepEqual([...parseLanguageNames(vocab)], ["集群主人 (Owner)"]);
  assert.deepEqual([...parseAvoidAliases(vocab).get("集群主人 (Owner)")], ["用户", "管理员", "操作员"]);
  // 散文指针行（`**X** —— 说明`）在整篇扫时也已排除——粗体后面跟着散文就不是词条
  assert.deepEqual([...parseTermEntries("**AGENTS.md::验证真实性** —— 动作前先证前提").keys()], []);
  // 但技术节里「只有粗体」的路径指针（`**constraints/x.md**`）整篇扫会被当成正名 →
  // 假红；切节后消失。证明切节真的改变了结论，而不是一段死代码。
  assert.deepEqual([...parseLanguageNames(carrier)], ["集群主人 (Owner)", "constraints/criterion-must-fire-on-real-data.md"]);

  // 没有词汇节标题时退回全文，不静默返回空（否则 group 4 会「全缺失」误判成漂移）
  assert.match(carrierVocabularySection("**甲**\n_Avoid_: 乙\n"), /甲/);
  // 子标题不截断词汇节，同级标题才截断
  assert.deepEqual([...parseLanguageNames(carrierVocabularySection("## 词汇\n### 品牌\n**甲**\n## 技术\n**乙**\n"))], ["甲"]);
});

test("e2e: a carrier compressed to the budget-forced one-line form stays green", async () => {
  const roleAgents = await roleAgentsValue();
  const fx = makeFixture({ roleAgents });
  try {
    // 把忠实的分行副本压成一行一对（1.2 为满足 ≤2_500 字符必然这么写），内容不变。
    const oneLine = (section) =>
      [...parseTermEntries(section)]
        .map(([name, aliases]) => (aliases.length ? `**${name}** — _Avoid_: ${aliases.join("、")}` : `**${name}**`))
        .join("\n");
    const roles = JSON.parse(readFileSync(fx.rolesPath, "utf8"));
    const compressed = [
      "---",
      `name: ${CARRIER_NAME}`,
      `description: ${healthy(5)}`,
      "---",
      "",
      "## 词汇规范",
      oneLine(languageSection(readFileSync(path.join(fx.tmp, "CONTEXT.md"), "utf8"))),
      oneLine(PAAS_LANGUAGE),
      "",
      "## 技术规范",
      "**AGENTS.md::验证真实性** —— 动作前先证前提",
    ].join("\n");
    writeFileSync(
      fx.rolesPath,
      JSON.stringify({ ...roles, skills: [{ ...roles.skills[0], content: compressed }] }, null, 2),
    );

    const green = runGate(["--pack", fx.packs], { FIND_DATA_ROOT: fx.tmp });
    assert.equal(green.rc, 0, green.stderr);

    // 压缩形状下改一个反名字 → 必须红，且点名到那个正名
    writeFileSync(
      fx.rolesPath,
      JSON.stringify(
        {
          ...roles,
          skills: [{ ...roles.skills[0], content: compressed.replace("根反名甲", "根反名丙") }],
        },
        null,
        2,
      ),
    );
    const red = runGate(["--pack", fx.packs], { FIND_DATA_ROOT: fx.tmp });
    assert.equal(red.rc, 1, red.stderr);
    assert.match(red.stderr, /group 4 `_Avoid_` drift for 「根正名甲」/);
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true });
  }
});

test("group 4: Language section stops at the next H2 (later headings must not leak in)", () => {  const text = [
    "## Language",
    "",
    "**正名甲**:",
    "说明",
    "",
    "## 运行时生命周期",
    "",
    "**不在语言节里的词**:",
    "说明",
    "",
  ].join("\n");
  const names = parseLanguageNames(languageSection(text));
  assert.deepEqual([...names], ["正名甲"]);
  assert.equal(languageSection("## 别的\n**x**:\n"), "");
});

test("group 4 on the real paas CONTEXT: Language names are a stable non-empty set", () => {
  const names = parseLanguageNames(languageSection(readFileSync(PAAS_CONTEXT, "utf8")));
  assert.ok(names.size > 20, `expected the real Language section to have many names, got ${names.size}`);
  assert.ok(names.has("用户单元（Cell）"), "a pinned real name must be present");
  assert.ok(!names.has("不该进并集"), "the section must stop before later headings");
});

test("locatePack accepts both a fleet-packs root and a tide-coding-roles dir", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "tide-norm-locate-"));
  try {
    const asRoot = path.join(tmp, "root");
    mkdirSync(path.join(asRoot, "tide", "tide-coding-roles"), { recursive: true });
    mkdirSync(path.join(asRoot, "tide", "tide-coding-fleet"), { recursive: true });
    writeFileSync(path.join(asRoot, "tide", "tide-coding-roles", "manifest.json"), "{}");
    writeFileSync(path.join(asRoot, "tide", "tide-coding-fleet", "manifest.json"), "{}");
    assert.ok(locatePack(asRoot), "fleet-packs root shape");

    const asRoleDir = path.join(tmp, "packs", "tide", "tide-coding-roles");
    mkdirSync(asRoleDir, { recursive: true });
    mkdirSync(path.join(tmp, "packs", "tide", "tide-coding-fleet"), { recursive: true });
    writeFileSync(path.join(asRoleDir, "manifest.json"), "{}");
    writeFileSync(path.join(tmp, "packs", "tide", "tide-coding-fleet", "manifest.json"), "{}");
    assert.ok(locatePack(asRoleDir), "roles-dir shape (the CI TIDE_PACK_DIR spelling)");

    assert.equal(locatePack(path.join(tmp, "empty")), null);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ── CLI end-to-end: a sealed fixture, one break per group ───────────────────
// The carrier is generated from the real sources (paas CONTEXT + a fixture root
// CONTEXT), so it is consistent by construction and does not rot when the
// sources evolve. Each test then breaks exactly one group.
//
// The vocabulary section copies the source blocks verbatim, including their
// `_Avoid_:` lines: an honest carrier transcribes aliases, and inventing one
// (`_Avoid_: 别写`) is exactly what group ④b now catches.
function makeFixture({ roleAgents, constraintCount = 5 } = {}) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "tide-norm-e2e-"));
  const rootContext = path.join(tmp, "CONTEXT.md");
  const constraints = path.join(tmp, "constraints");
  const packs = path.join(tmp, "fleet-packs");
  const rolesDir = path.join(packs, "tide", "tide-coding-roles");
  const fleetDir = path.join(packs, "tide", "tide-coding-fleet");
  mkdirSync(constraints, { recursive: true });
  mkdirSync(rolesDir, { recursive: true });
  mkdirSync(fleetDir, { recursive: true });

  const rootLanguage = [
    "**根正名甲**:",
    "说明甲",
    "_Avoid_: 根反名甲、根反名乙",
    "",
    "**根正名乙**:",
    "说明乙",
    "",
  ].join("\n");
  writeFileSync(rootContext, ["## Language", "", rootLanguage, "## 别的节", "", "**不该进并集**:\n"].join("\n"));
  for (let i = 0; i < constraintCount; i += 1) writeFileSync(path.join(constraints, `c${i}.md`), "# c\n");

  const sourceNames = new Set([
    ...parseLanguageNames(languageSection(readFileSync(rootContext, "utf8"))),
    ...parseLanguageNames(PAAS_LANGUAGE),
  ]);
  // 词汇节 = 两份源的块逐行照抄（正名 + `_Avoid_` 都抄），构造上即一致。
  const carrier = [
    "---",
    `name: ${CARRIER_NAME}`,
    `description: ${healthy(constraintCount)}`,
    "---",
    "",
    "## 词汇规范",
    "",
    rootLanguage,
    PAAS_LANGUAGE,
    "",
    // 技术节：指针 + 判据命令（真实 carrier 的 `tide-constraint-reflex` 就是逐条
    // `finddata/constraints/<name>.md`）。组 ②b 靠它发现「数对了但指针断了」。
    "## 技术规范",
    "",
    "**指针**：`constraints/c0.md`（判据命令 `node scripts/check-tide-norm-drift.mjs`）",
    "",
  ].join("\n");

  const agents = roleAgents.map((id) => ({
    id,
    name: id,
    resources: { skills: NORM_CARRIER_ROLES.includes(id) ? [CARRIER_NAME] : [] },
  }));
  const roles = {
    name: "tide-coding-roles",
    agents,
    skills: [{ name: CARRIER_NAME, description: `五条硬约束 ${CARRIER_NAME}`, content: carrier }],
    // 真实 pack 的 notes 里就有一句「加了一条可判的 UI 硬约束」；它必须不参与常量判定。
    notes: "实施岗 persona 加了一条可判的 UI 硬约束（手搓 table/card 视为未完成）",
  };
  const fleet = {
    name: "tide-coding-fleet",
    description: healthy(constraintCount),
    skills: [],
    agents: [],
    fleet: { members: [] },
  };
  writeFileSync(path.join(rolesDir, "manifest.json"), JSON.stringify(roles, null, 2));
  writeFileSync(path.join(fleetDir, "manifest.json"), JSON.stringify(fleet, null, 2));
  return {
    tmp,
    packs,
    rolesPath: path.join(rolesDir, "manifest.json"),
    fleetPath: path.join(fleetDir, "manifest.json"),
    sourceNames,
  };
}

async function roleAgentsValue() {
  const mod = await import("./tide-run-backlog.mjs");
  return Object.values(mod.ROLE_AGENTS);
}

test("e2e: a consistent fixture is green; breaking each group turns rc=1 with a named finding", async () => {
  const roleAgents = await roleAgentsValue();
  const fx = makeFixture({ roleAgents });
  try {
    const green = runGate(["--pack", fx.packs], { FIND_DATA_ROOT: fx.tmp });
    assert.equal(green.rc, 0, green.stderr);
    // 夹具的 .notes 里带着「加了一条可判的 UI 硬约束」——绿就证明范围判定真的排除了它，
    // 也保证这条回归不会被悄悄删掉。
    assert.match(JSON.parse(readFileSync(fx.rolesPath, "utf8")).notes, /加了一条可判的 UI 硬约束/);

    // group 1: drop a role's agent from the pack
    const roles = JSON.parse(readFileSync(fx.rolesPath, "utf8"));
    writeFileSync(
      fx.rolesPath,
      JSON.stringify({ ...roles, agents: roles.agents.filter((a) => a.id !== "tide-reviewer") }, null, 2),
    );
    const g1 = runGate(["--pack", fx.packs], { FIND_DATA_ROOT: fx.tmp });
    assert.equal(g1.rc, 1, g1.stderr);
    assert.match(g1.stderr, /group 1 .*tide-reviewer/);
    writeFileSync(fx.rolesPath, JSON.stringify(roles, null, 2));

    // group 2: add a sixth constraint file without touching the "五条" strings
    writeFileSync(path.join(fx.tmp, "constraints", "sixth.md"), "# c\n");
    const g2 = runGate(["--pack", fx.packs], { FIND_DATA_ROOT: fx.tmp });
    assert.equal(g2.rc, 1, g2.stderr);
    assert.match(g2.stderr, /group 2 .*says 5 条硬约束.*has 6 file/);
    rmSync(path.join(fx.tmp, "constraints", "sixth.md"));

    // group 3: a fifth role declares the carrier
    const withExtra = {
      ...roles,
      agents: roles.agents.map((a) =>
        a.id === "tide-dispatch" ? { ...a, resources: { skills: [CARRIER_NAME] } } : a,
      ),
    };
    writeFileSync(fx.rolesPath, JSON.stringify(withExtra, null, 2));
    const g3 = runGate(["--pack", fx.packs], { FIND_DATA_ROOT: fx.tmp });
    assert.equal(g3.rc, 1, g3.stderr);
    assert.match(g3.stderr, /group 3 .*extra.*tide-dispatch/);
    writeFileSync(fx.rolesPath, JSON.stringify(roles, null, 2));

    // group 4: one source name missing from the carrier
    const carrier = roles.skills[0].content;
    const stripped = carrier.replace("**根正名甲**:", "**别的名字**:");
    const withDrift = { ...roles, skills: [{ ...roles.skills[0], content: stripped }] };
    writeFileSync(fx.rolesPath, JSON.stringify(withDrift, null, 2));
    const g4 = runGate(["--pack", fx.packs], { FIND_DATA_ROOT: fx.tmp });
    assert.equal(g4.rc, 1, g4.stderr);
    assert.match(g4.stderr, /group 4 .*missing.*根正名甲/);
    writeFileSync(fx.rolesPath, JSON.stringify(roles, null, 2));

    // group 4b: canonical names untouched, one character changed inside an `_Avoid_` list
    const aliasDrift = {
      ...roles,
      skills: [{ ...roles.skills[0], content: roles.skills[0].content.replace("根反名甲", "根反名丙") }],
    };
    writeFileSync(fx.rolesPath, JSON.stringify(aliasDrift, null, 2));
    const g4b = runGate(["--pack", fx.packs], { FIND_DATA_ROOT: fx.tmp });
    assert.equal(g4b.rc, 1, g4b.stderr);
    assert.match(g4b.stderr, /group 4 `_Avoid_` drift for 「根正名甲」/);
    assert.match(g4b.stderr, /not in source \[根反名丙\]/);
    writeFileSync(fx.rolesPath, JSON.stringify(roles, null, 2));
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true });
  }
});

// ④f 的端到端：两种形态的 frontmatter 漂移都必须让 CLI rc=1 并点名，还原后回绿。
// 夹具的 carrier 构造上带正确 frontmatter，所以「绿」这一半不是靠没测到。
test("e2e: carrier frontmatter drift (stripped / renamed) is red through the CLI", async () => {
  const roleAgents = await roleAgentsValue();
  const fx = makeFixture({ roleAgents });
  try {
    const green = runGate(["--pack", fx.packs], { FIND_DATA_ROOT: fx.tmp });
    assert.equal(green.rc, 0, green.stderr);

    const roles = JSON.parse(readFileSync(fx.rolesPath, "utf8"));
    const carrier = roles.skills[0].content;

    // ① 整块 frontmatter 删掉：正文还在、词汇还全 —— 只有 ④f 看不下去
    const stripped = carrier.replace(/^---\n[\s\S]*?\n---\n/, "");
    assert.ok(stripped.trimStart().startsWith("## 词汇规范"), "fixture frontmatter was not stripped");
    writeFileSync(
      fx.rolesPath,
      JSON.stringify({ ...roles, skills: [{ ...roles.skills[0], content: stripped }] }, null, 2),
    );
    const g4f = runGate(["--pack", fx.packs], { FIND_DATA_ROOT: fx.tmp });
    assert.equal(g4f.rc, 1, g4f.stderr);
    assert.match(g4f.stderr, /group 4 carrier skill body does not start with a closed YAML frontmatter block/);
    // 词汇维没报——证明这条红确实是身份判据抓到的，不是词汇偶然缺失
    assert.doesNotMatch(g4f.stderr, /group 4 vocabulary drift/);

    // ② `name:` 改成别的名字：结构与词汇都不动，装出来的 SKILL.md 与目录名对不上
    const renamed = carrier.replace(`name: ${CARRIER_NAME}`, `name: ${CARRIER_NAME}X`);
    writeFileSync(
      fx.rolesPath,
      JSON.stringify({ ...roles, skills: [{ ...roles.skills[0], content: renamed }] }, null, 2),
    );
    const g4n = runGate(["--pack", fx.packs], { FIND_DATA_ROOT: fx.tmp });
    assert.equal(g4n.rc, 1, g4n.stderr);
    assert.match(g4n.stderr, new RegExp(`group 4 carrier frontmatter name '${CARRIER_NAME}X' ≠ skills\\[\\] entry name '${CARRIER_NAME}'`));

    // 还原后回绿：判据不是常红
    writeFileSync(fx.rolesPath, JSON.stringify(roles, null, 2));
    const back = runGate(["--pack", fx.packs], { FIND_DATA_ROOT: fx.tmp });
    assert.equal(back.rc, 0, back.stderr);
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true });
  }
});

test("e2e: renaming a constraint file is red even though the count is unchanged", async () => {
  const roleAgents = await roleAgentsValue();
  const fx = makeFixture({ roleAgents });
  try {
    const green = runGate(["--pack", fx.packs], { FIND_DATA_ROOT: fx.tmp });
    assert.equal(green.rc, 0, green.stderr);

    // 改名前后的文件数都是 5：只比条数的判据对这一手完全瞎。
    rmSync(path.join(fx.tmp, "constraints", "c0.md"));
    writeFileSync(path.join(fx.tmp, "constraints", "c0-renamed.md"), "# c\n");
    assert.equal(readFileSync(path.join(fx.tmp, "constraints", "c0-renamed.md"), "utf8").length > 0, true);

    const red = runGate(["--pack", fx.packs], { FIND_DATA_ROOT: fx.tmp });
    assert.equal(red.rc, 1, red.stderr);
    assert.match(red.stderr, /group 2 .*points at constraints\/c0\.md, which does not exist/);
    // 条数那一组没有报——证明这条红确实是身份判据抓到的，不是条数偶然变化
    assert.doesNotMatch(red.stderr, /says \d+ 条硬约束/);
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true });
  }
});

test("e2e: a stale 「现 N 个」 spelling is red while the 「N 条硬约束」 string is still right", async () => {
  const roleAgents = await roleAgentsValue();
  const fx = makeFixture({ roleAgents });
  try {
    const fleet = JSON.parse(readFileSync(fx.fleetPath, "utf8"));
    writeFileSync(
      fx.fleetPath,
      JSON.stringify(
        { ...fleet, description: `${fleet.description}（以 finddata/constraints/*.md 实有文件为准，现 9 个）` },
        null,
        2,
      ),
    );
    const red = runGate(["--pack", fx.packs], { FIND_DATA_ROOT: fx.tmp });
    assert.equal(red.rc, 1, red.stderr);
    assert.match(red.stderr, /group 2 .*\.description says 9 条硬约束, constraints\/\*\.md has 5 file/);
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true });
  }
});

test("e2e: deleting every 「N 条硬约束」 sentence is red, not vacuously green", async () => {
  const roleAgents = await roleAgentsValue();
  const fx = makeFixture({ roleAgents });
  const strip = (o) => {
    if (typeof o === "string") return o.replace(/[一二三四五六七八九十\d]+\s*条[^，。；、\n]{0,8}?硬约束/g, "—");
    if (Array.isArray(o)) return o.map(strip);
    if (o && typeof o === "object") {
      return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, strip(v)]));
    }
    return o;
  };
  try {
    for (const p of [fx.rolesPath, fx.fleetPath]) {
      writeFileSync(p, JSON.stringify(strip(JSON.parse(readFileSync(p, "utf8"))), null, 2));
    }
    const out = runGate(["--pack", fx.packs], { FIND_DATA_ROOT: fx.tmp });
    assert.equal(out.rc, 1, out.stderr);
    assert.match(out.stderr, /group 2 no 「N 条硬约束」constant found/);
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true });
  }
});

test("e2e: environment errors exit 2 instead of pretending green", async () => {
  const roleAgents = await roleAgentsValue();
  const fx = makeFixture({ roleAgents });
  try {
    const noPack = runGate(["--pack", path.join(fx.tmp, "nope")], { FIND_DATA_ROOT: fx.tmp });
    assert.equal(noPack.rc, 2, noPack.stderr);
    assert.match(noPack.stderr, /pack manifests missing/);

    rmSync(path.join(fx.tmp, "constraints"), { recursive: true, force: true });
    const noConstraints = runGate(["--pack", fx.packs], { FIND_DATA_ROOT: fx.tmp });
    assert.equal(noConstraints.rc, 2, noConstraints.stderr);
    assert.match(noConstraints.stderr, /constraints directory missing/);
  } finally {
    rmSync(fx.tmp, { recursive: true, force: true });
  }
});

test("real sibling fleet-packs: the gate reaches a verdict (rc 0 or 1), never rc 2", (t) => {
  const root = path.resolve(REPO_ROOT, "..", "fleet-packs");
  if (!existsSync(path.join(root, "tide", "tide-coding-roles", "manifest.json"))) {
    return t.skip("no sibling fleet-packs checkout");
  }
  const out = runGate(["--pack", root]);
  assert.ok(out.rc === 0 || out.rc === 1, `expected a verdict, got rc=${out.rc}: ${out.stderr}`);
});
