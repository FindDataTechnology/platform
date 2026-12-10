// facet-windows-local-compat 1.1 wiring — the gate, exercised through the real
// CLI process.
//
//   node --test openspec/changes/facet-windows-local-compat/tests/disk-gate.spawn.test.mjs
//
// A "full disk" is simulated with FACET_DISK_MIN_MB — the threshold is the seam
// the design chose (design.md D-risk: 阈值可 env 覆盖), so no test has to fill a
// volume. Everything else is the real command: same binary, same argument
// parsing, same target resolution, same write path.
//
// The CLI is spawned with support/stub-publish-dep.mjs because this repo's tree
// has no node_modules; that hook stubs ONE publish-only import when it is
// genuinely missing and resolves normally when it is installed (CI).

import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, "..", "..", "..", "..", "facet", "cli", "facet.js");
const HOOK = path.join(HERE, "support", "stub-publish-dep.mjs");
// ~1 PB: no real volume passes, so the gate fires on any machine.
const IMPOSSIBLE = String(1024 * 1024 * 1024);

function runCli(args, env = {}) {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["--import", HOOK, CLI, ...args],
      { env: { ...process.env, FACET_LANG: "zh-CN", ...env }, timeout: 30_000 },
      (err, stdout, stderr) => resolve({ code: err?.code ?? 0, stdout, stderr }),
    );
  });
}

function fakeHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "facet-gate-"));
}

// The market's public detail route, nothing else: the gate must fire BEFORE the
// pack is fetched body-by-body, so an id + an empty manifest is all it takes.
function stubMarket() {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    const m = /^\/api\/packs\/([^/?]+)/.exec(req.url || "");
    if (!m) {
      res.writeHead(404, { "Content-Type": "application/json" }).end("{}");
      return;
    }
    res
      .writeHead(200, { "Content-Type": "application/json" })
      .end(
        JSON.stringify({
          id: decodeURIComponent(m[1]),
          version: "1.0.0",
          manifest: { skills: [], mcpServers: [] },
        }),
      );
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, hits, base: `http://127.0.0.1:${server.address().port}` }));
  });
}

test("install refuses on a full disk and writes nothing", async () => {
  const home = fakeHome();
  const { server, base } = await stubMarket();
  try {
    const r = await runCli(["install", "demo-pack", "--target", "claude-code", "--base", base], {
      HOME: home,
      FACET_HOME: home,
      FACET_DISK_MIN_MB: IMPOSSIBLE,
    });
    assert.equal(r.code, 1, "a refused install is a failed install");
    assert.match(r.stderr, /磁盘空间不足：可用 [\d.]+ GB，需至少 [\d.]+ GB/);
    assert.match(r.stderr, /facet install 未写任何文件/);
    assert.match(r.stderr, /npm cache clean --force/);
    assert.match(r.stderr, /finddatatechnology-facet-[\d.]+\.tgz/, "the offline escape hatch is right there");
    // The write target was never created — the gate ran before mkdir.
    assert.equal(fs.existsSync(path.join(home, ".claude", "skills")), false, "no skills dir");
    assert.equal(fs.existsSync(path.join(home, ".facet", "installed.json")), false, "no ledger row");
  } finally {
    await new Promise((res) => server.close(res));
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("install --json turns a full disk into a named error, not prose", async () => {
  const home = fakeHome();
  const { server, base } = await stubMarket();
  try {
    const r = await runCli(["install", "demo-pack", "--target", "claude-code", "--base", base, "--json"], {
      HOME: home,
      FACET_HOME: home,
      FACET_DISK_MIN_MB: IMPOSSIBLE,
    });
    assert.equal(r.code, 1);
    const body = JSON.parse(r.stdout.trim());
    assert.equal(body.ok, false);
    assert.equal(body.error, "disk-full");
    assert.match(body.message, /磁盘空间不足/);
    assert.equal(typeof body.disk.freeBytes, "number", "the verdict travels structurally");
    assert.equal(body.disk.requiredBytes, 1024 * 1024 * 1024 * 1024 * 1024, "1 PB threshold, in bytes");
  } finally {
    await new Promise((res) => server.close(res));
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("with room, the same install still completes (the gate is not a wall)", async () => {
  const home = fakeHome();
  const { server, base } = await stubMarket();
  try {
    const r = await runCli(["install", "demo-pack", "--target", "claude-code", "--base", base], {
      HOME: home,
      FACET_HOME: home,
      FACET_DISK_MIN_MB: "0",
    });
    assert.equal(r.code, 0, `install should succeed with the gate open:\n${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /demo-pack/);
    assert.equal(fs.existsSync(path.join(home, ".facet", "installed.json")), true, "the ledger row landed");
  } finally {
    await new Promise((res) => server.close(res));
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("key provision refuses before minting and stores nothing", async () => {
  const home = fakeHome();
  try {
    // --key sk-… is the headless path: no browser, no prompt. With the gate shut
    // the command must stop before the key is verified or written.
    const r = await runCli(["key", "provision", "--key", "sk-test-not-a-real-key"], {
      HOME: home,
      FACET_HOME: home,
      FACET_DISK_MIN_MB: IMPOSSIBLE,
    });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /磁盘空间不足/);
    assert.match(r.stderr, /facet key provision 未写任何文件/);
    assert.equal(fs.existsSync(path.join(home, ".facet", "llm-key.json")), false, "nothing stored");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("doctor shows FACET_HOME, the resolved data dir, the PLATFORM_DATA_DIR gap and free space", async () => {
  const home = fakeHome();
  try {
    const r = await runCli(["doctor"], { HOME: home, FACET_HOME: home, FACET_DISK_MIN_MB: "1024" });
    assert.match(r.stdout, new RegExp(`FACET_HOME=${home.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
    assert.match(r.stdout, /数据目录 .*\.facet/);
    assert.match(r.stdout, /! PLATFORM_DATA_DIR 未设/, "the install-dir pin is visible, as a warning");
    assert.match(r.stdout, /磁盘：.*可用 [\d.]+ GB（写盘门槛 1\.00 GB）/);
    assert.doesNotMatch(r.stdout, /本地 tarball/, "no disk problem → no escape-hatch noise");
    assert.equal(fs.existsSync(path.join(home, ".facet")), false, "doctor is still read-only");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("doctor falls back to the default data dir when FACET_HOME is unset", async () => {
  const home = fakeHome();
  try {
    const r = await runCli(["doctor"], { HOME: home, FACET_HOME: "" });
    assert.match(r.stdout, /数据目录 .*\.facet（默认；设 FACET_HOME 可指到非系统盘）/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("doctor on a full disk is ✗ and prints the cleanup + offline paths", async () => {
  const home = fakeHome();
  try {
    const r = await runCli(["doctor"], { HOME: home, FACET_HOME: home, FACET_DISK_MIN_MB: IMPOSSIBLE });
    assert.equal(r.code, 1);
    assert.match(r.stdout, /✗ 磁盘：.*可用 [\d.]+ GB（写盘门槛 [\d.]+ GB）/);
    assert.match(r.stdout, /npm 缓存：/);
    assert.match(r.stdout, /本地 tarball/);
    assert.match(r.stdout, /数据落到非系统盘/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
