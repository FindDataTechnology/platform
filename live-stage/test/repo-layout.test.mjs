// 验收 S-live-reproducible-in-repo A3：分层仓的静态完整性机检
// A3-1 test/ 之外的 live-stage 源码不允许再出现 D:/live-stage 盘符字面值（全迁到代码树相对 + LIVE_STAGE_ROOT）
// A3-2 所有 .mjs/.js 的相对 import 都能解析到真实文件（分层搬迁不留断链）
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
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

// 验收 S-live-reproducible-in-repo A2：代码尚未进仓时，对舞台能力做机检必须判红——无仓即无 gate。
test("A2 空壳仓（没有 abilities/live-stage / live-stage）跑能力门禁必须判红，不伪报 PASS", () => {
  const REPO = path.resolve(STAGE, "..");
  const GATE = path.join(REPO, "scripts", "test-live-stage-abilities.mjs");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "live-stage-norepo-"));
  try {
    fs.mkdirSync(path.join(tmp, "scripts"), { recursive: true });
    const gateCopy = path.join(tmp, "scripts", "test-live-stage-abilities.mjs");
    fs.copyFileSync(GATE, gateCopy);
    // 空壳仓里没有 abilities/live-stage（更没有任何 live-stage 能力源码）：机检不得静默通过
    const r = spawnSync(process.execPath, [gateCopy], { cwd: tmp, encoding: "utf8", timeout: 30000 });
    assert.notEqual(r.status, 0, `空壳仓里机检竟然通过了：stdout=${r.stdout}`);
    assert.ok(!/PASS live-stage abilities/.test(r.stdout), "空壳仓不得打印 PASS");
    assert.match(`${r.stderr || ""}${r.stdout || ""}`, /ENOENT|manifest\.json|no such file/i);
    // 正例对照：真仓跑同一门禁必须通过并打印 PASS（证明红是缺仓导致，不是脚本坏了）
    const ok = spawnSync(process.execPath, [GATE], { cwd: REPO, encoding: "utf8", timeout: 60000 });
    assert.equal(ok.status, 0, ok.stderr || ok.stdout);
    assert.match(ok.stdout, /PASS live-stage abilities/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
