// ── 对外文案口径检查（openspec: content-naming-discipline / S-cp-naming-discipline）
//
// 「所有对外文案在一处口径下被机器检查」：
//   · NAMING_RULES —— 统一口径表（规则版本 1），每条把旧口径字面映射到合规替代表述；
//   · evaluateNaming(text) —— 按句扫描，命中即给出 rule / literal / sentence / 行号 / replacement；
//     句子里带「不要 / 避免 / 不再 / 无 / 旧口径」等否定或核对语时视为说明性引用，不误报；
//   · checkNamingFiles(paths) —— 批量扫描 .md 文件并汇总 verdict；
//   · NAMING_SELF_TEST_SAMPLE —— 检查器自带的必红负例（证明它会响）。
//
// 口径来源：tide-video-preproduction/output/promo-materials/00-README.md「统一口径」节。

import fs from "node:fs";
import path from "node:path";

export const CONTENT_NAMING_SCHEMA = "content-naming-check/1";
export const CONTENT_NAMING_RULES_VERSION = "1";

export class ContentNamingError extends Error {
  constructor(code, message, status = 400, details = null) {
    super(message);
    this.name = "ContentNamingError";
    this.code = code;
    this.status = status;
    if (details) this.details = details;
  }
}

// 句式里的否定/核对语（说明性引用，不是对外断言）。
const EXEMPT_RE = /(不要|不得|避免|不再|不把|不会|不能|不用|没有|无需|禁止|禁用|旧口径|不是|别把|别写|不写|不对外|不提及|不提|无 )/;

export const NAMING_RULES = [
  {
    rule: "six_domains_closed_claim",
    label: "封闭式「六大领域都有现成的方案」",
    re: /六大领域[^。！？；\n]{0,16}(?:都有现成|现成方案)/g,
    replacement: "千面 FACET 提供数百个 Ability、角色和 Pack，覆盖电商、ERP、交易、内容、客服、数据等领域",
  },
  {
    rule: "claude_md_filename",
    label: "通用规范文件名写成 CLAUDE.md",
    re: /CLAUDE\.md/g,
    replacement: "AGENTS.md",
  },
  {
    rule: "sqlite_legacy",
    label: "数据库写成 SQLite / TIDE_DB / ~/.facet/tide.db",
    re: /SQLite|TIDE_DB|~\/\.facet\/tide\.db/g,
    replacement: "PostgreSQL 台账",
  },
  {
    rule: "sdd_bdd_as_umbrella",
    label: "把 BDD / SDD 当作总纲",
    re: /\bBDD\b|\bSDD\b/g,
    replacement: "规范驱动开发（Norm-Driven Development，NDD）",
  },
  {
    rule: "global_first_claim",
    label: "「全球第一」类绝对化表述",
    re: /全球第一/g,
    replacement: "全球领先 / 全球有竞争力",
  },
  {
    rule: "internal_model_terms",
    label: "对外提及内部模型侧项目术语",
    re: /概率推演|决策模型|\bJEV\b/g,
    replacement: "删除（模型侧内部项目、概率推演、决策模型与 JEV 不对外提及）",
  },
];

/** 检查器自带的必红负例：它必须被 evaluateNaming 命中，否则检查器本身就失灵了。 */
export const NAMING_SELF_TEST_SAMPLE = {
  source: "self-test-negative.md",
  text: "30 分钟搭起自己的 AI 团队：电商、ERP、交易、内容、客服、数据六大领域都有现成的方案。",
  expect_rule: "six_domains_closed_claim",
};

function sentencesOf(line) {
  const parts = line.split(/(?<=[。！？!?；;])/);
  return parts.map((s) => s.trim()).filter(Boolean);
}

/**
 * 扫描一段对外文案。返回 { rules_version, verdict, violations[] }；
 * 每条违规：{ rule, label, literal, line, sentence, replacement }。
 */
export function evaluateNaming(text, { source = null, rules = NAMING_RULES } = {}) {
  const violations = [];
  const lines = String(text ?? "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.trim()) continue;
    for (const rule of rules) {
      const re = new RegExp(rule.re.source, rule.re.flags.includes("g") ? rule.re.flags : rule.re.flags + "g");
      const hits = [...line.matchAll(re)];
      if (hits.length === 0) continue;
      for (const sentence of sentencesOf(line)) {
        if (EXEMPT_RE.test(sentence)) continue;
        for (const m of hits) {
          if (!sentence.includes(m[0])) continue;
          violations.push({
            rule: rule.rule,
            label: rule.label,
            literal: m[0],
            line: i + 1,
            sentence,
            replacement: rule.replacement,
            source,
          });
        }
      }
    }
  }
  return {
    schema: CONTENT_NAMING_SCHEMA,
    rules_version: CONTENT_NAMING_RULES_VERSION,
    verdict: violations.length === 0 ? "pass" : "fail",
    violations,
  };
}

/** 批量扫描给定文件（.md 等纯文本），不传文件时抛错由调用方决定。 */
export function checkNamingFiles(paths) {
  const files = Array.isArray(paths) ? paths : [];
  if (files.length === 0) {
    throw new ContentNamingError("NAMING_NO_FILES", "没有可检查的文案文件", 400);
  }
  const all = [];
  for (const file of files) {
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (err) {
      throw new ContentNamingError("NAMING_FILE_MISSING", `读不到文案文件：${file}（${err.code ?? err.message}）`, 400, { file });
    }
    const r = evaluateNaming(text, { source: file });
    all.push(...r.violations);
  }
  return {
    schema: CONTENT_NAMING_SCHEMA,
    rules_version: CONTENT_NAMING_RULES_VERSION,
    verdict: all.length === 0 ? "pass" : "fail",
    files_scanned: files.length,
    violations: all,
  };
}

/** 列出目录下的 .md 文件（不递归，按名字排序）。 */
export function listMarkdownFiles(dir) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (err) {
    throw new ContentNamingError("NAMING_DIR_MISSING", `读不到目录：${dir}（${err.code ?? err.message}）`, 400, { dir });
  }
  return names
    .filter((n) => n.toLowerCase().endsWith(".md"))
    .sort()
    .map((n) => path.join(dir, n));
}

/** 必红负例自检：检查器在自带脏样本上必须响，否则自身报错。 */
export function runNamingSelfTest() {
  const r = evaluateNaming(NAMING_SELF_TEST_SAMPLE.text, { source: NAMING_SELF_TEST_SAMPLE.source });
  const fired = r.violations.some((v) => v.rule === NAMING_SELF_TEST_SAMPLE.expect_rule);
  if (!fired) {
    throw new ContentNamingError(
      "NAMING_SELF_TEST_DID_NOT_FIRE",
      `检查器失灵：负例未被命中（期待规则 ${NAMING_SELF_TEST_SAMPLE.expect_rule}）`,
      500,
    );
  }
  return {
    schema: CONTENT_NAMING_SCHEMA,
    rules_version: CONTENT_NAMING_RULES_VERSION,
    self_test: "pass",
    fired_rule: NAMING_SELF_TEST_SAMPLE.expect_rule,
    samples: r.violations.length,
  };
}
