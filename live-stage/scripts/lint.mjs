// 语料质检：三段式是否成立、有没有头尾重复、长度是否超标
// 用法: node live-stage/scripts/lint.mjs [live|hall] [--corpus <path>]
//   默认读 content/active.json 指向的版本；--corpus 指定夹具语料文件（如 live-stage/test/fixtures/corpus-missing-cta.json）。
import fs from "node:fs";
import path from "node:path";
import { load } from "../server/intro.mjs";
import { CONTENT_ROOT } from "../server/corpus-version.mjs";

const argv = process.argv.slice(2);
let scene = "live";
let corpusPath = null;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === "--corpus") { corpusPath = argv[++i] || null; continue; }
  if (a.startsWith("--corpus=")) { corpusPath = a.slice("--corpus=".length); continue; }
  if (!a.startsWith("--")) scene = a;
}

let corpus;
let recipes;
let source;
if (corpusPath) {
  const abs = path.resolve(corpusPath);
  corpus = JSON.parse(fs.readFileSync(abs, "utf8"));
  recipes = JSON.parse(fs.readFileSync(path.join(CONTENT_ROOT, "recipes.json"), "utf8"));
  source = path.relative(process.cwd(), abs) || abs;
} else {
  const loaded = load(scene);
  corpus = loaded.corpus;
  recipes = loaded.recipes;
  source = `active.json → ${loaded.file}`;
}
const R = recipes.recipes || {};
const problems = [];
const rows = [];

const clean = (s) => String(s || "").trim();
const head = (s, n) => clean(s).replace(/[。！？…，：；、]/g, "").slice(0, n || 10);
const tail = (s, n) => clean(s).replace(/[。！？…]/g, "").slice(-(n || 8));

function pickVariant(v, key, avoid) {
  let list = Array.isArray(v) && v.length ? v.slice() : [v || ""];
  if (avoid) {
    const a = String(avoid).slice(0, 2);
    const ok = list.filter((x) => !String(x).startsWith(a));
    if (ok.length) list = ok;
  }
  let h = 0;
  for (const ch of String(key)) h = (h * 31 + ch.codePointAt(0)) % 100000;
  return list[h % list.length];
}

for (const it of corpus.items) {
  const r = R[it.cat] || R.fallback || {};
  const hook = it.hook !== undefined ? it.hook : pickVariant(r.hook, it.id, it.body);
  const cta = it.cta !== undefined ? it.cta : pickVariant(r.cta, (it.id || "") + "|cta");
  const body = it.body || "";
  const len = clean(hook).length + clean(body).length + clean(cta).length;

  if (!body) problems.push(`${it.id}: 缺 body`);
  if (!clean(hook)) problems.push(`${it.id}: 缺 hook（配方也没补）`);
  if (!clean(cta)) problems.push(`${it.id}: 缺 cta（配方也没补）`);
  if (!/[。！？…]$/.test(body)) problems.push(`${it.id}: body 结尾没有句号`);
  if (len > 110) problems.push(`${it.id}: 太长 ${len} 字（>110，念起来会拖）`);
  if (it.tier === "core" && !(it.match?.ent || []).length) problems.push(`${it.id}: core 条目没有实体名`);

  // 头尾重复检测
  if (clean(hook) && clean(body) && head(hook, 8) && body.includes(head(hook, 8))) {
    problems.push(`${it.id}: hook 与 body 开头重复（${head(hook, 8)}）`);
  }
  if (clean(cta) && clean(body) && tail(cta, 6) && body.includes(tail(cta, 6))) {
    problems.push(`${it.id}: cta 与 body 结尾重复（${tail(cta, 6)}）`);
  }
  rows.push({ id: it.id, tier: it.tier, len, hook: !!clean(hook), cta: !!clean(cta) });
}

const avg = Math.round(rows.reduce((a, b) => a + b.len, 0) / rows.length);
console.log(`语料 ${scene} v${corpus.version}（${source}） / 条目 ${rows.length} / 平均长度 ${avg} 字`);
console.log(`最长: ${rows.slice().sort((a, b) => b.len - a.len).slice(0, 3).map((x) => x.id + "=" + x.len).join(", ")}`);
console.log(`问题 ${problems.length} 条:`);
for (const p of problems) console.log("  - " + p);
process.exit(problems.length ? 1 : 0);
