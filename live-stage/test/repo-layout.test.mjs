// 验收 S-live-reproducible-in-repo A3：分层仓的静态完整性机检
// A3-1 test/ 之外的 live-stage 源码不允许再出现 D:/live-stage 盘符字面值（全迁到代码树相对 + LIVE_STAGE_ROOT）
// A3-2 所有 .mjs/.js 的相对 import 都能解析到真实文件（分层搬迁不留断链）
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STAGE = path.resolve(HERE, "..");

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== "test") walk(p, out); }
    else if (/\.(mjs|js)$/.test(e.name)) out.push(p);
  }
  return out;
}

test("A3-1 live-stage 源码（test/ 之外）无 D:/live-stage 盘符字面值", () => {
  const hits = walk(STAGE)
    .filter((f) => fs.readFileSync(f, "utf8").includes("D:/live-stage"))
    .map((f) => path.relative(STAGE, f));
  assert.deepEqual(hits, [], "仍有盘符字面值：" + hits.join(", "));
});

test("A3-2 所有相对 import 可解析（分层仓无断链）", () => {
  const bad = [];
  for (const f of walk(STAGE)) {
    const src = fs.readFileSync(f, "utf8");
    const re = /(?:from\s+|import\s*\(\s*)["'](\.[^"']+)["']/g;
    let m;
    while ((m = re.exec(src))) {
      const tgt = path.resolve(path.dirname(f), m[1]);
      if (!fs.existsSync(tgt)) bad.push(`${path.relative(STAGE, f)} -> ${m[1]}`);
    }
  }
  assert.deepEqual(bad, [], "断链：" + bad.join(" ; "));
});
