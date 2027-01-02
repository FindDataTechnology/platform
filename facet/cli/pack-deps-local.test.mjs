// facet/cli/pack-deps-local.test.mjs — `facet pack deps` 必须能读「本地目录/清单」。
//
// 为什么要有这一层：pack 的制作者就是在本地做包，装之前想看依赖树却必须先发到市场、
// 而且市场 5xx 时还会被误报成「智能体未找到」。这里真跑一次 CLI，确认三条路径：
// 目录、manifest.json 文件、以及两种都不成立时交给市场解析。
//
// Run: node --test facet/cli/pack-deps-local.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "facet.js");

function runCli(args, cwd) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { cwd, env: { ...process.env, NO_COLOR: "1" } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d; });
    child.stderr.on("data", (d) => { stderr += d; });
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

const MANIFEST = {
  id: "t-local-pack",
  name: "本地测试包",
  skills: [{ name: "alpha", dependencies: ["beta"] }, { name: "beta" }],
  mcpServers: [{ registryName: "fd-memory", resolvedKind: "builtin-local" }],
  agents: [{ id: "lead", name: "主理人" }],
};

async function withTmpPack(fn) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "facet-pack-deps-"));
  try {
    const packDir = path.join(dir, "pack");
    await mkdir(packDir, { recursive: true });
    await writeFile(path.join(packDir, "manifest.json"), JSON.stringify(MANIFEST, null, 2));
    await fn({ dir, packDir, manifestFile: path.join(packDir, "manifest.json") });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("pack deps <本地目录> --json：从 manifest.json 出依赖树，标注 source=local", async () => {
  await withTmpPack(async ({ packDir }) => {
    const r = await runCli(["pack", "deps", packDir, "--json"], packDir);
    assert.equal(r.code, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.source, "local");
    assert.equal(out.packId, "t-local-pack");
    assert.equal(out.packName, "本地测试包");
    assert.deepEqual(out.skills.map((s) => s.name), ["alpha", "beta"]);
    // 技能级依赖要能看见，且 beta 不被 alpha 的依赖重复计入
    assert.deepEqual(out.skills[0].dependencies, ["beta"]);
    assert.ok(["pure-skills", "needs-local-base", "verify-unknown", "remote-only"].includes(out.verdict), out.verdict);
    // 这个夹具带一个 builtin-local 的 fd-memory，基座结论必须落到「要本地基座」
    assert.equal(out.verdict, "needs-local-base");
  });
});

test("pack deps <manifest.json> --json：单文件清单同样可读", async () => {
  await withTmpPack(async ({ packDir, manifestFile }) => {
    const r = await runCli(["pack", "deps", manifestFile, "--json"], packDir);
    assert.equal(r.code, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.equal(out.source, "local");
    assert.equal(out.packId, "t-local-pack");
  });
});

test("pack deps <本地目录> 人类可读：标题带「本地」，不清求市场", async () => {
  await withTmpPack(async ({ packDir }) => {
    const r = await runCli(["pack", "deps", packDir], packDir);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /本地测试包/);
    assert.match(r.stdout, /本地/);
    assert.doesNotMatch(r.stdout, /智能体未找到/);
  });
});

test("pack deps 指向不存在的目录：退化为市场解析，不会把路径当包名静默成功", async () => {
  const r = await runCli(["pack", "deps", "./definitely-not-here-xyz", "--json"], os.tmpdir());
  // 要么市场查到（同名 id），要么明确报错；绝不允许 source=local 的假成功
  if (r.code === 0) {
    const out = JSON.parse(r.stdout);
    assert.notEqual(out.source, "local");
  } else {
    assert.match(`${r.stdout}${r.stderr}`, /智能体未找到|市场暂时不可用/);
  }
});
