#!/usr/bin/env node
// check-tide-norm-drift — tide 规范注入的四组漂移闸（add-tide-norm-injection 1.1）。
// ① ROLE_AGENTS ↔ pack agents[].id（双向）
// ② 「N 条硬约束」常量 ↔ constraints/*.md 实有文件数（数文件，不钉字面量）
// ③ 声明 tide-norm-carrier 的岗位 ↔ 四岗（implementer/reviewer/verifier/proposer）
// ④ carrier 词汇正名集 ↔ 根 CONTEXT.md + paas-tide CONTEXT.md 的 Language 节并集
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
const CN_DIGITS = Object.freeze({ 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 });

const toCount = (raw) => (/^\d+$/.test(raw) ? Number(raw) : CN_DIGITS[raw]);

export function extractNormCounts(text) {
  const out = [];
  for (const m of String(text).matchAll(COUNT_RE)) {
    const n = toCount(m[1]);
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

export function countConstraintFiles(dir) {
  return readdirSync(dir).filter((f) => f.endsWith(".md")).length;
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
const NAME_RE = /^\*\*([^*]+)\*\*\s*:?\s*$/;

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
  const names = new Set();
  for (const line of String(sectionText).split("\n")) {
    const m = NAME_RE.exec(line);
    if (m) names.add(m[1].trim());
  }
  return names;
}

export function checkVocabulary(carrierNames, sourceNames) {
  const missing = [...sourceNames].filter((n) => !carrierNames.has(n));
  const extra = [...carrierNames].filter((n) => !sourceNames.has(n));
  return { missing, extra, ok: !missing.length && !extra.length };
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
  assert.deepEqual(checkNormCounts([{ file: "m.json", path: ".x", text: "五条硬约束" }], 5), []);
  assert.deepEqual(checkNormCounts([{ file: "m.json", path: ".x", text: "五条硬约束" }], 7), [
    { file: "m.json", path: ".x", expected: 7, actual: 5 },
  ]);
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
  for (const f of checkNormCounts(strings, expected)) {
    findings.push(
      `group 2 ${f.file} ${f.path} says ${f.actual} 条硬约束, constraints/*.md has ${f.expected} file(s)`,
    );
  }

  const g3 = checkCarrierRoles(carrierRolesFromPack(roles));
  if (!g3.ok) {
    findings.push(`group 3 carrier injection drift: missing ${brief(g3.missing)}; extra ${brief(g3.extra)}`);
  }

  const carrier = (roles.skills ?? []).find((s) => s?.name === CARRIER_NAME)?.content ?? "";
  if (!carrier) {
    findings.push(`group 4 carrier skill '${CARRIER_NAME}' absent from pack skills[]`);
  } else {
    const sourceNames = new Set([
      ...parseLanguageNames(languageSection(readFileSync(rootContext, "utf8"))),
      ...parseLanguageNames(languageSection(readFileSync(paasContext, "utf8"))),
    ]);
    const g4 = checkVocabulary(parseLanguageNames(carrier), sourceNames);
    if (!g4.ok) {
      findings.push(
        `group 4 vocabulary drift: missing from carrier ${brief(g4.missing)}; extra in carrier ${brief(g4.extra)}`,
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
