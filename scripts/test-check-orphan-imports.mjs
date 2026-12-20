// scripts/test-check-orphan-imports.mjs — 孤儿 import 闸的回归测试。
//
// 判据三面（openspec/changes/fix-incomplete-rescue-orphan-tests/proposal.md）：
//   1. 当前主干（孤儿已 skip）跑闸 → 绿；
//   2. 人为制造孤儿 import → 红并点名 `<file>: <name>`；
//   3. 合法 re-export（export * / export { a } from）不误报——2026-12-17 夜
//      朴素扫描报 97 个「孤儿」，其中 95 个是 re-export 假阳性，这条钉住。
//
//   node --test scripts/test-check-orphan-imports.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  exportsOfModule,
  formatFinding,
  isTestFile,
  listTestFiles,
  main,
  parseExports,
  parseImports,
  scanRepo,
} from "./check-orphan-test-imports.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..");
const GATE = path.join(HERE, "check-orphan-test-imports.mjs");

function makeFixture(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orphan-gate-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return dir;
}

/** 跑 main() 并捕获它的 console.log / console.error，避免污染测试输出。 */
function runMain(argv) {
  const out = [];
  const err = [];
  const origLog = console.log;
  const origErr = console.error;
  console.log = (...args) => out.push(args.join(" "));
  console.error = (...args) => err.push(args.join(" "));
  try {
    const code = main(argv);
    return { code, out: out.join("\n"), err: err.join("\n") };
  } finally {
    console.log = origLog;
    console.error = origErr;
  }
}

test("当前仓扫描为绿：scanRepo(REPO_ROOT) 无孤儿（main 的 skip 后状态）", () => {
  const res = scanRepo({ root: REPO_ROOT });
  assert.deepEqual(res.findings, [], `当前仓不应有孤儿 import：\n${res.findings.map(formatFinding).join("\n")}`);
  assert.ok(res.files > 100, `应扫到全仓测试文件，实际 ${res.files}`);
  assert.ok(res.imports > 100, `应解析到相对 import，实际 ${res.imports}`);
});

test("负例：测试 import 的名字不在被引模块导出里 → 红并点名 file:name", (t) => {
  const dir = makeFixture(t, {
    "impl.mjs": "export function present() { return 1; }\n",
    "test-orphan.mjs": 'import { present, missingThing } from "./impl.mjs";\nconsole.log(present);\n',
  });
  const res = scanRepo({ root: dir });
  assert.equal(res.findings.length, 1);
  assert.equal(res.findings[0].file, "test-orphan.mjs");
  assert.equal(res.findings[0].name, "missingThing");
  assert.equal(res.findings[0].spec, "./impl.mjs");
  assert.equal(formatFinding(res.findings[0]), 'test-orphan.mjs: missingThing (from "./impl.mjs")');

  const { code, err } = runMain(["--root", dir]);
  assert.equal(code, 1);
  assert.match(err, /test-orphan\.mjs: missingThing/);
});

test("正例：实现导出存在 → 绿，退出码 0", (t) => {
  const dir = makeFixture(t, {
    "impl.mjs": [
      "export function fnExport() { return 1; }",
      "export const constExport = 2;",
      "export default function main() {}",
      "",
    ].join("\n"),
    "test-ok.mjs": [
      'import main, { fnExport, constExport } from "./impl.mjs";',
      "console.log(main, fnExport, constExport);",
      "",
    ].join("\n"),
  });
  const res = scanRepo({ root: dir });
  assert.deepEqual(res.findings, []);
  const { code, out } = runMain(["--root", dir]);
  assert.equal(code, 0);
  assert.match(out, /OK/);
});

test("负例：被引模块不存在 → (module) module-not-found 并点名", (t) => {
  const dir = makeFixture(t, {
    "test-gone.mjs": 'import { x } from "./nope.mjs";\nconsole.log(x);\n',
  });
  const res = scanRepo({ root: dir });
  assert.equal(res.findings.length, 1);
  assert.equal(res.findings[0].name, "(module)");
  assert.equal(res.findings[0].reason, "module-not-found");
  assert.match(formatFinding(res.findings[0]), /test-gone\.mjs: \(module\).*模块不存在/);
});

test("防误报①：export * from 相对路径 re-export 要跟随（97→真孤儿数回归）", (t) => {
  const dir = makeFixture(t, {
    "packages/impl/src/packs.js": [
      "export function registerPackRoutes() { return 1; }",
      "export function createPublishRateLimiter() { return 2; }",
      "",
    ].join("\n"),
    // gateway/packs.js 的真实形态：一行 re-export shim
    "gateway/packs.js": 'export * from "../packages/impl/src/packs.js";\n',
    "scripts/test-reexport.mjs": [
      'import { registerPackRoutes, createPublishRateLimiter } from "../gateway/packs.js";',
      "console.log(registerPackRoutes, createPublishRateLimiter);",
      "",
    ].join("\n"),
  });
  const res = scanRepo({ root: dir });
  assert.deepEqual(res.findings, []);
  const exp = exportsOfModule(path.join(dir, "gateway/packs.js"));
  assert.ok(exp.names.has("registerPackRoutes"));
  assert.ok(exp.names.has("createPublishRateLimiter"));
});

