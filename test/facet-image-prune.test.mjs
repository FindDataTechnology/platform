import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { analyzeClosure, check, apply, loadManifest, packageNameOf } from "../scripts/facet-image-prune.mjs";

function tmpRepo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-prune-"));
  fs.mkdirSync(path.join(root, "entry"), { recursive: true });
  fs.mkdirSync(path.join(root, "lib"), { recursive: true });
  fs.writeFileSync(path.join(root, "entry", "index.js"), [
    'import a from "./a.js";',
    'import heavy from "heavy-pkg";',
    'const lazy = await import("@scope/lazy-pkg/sub.js");',
    'const c = require("legacy-cjs");',
    'import nodefs from "node:fs";',
  ].join("\n"));
  fs.writeFileSync(path.join(root, "entry", "a.js"), 'import b from "../lib/b.js";\nexport default b;\n');
  fs.writeFileSync(path.join(root, "lib", "b.js"), 'import x from "transitive-root";\nexport default x;\n');
  return root;
}

function installPkg(app, name, deps = {}) {
  const dir = path.join(app, "node_modules", name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, version: "1.0.0", dependencies: deps }));
  // 造点体积，便于断言 freedMB
  fs.writeFileSync(path.join(dir, "blob.bin"), Buffer.alloc(1024 * 1024 * 2));
  return dir;
}

test("packageNameOf：作用域包取两段，内置与相对路径返回 null", () => {
  assert.equal(packageNameOf("@scope/pkg/sub"), "@scope/pkg");
  assert.equal(packageNameOf("plain/sub.js"), "plain");
  assert.equal(packageNameOf("node:fs"), null);
  assert.equal(packageNameOf("./rel.js"), null);
});

test("analyzeClosure：走相对闭包，收三种引用形式，跳过 node: 内置", () => {
  const repo = tmpRepo();
  const closure = analyzeClosure("entry/index.js", { repo });
  const bare = Object.keys(closure.bare).sort();
  assert.deepEqual(bare, ["@scope/lazy-pkg", "heavy-pkg", "legacy-cjs", "transitive-root"]);
  // 相对闭包要跟到 lib/b.js，transitive-root 就是从那里来的
  assert.ok(closure.files.some((f) => f.endsWith(path.join("lib", "b.js"))));
});

test("check：名单里的包被闭包直接引用就红，并点名引用点", () => {
  const repo = tmpRepo();
  const closure = analyzeClosure("entry/index.js", { repo });
  const ok = check({ prune: [{ package: "pdfjs-dist", why: "x" }] }, closure);
  assert.equal(ok.ok, true);
  const bad = check({ prune: [{ package: "heavy-pkg", why: "x" }] }, closure);
  assert.equal(bad.ok, false);
  assert.match(bad.violations[0].referencedBy.join(","), /index\.js$/);
});

test("loadManifest：schema 不对或缺 why 一律拒", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "manifest-"));
  const bad = path.join(dir, "bad.json");
  fs.writeFileSync(bad, JSON.stringify({ schema: "nope", prune: [] }));
  assert.throws(() => loadManifest(bad), /不认识的 prune manifest/);
  const noWhy = path.join(dir, "nowhy.json");
  fs.writeFileSync(noWhy, JSON.stringify({ schema: "facet-image-prune/1", prune: [{ package: "x" }] }));
  assert.throws(() => loadManifest(noWhy), /缺 why/);
});

test("apply：只删闭包外的，传递依赖与直接引用一律保留", () => {
  const repo = tmpRepo();
  const app = fs.mkdtempSync(path.join(os.tmpdir(), "app-"));
  installPkg(app, "heavy-pkg");              // 闭包直接引用 → 必须留
  installPkg(app, "pdfjs-dist");             // 闭包外 → 删
  installPkg(app, "transitive-root", { sharplib: "1.0.0" });
  installPkg(app, "sharplib");               // 传递依赖 → 必须留
  installPkg(app, "officeparser");           // 闭包外 → 删

  const closure = analyzeClosure(repo === "" ? "" : path.join(repo, "entry", "index.js"), { repo });
  const manifest = { prune: [
    { package: "pdfjs-dist", why: "平台 PDF 面" },
    { package: "officeparser", why: "与 python office 重复" },
    { package: "sharplib", why: "想删但它是传递依赖" },
    { package: "not-installed", why: "本来就没有" },
  ] };
  const lines = [];
  const result = apply(manifest, closure, { app, log: (l) => lines.push(l) });

  assert.deepEqual(result.removed.map((r) => r.package).sort(), ["officeparser", "pdfjs-dist"]);
  assert.equal(fs.existsSync(path.join(app, "node_modules", "pdfjs-dist")), false);
  assert.equal(fs.existsSync(path.join(app, "node_modules", "heavy-pkg")), true);
  assert.equal(fs.existsSync(path.join(app, "node_modules", "sharplib")), true, "传递依赖不能删");
  assert.equal(fs.existsSync(path.join(app, "node_modules", "transitive-root")), true);
  const skipped = Object.fromEntries(result.skipped.map((s) => [s.package, s.reason]));
  assert.match(skipped.sharplib, /传递闭包/);
  assert.match(skipped["not-installed"], /未安装/);
  assert.ok(result.freedMB >= 3, `freedMB 要打到日志能复核，实际 ${result.freedMB}`);
});

test("apply --dry-run：一个文件都不动，但报告照出", () => {
  const repo = tmpRepo();
  const app = fs.mkdtempSync(path.join(os.tmpdir(), "app-dry-"));
  installPkg(app, "pdfjs-dist");
  const closure = analyzeClosure(path.join(repo, "entry", "index.js"), { repo });
  const result = apply({ prune: [{ package: "pdfjs-dist", why: "x" }] }, closure, { app, dryRun: true, log: () => {} });
  assert.equal(result.removed.length, 1);
  assert.equal(fs.existsSync(path.join(app, "node_modules", "pdfjs-dist")), true);
});

test("仓库自身的 pruning 名单与闭包不冲突（真数据）", () => {
  const repo = path.resolve(new URL("..", import.meta.url).pathname);
  const manifest = loadManifest(path.join(repo, "facet-image-prune.json"));
  const closure = analyzeClosure("facet/index.js", { repo });
  const result = check(manifest, closure);
  assert.equal(result.ok, true, JSON.stringify(result.violations));
  assert.ok(manifest.prune.every((p) => p.mb > 0 && p.why.length > 10), "每条都要有量级与理由");
});
