#!/usr/bin/env node
// 承载技能长度地板探针 —— 卡 bl-add-tide-norm-injection--1.2
//
// 要判的问题只有一条：`specs/tide-norm-injection/spec.md` 的两条 MUST 能不能同时满足——
//   ① 正文总长 ≤2_500 字符
//   ② 词汇节正名集 == 根 CONTEXT.md「Language」节 + paas-tide CONTEXT.md「Language」节并集（现 125 条）
//
// 只读，零网络零 token：读两份 CONTEXT.md，复用 scripts/check-tide-norm-drift.mjs 的**真解析器**
// （parseTermEntries / languageSection / checkVocabulary），不另写一套读法——两套读法必然漂。
//
// 退出码（三态，不折成绿）：
//   0 = 已复现「地板 > 上限」：两条 MUST 互斥，长度判据须由提案岗裁决（放宽上限或改组④口径）
//   1 = 地板 ≤ 上限：矛盾不成立，本 note 的 BLOCKED 已过时，须重判
//   2 = 环境错误：源文件缺失 / 解析集为空 / 解析往返不等（判据自己坏了，不许当结论用）
//
// 用法：
//   node openspec/changes/add-tide-norm-injection/notes/probe-carrier-floor.mjs [--json]
//   node openspec/changes/add-tide-norm-injection/notes/probe-carrier-floor.mjs --self-test

import fs from "node:fs";
import path from "node:path";
import assert from "node:assert";
import { fileURLToPath } from "node:url";

import {
  parseTermEntries,
  languageSection,
  checkVocabulary,
} from "../../../../scripts/check-tide-norm-drift.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..", "..", "..");

/** spec 的正文长度上限（`specs/tide-norm-injection/spec.md`「≤2_500 字符」）。 */
export const SPEC_CARRIER_CAP = 2500;

/** 根 CONTEXT.md：`<repo>/../CONTEXT.md`，`FIND_DATA_ROOT` 可覆盖（与闸同口径）。 */
export function rootContextPath(repoRoot = REPO_ROOT, env = process.env) {
  return path.join(env.FIND_DATA_ROOT || path.resolve(repoRoot, ".."), "CONTEXT.md");
}

/** 两份源的 Language 节并集：Map<正名, 反名[]>。先根后 paas，同名的反名后者覆盖。 */
export function sourceTerms(repoRoot = REPO_ROOT, env = process.env) {
  const files = [rootContextPath(repoRoot, env), path.join(repoRoot, "CONTEXT.md")];
  const merged = new Map();
  for (const f of files) {
    const text = fs.readFileSync(f, "utf8");
    for (const [name, aliases] of parseTermEntries(languageSection(text))) merged.set(name, aliases);
  }
  return merged;
}

/**
 * 满足组④（正名集逐项相等）的**最短**载体：每个正名一行 `**名**`，无标题、无技术节、
 * 无反名、无描述。解析器要求粗体起头，且余下为空或仅标点才算词条，所以地板 =
 * Σ(len(名)+4) + (n-1)。这不是「压缩得不好」，是解析口径的下界。
 */
export function minimalVocabulary(names) {
  return names.map((n) => `**${n}**`).join("\n");
}

/** 逐条正名都带上源里的 `_Avoid_`（spec「每对一行」的忠诚形态）——只为算出另一种地板。 */
export function faithfulVocabulary(terms) {
  return [...terms.entries()]
    .map(([name, aliases]) => (aliases.length ? `**${name}** — _Avoid_: ${aliases.join("、")}` : `**${name}**`))
    .join("\n");
}

export function measure(terms, cap = SPEC_CARRIER_CAP) {
  const names = [...terms.keys()];
  const minimal = minimalVocabulary(names);
  const faithful = faithfulVocabulary(terms);
  const union = new Set(names);
  return {
    names: names.length,
    cap,
    floor: minimal.length,
    floorPerName: names.length ? minimal.length / names.length : 0,
    overBy: minimal.length - cap,
    satisfiable: minimal.length <= cap,
    minimalParsesToSource: checkVocabulary(new Set(parseTermEntries(minimal).keys()), union).ok,
    faithfulChars: faithful.length,
    faithfulParsesToSource: checkVocabulary(new Set(parseTermEntries(faithful).keys()), union).ok,
    aliasedTerms: [...terms.values()].filter((a) => a.length).length,
  };
}

export function selfTest() {
  // 地板公式：n 个名 → Σ(len+4) + (n-1)，不多不少
  const three = ["甲乙 (AB)", "丙 (C)", "丁"]; // 8 + 5 + 1 字
  const min = minimalVocabulary(three);
  assert.equal(min, "**甲乙 (AB)**\n**丙 (C)**\n**丁**");
  assert.equal(min.length, three.reduce((s, n) => s + n.length + 4, 0) + (three.length - 1));
  assert.equal(parseTermEntries(min).size, 3);

  // 负向：少一个正名 → 组④口径必红（否则地板无意义，是恒绿）
  assert.equal(checkVocabulary(new Set(parseTermEntries(minimalVocabulary(three.slice(1))).keys()), new Set(three)).ok, false);

  // 「名与名共用一行」不是合法形状：解析器只认行首粗体，余下若是散文就整行不当词条——
  // 连第一个名也读不出来（所以没法靠「一行塞多个名」把地板压下去）
  assert.equal(parseTermEntries("**甲**、**乙**").size, 0);

  // 一行一对的忠诚形态：反名跟着正名一起被读出来
  const t = new Map([["集群主人 (Owner)", ["用户", "管理员"]]]);
  const parsed = parseTermEntries(faithfulVocabulary(t));
  assert.deepEqual(parsed.get("集群主人 (Owner)"), ["用户", "管理员"]);
  assert.equal(faithfulVocabulary(t), "**集群主人 (Owner)** — _Avoid_: 用户、管理员");

  // measure 的判词与地板单调一致
  const m = measure(new Map([["甲", []], ["乙", ["丙"]]]), 5);
  assert.equal(m.names, 2);
  assert.equal(m.satisfiable, false);
  assert.equal(m.minimalParsesToSource, true);
  return true;
}

function main(argv) {
  if (argv.includes("--self-test")) {
    selfTest();
    console.log("probe-carrier-floor: self-test OK");
    return 0;
  }
  let terms;
  try {
    terms = sourceTerms();
  } catch (err) {
    console.error(`probe-carrier-floor: source missing — ${err.message}`);
    return 2;
  }
  if (terms.size === 0) {
    console.error("probe-carrier-floor: Language 节解析出 0 条正名（读法坏了，不是结论）");
    return 2;
  }
  const m = measure(terms);
  if (!m.minimalParsesToSource) {
    console.error("probe-carrier-floor: 极限压缩形态回读不出同一正名集 —— 探针自坏，不作结论");
    return 2;
  }
  if (argv.includes("--json")) {
    console.log(JSON.stringify(m, null, 2));
  } else {
    console.log(`正名数 = ${m.names}`);
    console.log(`地板（只有 **名** 一行，无标题/无反名/无技术节） = ${m.floor} 字符`);
    console.log(`每名平均 = ${m.floorPerName.toFixed(2)} 字符；spec 上限 = ${m.cap}`);
    console.log(`超出上限 = ${m.overBy} 字符；两条 MUST 可同时满足 = ${m.satisfiable}`);
    console.log(`忠诚形态（逐条内联源里的 _Avoid_） = ${m.faithfulChars} 字符，覆盖反名条目 ${m.aliasedTerms}/${m.names}`);
  }
  return m.satisfiable ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exit(main(process.argv.slice(2)));
}