test("防误报①b：export { a as b } from 具名 re-export 跟随；缺名仍红", (t) => {
  const dir = makeFixture(t, {
    "impl.mjs": "export function realName() { return 1; }\n",
    "shim.mjs": 'export { realName as aliasName } from "./impl.mjs";\n',
    "test-named.mjs": 'import { aliasName } from "./shim.mjs";\nconsole.log(aliasName);\n',
  });
  assert.deepEqual(scanRepo({ root: dir }).findings, []);

  const dir2 = makeFixture(t, {
    "impl.mjs": "export function realName() { return 1; }\n",
    "shim.mjs": 'export { realName as aliasName } from "./impl.mjs";\n',
    "test-named.mjs": 'import { stillMissing } from "./shim.mjs";\nconsole.log(stillMissing);\n',
  });
  const res = scanRepo({ root: dir2 });
  assert.equal(res.findings.length, 1);
  assert.equal(res.findings[0].name, "stillMissing");
});

test("防误报②：export * from 外部包视为通配，不误报", (t) => {
  const dir = makeFixture(t, {
    "shim.mjs": 'export * from "some-external-pkg";\n',
    "test-external.mjs": 'import { anythingAtAll } from "./shim.mjs";\nconsole.log(anythingAtAll);\n',
  });
  assert.deepEqual(scanRepo({ root: dir }).findings, []);
  const exp = exportsOfModule(path.join(dir, "shim.mjs"));
  assert.equal(exp.wildcard, true);
});

test("防误报③：注释/字符串/动态 import 里的 import 文本不计", (t) => {
  const dir = makeFixture(t, {
    "impl.mjs": "export const known = 1;\n",
    "test-strings.mjs": [
      '// import { fake } from "./impl.mjs";',
      '/* import { fake2 } from "./impl.mjs"; */',
      'const s = \'import { fake3 } from "./impl.mjs";\';',
      'const dynamic = async () => import("./impl.mjs").catch(() => null);',
      'import { known } from "./impl.mjs";',
      "console.log(s, dynamic, known);",
      "",
    ].join("\n"),
  });
  assert.deepEqual(scanRepo({ root: dir }).findings, []);
  const src = fs.readFileSync(path.join(dir, "test-strings.mjs"), "utf8");
  const parsed = parseImports(src);
  assert.deepEqual(parsed.map((i) => i.spec), ["./impl.mjs"]);
  assert.deepEqual(parsed[0].names.map((n) => n.imported), ["known"]);
});

test("词法回归：模板插值里的正则与引号不吞掉后续 export（47 假阳性的根因）", () => {
  const src = [
    "export function csvCell(s) {",
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal ${ is the lexer fixture's whole point
    '  return `"${String(s).replace(/"/g, \'""\')}"`;',
    "}",
    "export function afterTemplate() { return 1; }",
    "",
  ].join("\n");
  const parsed = parseExports(src);
  assert.ok(parsed.direct.has("csvCell"));
  assert.ok(parsed.direct.has("afterTemplate"), "模板插值内的正则/引号不得吞掉后面的 export");
});

test("词法回归：end-to-end — 模板插值后仍有 export 的模块被测试 import 时不误报", (t) => {
  const dir = makeFixture(t, {
    "impl.mjs": [
      "export function csvCell(s) {",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: the literal ${ is the lexer fixture's whole point
    '  return `"${String(s).replace(/"/g, \'""\')}"`;',
      "}",
      "export function afterTemplate() { return 1; }",
      "",
    ].join("\n"),
    "test-after.mjs": 'import { csvCell, afterTemplate } from "./impl.mjs";\nconsole.log(csvCell, afterTemplate);\n',
  });
  assert.deepEqual(scanRepo({ root: dir }).findings, []);
});

test("CLI：真实子进程 --root 干净=0，孤儿=1 且 stderr 点名；--json 出 findings", (t) => {
  const cleanDir = makeFixture(t, {
    "impl.mjs": "export const a = 1;\n",
    "test-clean.mjs": 'import { a } from "./impl.mjs";\nconsole.log(a);\n',
  });
  const ok = spawnSync(process.execPath, [GATE, "--root", cleanDir], { encoding: "utf8" });
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /OK/);

  const dirtyDir = makeFixture(t, {
    "impl.mjs": "export const a = 1;\n",
    "test-dirty.mjs": 'import { b } from "./impl.mjs";\nconsole.log(b);\n',
  });
  const red = spawnSync(process.execPath, [GATE, "--root", dirtyDir], { encoding: "utf8" });
  assert.equal(red.status, 1);
  assert.match(red.stderr, /test-dirty\.mjs: b/);

  const json = spawnSync(process.execPath, [GATE, "--root", dirtyDir, "--json"], { encoding: "utf8" });
  assert.equal(json.status, 1);
  const parsed = JSON.parse(json.stdout);
  assert.equal(parsed.findings.length, 1);
  assert.equal(parsed.findings[0].name, "b");
});

test("isTestFile / listTestFiles：仅认测试车道命名，跳过 openspec 归档与 node_modules", (t) => {
  assert.equal(isTestFile("test-foo.mjs"), true);
  assert.equal(isTestFile("foo.test.mjs"), true);
  assert.equal(isTestFile("foo.test.js"), true);
  assert.equal(isTestFile("foo.mjs"), false);
  assert.equal(isTestFile("test-foo.js"), false);

  const dir = makeFixture(t, {
    "scripts/test-ok.mjs": "",
    "scripts/lib/bar.test.mjs": "",
    "openspec/changes/archive/old/tests/x.test.mjs": "",
    "node_modules/pkg/y.test.mjs": "",
    "scripts/helper.mjs": "",
  });
  const files = listTestFiles(dir).map((f) => path.relative(dir, f).split(path.sep).join("/"));
  assert.deepEqual(files, ["scripts/lib/bar.test.mjs", "scripts/test-ok.mjs"]);
});
