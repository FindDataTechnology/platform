// 验收 ls-corpus-version-fail-loud（live-stage/server/corpus-version.mjs + intro.mjs 默认根）
// A1 active.json 指向存在的版本时返回该版本语料与版本名
// A2 指向不存在的版本名时抛错，错误信息列出 content/corpora/ 下实际可用版本名
// A3 不得静默回落（spy 断言未读取其它版本文件）
// A4 intro.mjs 的语料默认根相对仓根解析，不含任何机器绝对路径
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const STAGE = path.resolve(HERE, "..");
const mod = await import(pathToFileURL(path.join(STAGE, "server", "corpus-version.mjs")).href);
const { resolveActiveVersion, availableVersions, CONTENT_ROOT, STAGE_ROOT } = mod;

function tempContent(active) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "corpus-version-"));
  fs.mkdirSync(path.join(dir, "corpora"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "corpora", "live.v1.json"),
    JSON.stringify({ version: "1.2.0", items: [{ id: "x" }] }),
    "utf8",
  );
  fs.writeFileSync(path.join(dir, "active.json"), JSON.stringify(active), "utf8");
  return dir;
}

const ACTIVE = JSON.parse(fs.readFileSync(path.join(CONTENT_ROOT, "active.json"), "utf8"));

test("A1 active.json 指向存在的版本：返回该版本语料与版本名", () => {
  const live = resolveActiveVersion("live");
  assert.equal(live.file, ACTIVE.live);
  assert.equal(live.version, live.corpus.version);
  assert.ok(Array.isArray(live.corpus.items) && live.corpus.items.length > 0);
  assert.equal(path.dirname(live.path), path.join(CONTENT_ROOT, "corpora"));

  const hall = resolveActiveVersion("hall");
  assert.equal(hall.file, "hall.v1.json");
  assert.ok(Array.isArray(hall.corpus.items) && hall.corpus.items.length > 0);

  // 默认根 = live-stage/content（相对仓根，不依赖 cwd / 环境变量）
  assert.equal(STAGE_ROOT, STAGE);
  assert.equal(CONTENT_ROOT, path.join(STAGE, "content"));
  assert.ok(fs.existsSync(path.join(CONTENT_ROOT, "active.json")));
  assert.ok(availableVersions().includes("live.v1.json"));
});

test("A2 指向不存在的版本名：抛错并列出 content/corpora/ 下实际可用版本名", () => {
  const dir = tempContent({ live: "live.v99.json" });
  try {
    assert.throws(
      () => resolveActiveVersion("live", { contentRoot: dir }),
      (e) => {
        assert.match(e.message, /live\.v99\.json/);
        assert.match(e.message, /实际可用的版本名/);
        assert.match(e.message, /live\.v1\.json/);
        return true;
      },
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("A3 不静默回落：只尝试读 active.json 指定的那个版本，从未读取其它版本文件", () => {
  const dir = tempContent({ live: "live.v99.json" });
  const otherVersion = path.join(dir, "corpora", "live.v1.json");
  try {
    const spy = test.mock.method(fs, "readFileSync");
    try {
      assert.throws(() => resolveActiveVersion("live", { contentRoot: dir }), /语料版本不存在/);
      const reads = spy.mock.calls.map((c) => String(c.arguments[0]));
      assert.ok(
        reads.some((p) => p.endsWith(`${path.sep}live.v99.json`)),
        "应尝试读 active.json 指定的版本文件",
      );
      assert.ok(!reads.includes(otherVersion), "坏版本名时不得读取别的版本文件（不回落）");
    } finally {
      spy.mock.restore();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("A4 intro.mjs 语料默认根相对仓根解析，源码不含任何机器绝对路径", () => {
  const introPath = path.join(STAGE, "server", "intro.mjs");
  const src = fs.readFileSync(introPath, "utf8");
  const lines = src.split(/\r?\n/);
  const bad = lines.findIndex((l) => /[A-Za-z]:[\\/]/.test(l));
  assert.equal(bad, -1, `intro.mjs 含盘符绝对路径（行 ${bad + 1}）: ${bad >= 0 ? lines[bad] : ""}`);

  // 从任意 cwd、不设 LIVE_CONTENT 起一个干净子进程：仍能按仓根读到现行语料版本
  const env = { ...process.env };
  delete env.LIVE_CONTENT;
  delete env.LIVE_FOLLOWUPS;
  const code = `const m = await import(${JSON.stringify(pathToFileURL(introPath).href)}); const r = m.load("live"); console.log(JSON.stringify({ file: r.file, items: r.corpus.items.length }));`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", code], {
    cwd: os.tmpdir(),
    env,
    encoding: "utf8",
    timeout: 20000,
  });
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(r.stdout.trim().split(/\r?\n/).pop());
  assert.equal(j.file, ACTIVE.live);
  assert.ok(j.items > 0);
});
