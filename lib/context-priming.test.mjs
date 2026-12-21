// context-priming 红绿对照 —— fixture 事实树目录（真文件系统，不 mock）
//
// 挡的形态：卡 prompt 冷启动（lane 从零重犯同族教训）、检索产空块/炸树、
// 来源路径不是相对路径、开关关闭后 prompt 字节漂移。
//
// Run: node --test lib/context-priming.test.mjs

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const { primeContext, buildPrimedPrompt, resolveLibraries, snippetOf, PRIME_LIMIT, PRIMED_BLOCK_TITLE, PRIME_ENV_FLAG, SNIPPET_MAX_CHARS } =
  await import("./context-priming.js");

function fixtureTree() {
  const root = mkdtempSync(path.join(tmpdir(), "ctx-prime-"));
  // facts/：slug 命中两条 + 正文命中一条 + 无关一条
  mkdirSync(path.join(root, "facts", "memory"), { recursive: true });
  writeFileSync(path.join(root, "facts", "memory", "criterion-anchor-card-context-priming.md"), "# 判据锚点\ncard priming 相关\n");
  writeFileSync(path.join(root, "facts", "memory", "tide-card-rollback.md"), "# 回滚\n\n");
  // 判别对：slug 只命中 1 个词元（priming，tier=1）但 hits=2 < misc-lesson 的正文 4 个词元——
  // tier 是第一判据，slug 命中必须仍然排在仅正文命中的条目前。
  writeFileSync(path.join(root, "facts", "memory", "priming.md"), "# 一个 slug 命中\n\n");
  writeFileSync(path.join(root, "facts", "misc-lesson.md"), "正文里同时提到 card context priming tide 的一次教训\n");
  writeFileSync(path.join(root, "facts", "unrelated.md"), "与本次变更无关的内容\n");
  // docs/：runbook 一条（slug 命中）
  mkdirSync(path.join(root, "docs", "runbooks"), { recursive: true });
  writeFileSync(path.join(root, "docs", "runbooks", "context-priming.md"), "# runbook\n\n");
  writeFileSync(path.join(root, "docs", "README.md"), "文档库说明\n");
  return root;
}

function writeMany(root, dir, prefix, body, n) {
  mkdirSync(path.join(root, dir), { recursive: true });
  for (let i = 0; i < n; i++) writeFileSync(path.join(root, dir, `${prefix}-${i}.md`), body);
}

const CHANGE = { changeId: "tide-card-context-priming", files: ["lib/context-priming.js"], acceptance: ["priming-pure-retrieval", "prompt-carries-evidence"] };

