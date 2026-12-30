/**
 * 语法高亮的唯一运行时：`packages/facet-components/src/adapters/highlight`。
 *
 * 两条不变量：
 *  1. 适配器真的能用（shiki fine-grained 输出双主题 token），未知语言不外抛、退化纯文本；
 *  2. 仓内除了这个适配器，没有任何 surface 再 import prismjs 或 shiki —— 否则"唯一
 *     运行时"就退化成一句注释，体积也会被第二份实例吃掉。
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

const ROOT = new URL("..", import.meta.url).pathname;
const ADAPTER_DIR = "packages/facet-components/src/adapters/highlight";

const {
  HIGHLIGHT_LANGS,
  LANG_ALIAS,
  highlightToHtml,
  resolveLang,
  shikiInnerHtml,
} = await import(join(ROOT, ADAPTER_DIR, "index.ts"));

test("resolves aliases and extensions onto the registered grammar set", () => {
  assert.equal(resolveLang("ts"), "typescript");
  assert.equal(resolveLang("TSX"), "tsx");
  assert.equal(resolveLang("markup"), "html");
  assert.equal(resolveLang("yml"), "yaml");
  assert.equal(resolveLang("py"), "python");
  assert.equal(resolveLang(""), null);
  assert.equal(resolveLang("text"), null);
  assert.equal(resolveLang("brainfuck"), null);
  for (const alias of Object.keys(LANG_ALIAS)) {
    assert.ok(HIGHLIGHT_LANGS.includes(LANG_ALIAS[alias]), `${alias} maps outside HIGHLIGHT_LANGS`);
  }
});

test("emits dual-theme tokens, and shikiInnerHtml strips the pre/code shell", async () => {
  const html = await highlightToHtml('const answer: number = 42;\nconsole.log("hi");', "ts");
  assert.ok(html, "typescript must highlight");
  assert.match(html, /^<pre[^>]*shiki/);
  assert.match(html, /--shiki-light/);
  assert.match(html, /--shiki-dark/);
  const inner = shikiInnerHtml(html);
  assert.ok(!inner.startsWith("<pre"), "inner html must not keep the <pre> box");
  assert.ok(!inner.includes("</code>"), "inner html must not keep the <code> shell");
  assert.match(inner, /answer/);
});

test("an unregistered language is null, never a throw", async () => {
  assert.equal(await highlightToHtml("SELECT 1", "brainfuck"), null);
  assert.equal(await highlightToHtml("", "sql"), await highlightToHtml("", "sql"));
});

test("no surface outside the adapter imports prismjs or shiki", () => {
  const roots = ["web/src", "facet/web/src", "packages/facet-components/src"];
  const offenders = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      if (name === "node_modules" || name === "dist") continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) {
        walk(path);
        continue;
      }
      if (!/\.(ts|tsx|mts|js|mjs|jsx)$/.test(name)) continue;
      const rel = relative(ROOT, path);
      if (rel.startsWith(ADAPTER_DIR)) continue;
      const text = readFileSync(path, "utf8");
      if (/from\s+["']prismjs|import\(\s*["']prismjs|from\s+["']shiki|import\(\s*["']shiki/.test(text)) {
        offenders.push(rel);
      }
    }
  };
  for (const root of roots) walk(join(ROOT, root));
  assert.deepEqual(offenders, [], "highlighting must go through adapters/highlight");
});