test("primeContext：slug 命中优先、来源为库内相对路径、≤PRIME_LIMIT", () => {
  const root = fixtureTree();
  try {
    const r = primeContext({ ...CHANGE, libraries: [path.join(root, "facts"), path.join(root, "docs")] });
    assert.ok(!r.missing, "库存在时 missing 应为 false");
    assert.ok(r.items.length > 0 && r.items.length <= PRIME_LIMIT, `条目数应在 (0, ${PRIME_LIMIT}]，实得 ${r.items.length}`);
    // slug 命中（memory/priming，即使 hits 更少）必须排在仅正文命中（misc-lesson）之前
    const slugIdx = r.items.findIndex((it) => it.slug === "memory/priming");
    const bodyIdx = r.items.findIndex((it) => it.slug === "misc-lesson");
    assert.ok(slugIdx >= 0, "slug 命中条目应被检索到");
    assert.ok(bodyIdx >= 0, "正文命中条目应被检索到");
    assert.ok(slugIdx < bodyIdx, "slug 命中优先于正文命中（tier 是第一判据）");
    assert.ok(r.items.some((it) => it.slug === "memory/criterion-anchor-card-context-priming"), "多词元 slug 命中应被检索到");
    // 每条 source 都是相对路径（facts/、docs/ 开头），不是绝对路径
    for (const it of r.items) {
      assert.ok(!path.isAbsolute(it.source), `source 应为相对路径：${it.source}`);
      assert.match(it.source, /^(facts|docs)\//, `source 应以库名开头：${it.source}`);
      assert.ok(typeof it.slug === "string" && it.slug.length > 0, "slug 非空");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("primeContext：命中数超过上限时截断到 PRIME_LIMIT", () => {
  const root = fixtureTree();
  writeMany(root, "facts", "card-priming-hit", "# slug 命中\n", PRIME_LIMIT + 5);
  try {
    const r = primeContext({ ...CHANGE, libraries: [path.join(root, "facts")] });
    assert.equal(r.items.length, PRIME_LIMIT, `条目应截断到 ${PRIME_LIMIT}`);
    // 截断后 slug 命中条目仍在前列（排序稳定）
    const first = r.items[0].slug;
    assert.match(first, /card-priming-hit|card-context-priming/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("primeContext 负例：无任何命中返回 items=[]（不产空块）", () => {
  const root = fixtureTree();
  try {
    // 词元（zzz/alien/module/wonk）在 fixture 任何 slug 或正文都不出现
    const r = primeContext({ changeId: "zzz-alien-module", files: ["lib/wonk.js"], acceptance: [], libraries: [path.join(root, "facts"), path.join(root, "docs")] });
    assert.deepEqual(r.items, [], "无命中应为空数组");
    assert.equal(r.missing, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("primeContext 负例：库根不存在返回 {missing:true}，不炸", () => {
  const root = fixtureTree();
  try {
    const r = primeContext({ ...CHANGE, libraries: [path.join(root, "no-such-facts"), path.join(root, "no-such-docs")] });
    assert.equal(r.missing, true, "库根全缺时应 missing=true");
    assert.deepEqual(r.items, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("buildPrimedPrompt：有条目时含「先验知识」块且每行带来源", () => {
  const root = fixtureTree();
  try {
    const primed = primeContext({ ...CHANGE, libraries: [path.join(root, "facts"), path.join(root, "docs")] });
    const base = "BASE PROMPT\nline two";
    const out = buildPrimedPrompt(primed, base);
    assert.ok(out.includes(PRIMED_BLOCK_TITLE), "应含先验知识块标题");
    assert.ok(out.startsWith(base), "basePrompt 原样保留");
    for (const it of primed.items) {
      assert.ok(out.includes(`[${it.source}]`), `条目行应带来源：${it.source}`);
    }
    // 无空块：items 为空的负例与 basePrompt 字节相同
    const none = buildPrimedPrompt({ items: [] }, base);
    assert.equal(none, base, "无命中时与 basePrompt 字节相同");
    const missing = buildPrimedPrompt({ missing: true, items: [] }, base);
    assert.equal(missing, base, "库缺位时与 basePrompt 字节相同");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("buildPrimedPrompt：TIDE_CONTEXT_PRIMING=0 时恒等（字节等价回滚）", () => {
  const root = fixtureTree();
  try {
    const primed = primeContext({ ...CHANGE, libraries: [path.join(root, "facts")] });
    const base = "BASE PROMPT\nline two";
    const prev = process.env[PRIME_ENV_FLAG];
    try {
      process.env[PRIME_ENV_FLAG] = "0";
      assert.equal(buildPrimedPrompt(primed, base), base, "开关关闭时与 basePrompt 字节相同");
      assert.equal(buildPrimedPrompt({ items: [] }, base), base);
    } finally {
      if (prev === undefined) delete process.env[PRIME_ENV_FLAG];
      else process.env[PRIME_ENV_FLAG] = prev;
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("先验块每行带摘要与命中理由：slug 命中 / 正文命中分开写，摘要来自文件开头", () => {
  const root = fixtureTree();
  try {
    const primed = primeContext({ ...CHANGE, libraries: [path.join(root, "facts"), path.join(root, "docs")] });
    const out = buildPrimedPrompt(primed, "BASE");
    const lines = out.split("\n");
    const lineOf = (slug) => lines.find((l) => l.includes(`[facts/${slug}.md]`) || l.includes(`[docs/${slug}.md]`));

    const anchor = lineOf("memory/criterion-anchor-card-context-priming");
    assert.ok(anchor, "锚点条目应在先验块里");
    assert.match(anchor, / — 判据锚点 — card priming 相关（命中 slug: card、context、priming）$/, "行 = 来源 + slug + 摘要 + 命中理由");

    const misc = lineOf("misc-lesson");
    assert.ok(misc, "正文命中条目应在先验块里");
    assert.match(misc, / — 正文里同时提到 card context priming tide 的一次教训（命中 正文: /, "正文命中要明确写「正文:」");
    assert.match(misc, /（命中 正文: tide、card、context、priming）$/, "命中的词元按词序列出");

    const primingLine = lineOf("memory/priming");
    assert.match(primingLine, /（命中 slug: priming）$/, "只命中 slug 时命中理由只写 slug");
    for (const it of primed.items) {
      assert.ok(typeof it.snippet === "string" && it.snippet.length > 0, `每条先验都要有摘要：${it.slug}`);
      assert.ok(Array.from(it.snippet).length <= SNIPPET_MAX_CHARS, `摘要不超过 ${SNIPPET_MAX_CHARS} 字：${it.snippet}`);
      assert.ok(!/[\n\r]/.test(it.snippet), "摘要必须单行（一行一条目）");
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("snippetOf：frontmatter description 优先；无 frontmatter 取标题+首行；剥 markdown 记号并截断", () => {
  const fm = "---\nname: t\ndescription: 一句话说清这条事实\nmetadata:\n  node_type: memory\n---\n\n# 标题\n正文\n";
  assert.equal(snippetOf(fm), "一句话说清这条事实", "frontmatter description 是现成摘要");

  assert.equal(snippetOf("# 判据锚点\n\ncard priming 相关\n更多正文"), "判据锚点 — card priming 相关", "没有 description 时标题拼首条正文");
  assert.equal(snippetOf("# 回滚\n\n"), "回滚", "只有标题时摘要就是标题");
  assert.equal(snippetOf("正文一条，没有标题，也没有 frontmatter。\n第二行"), "正文一条，没有标题，也没有 frontmatter。 — 第二行");
  assert.equal(snippetOf("- **粗体** 列表项 见 [文档](https://example.com) `x`\n"), "粗体 列表项 见 文档 x", "剥掉列表/粗体/链接/行内代码记号");
  assert.equal(snippetOf("```\ncode fence 行跳过\n```\n真正的第一行"), "code fence 行跳过 — 真正的第一行", "围栏行不算摘要");
  assert.equal(snippetOf(""), "");
  assert.equal(snippetOf("# 只有标题\n\n## 二级\n"), "只有标题 — 二级");

  const long = snippetOf("甲".repeat(200));
  assert.equal(Array.from(long).length, SNIPPET_MAX_CHARS, "超长截到 SNIPPET_MAX_CHARS 字");
  assert.ok(long.endsWith("…"));
  assert.equal(Array.from(snippetOf("😀".repeat(200))).length, SNIPPET_MAX_CHARS, "按码点截断，不切坏代理对");

  // 无命中条目不产摘要（负例路径不变）
  const empty = snippetOf("---\nname: x\n---\n\n");
  assert.equal(empty, "");
});

test("resolveLibraries：默认库根含事实树与文档库（相对 cwd），PLATFORM_DATA_DIR 优先", () => {
  const prev = process.env.PLATFORM_DATA_DIR;
  try {
    delete process.env.PLATFORM_DATA_DIR;
    const libs = resolveLibraries({ cwd: "/tmp/workspace/repo" });
    const names = libs.map((l) => l.name);
    assert.ok(names.includes("facts"), "默认应含 facts 库");
    assert.ok(names.includes("docs"), "默认应含 docs 库");
    const facts = libs.find((l) => l.name === "facts");
    assert.equal(facts.root, path.resolve("/tmp/workspace/repo", "..", "facts"));
    process.env.PLATFORM_DATA_DIR = "/tmp/facet-data";
    const withPd = resolveLibraries({ cwd: "/tmp/workspace/repo" });
    assert.ok(withPd.some((l) => l.name === "knowledge" && l.root === path.join("/tmp/facet-data", "knowledge")), "PLATFORM_DATA_DIR/knowledge 应入候选");
  } finally {
    if (prev === undefined) delete process.env.PLATFORM_DATA_DIR;
    else process.env.PLATFORM_DATA_DIR = prev;
  }
});
