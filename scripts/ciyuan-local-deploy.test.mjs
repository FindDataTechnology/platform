import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import {
  acquireRepo,
  checkPrerequisites,
  commandExists,
  deploySteps,
  findLocalRepo,
  formatHuman,
  mergeMcpConfig,
  parseArgs,
  psqlReachable,
  redactSecrets,
  runLocalDeploy,
  updateBrokerPlist,
  wireFacet,
} from "./ciyuan-local-deploy.mjs";

function tmpDir(prefix = "ciyuan-deploy-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeRepo(dir) {
  fs.mkdirSync(path.join(dir, "deploy"), { recursive: true });
  fs.writeFileSync(path.join(dir, "deploy", "facet-local.sh"), "#!/usr/bin/env bash\nexit 0\n");
  return dir;
}

function fakeRun({ missing = new Set(), onScript = null } = {}) {
  return (cmd, args = [], opts = {}) => {
    if (cmd === "bash" && args[0] === "-c" && String(args[1]).startsWith("command -v ")) {
      const name = String(args[1]).split(/\s+/)[2];
      return { status: missing.has(name) ? 1 : 0, stdout: "", stderr: "" };
    }
    if (cmd === "psql") {
      if (missing.has("psql") || missing.has("postgresql")) return { status: 1, stdout: "", stderr: "no pg" };
      return { status: 0, stdout: "1\n", stderr: "" };
    }
    if (cmd === "bash" && String(args[0]).endsWith("facet-local.sh") && typeof onScript === "function") {
      return onScript(args.slice(1), opts);
    }
    return { status: 0, stdout: "", stderr: "" };
  };
}

function okFetch() {
  const calls = [];
  const fn = async (url) => {
    calls.push(String(url));
    if (String(url).endsWith("/health")) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ status: "ok" }) };
    }
    if (String(url).includes("/api/infra/ciyuan/summary")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          layer: { status: "ok", details: { doctor: { status: "ok", summary: { total: 8, pass: 8, warn: 0, fail: 0, skip: 0 }, actions: [] } } },
        }),
      };
    }
    return { ok: false, status: 404 };
  };
  fn.calls = calls;
  return fn;
}

test("parseArgs reads env defaults and CLI flags", () => {
  const defaults = parseArgs([], { CIYUAN_LOCAL_PORT: "32100", FACET_URL: "http://127.0.0.1:3155/" });
  assert.equal(defaults.port, "32100");
  assert.equal(defaults.facetUrl, "http://127.0.0.1:3155");
  assert.equal(defaults.json, false);
  assert.equal(defaults.noWire, false);
  const custom = parseArgs(
    ["--check", "--json", "--build", "--no-wire", "--no-install-deps", "--repo", "/tmp/sub2api", "--state-dir", "/tmp/s", "--port", "32090"],
    {},
  );
  assert.deepEqual(custom, {
    json: true,
    check: true,
    noWire: true,
    noInstallDeps: true,
    build: true,
    help: false,
    serve: false,
    repo: "/tmp/sub2api",
    stateDir: "/tmp/s",
    port: "32090",
    facetUrl: "http://127.0.0.1:3155",
    sub2apiExe: "",
    redisServer: "",
    pgAdminUrl: "",
    pricingFile: "",
    rootDir: "",
  });
  assert.throws(() => parseArgs(["--port", "abc"], {}), /--port/);
  assert.throws(() => parseArgs(["--bogus"], {}), /unknown argument/);
});

test("redactSecrets masks SUB2API_ADMIN_KEY values", () => {
  const out = redactSecrets("export SUB2API_ADMIN_KEY=sk-secret-123\nhello");
  assert.ok(!out.includes("sk-secret-123"));
  assert.match(out, /SUB2API_ADMIN_KEY=\*\*\*/);
});

test("findLocalRepo finds explicit/sibling repo only when recipe exists", () => {
  const tmp = tmpDir();
  try {
    const repo = makeRepo(path.join(tmp, "sub2api"));
    assert.equal(findLocalRepo({ repoArg: repo, env: {}, rootDir: tmp }), repo);
    assert.equal(findLocalRepo({ env: {}, rootDir: path.join(tmp, "empty", "deeper") }), null);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("checkPrerequisites reports missing commands and postgres connectivity", () => {
  const tmp = tmpDir();
  try {
    const repo = makeRepo(path.join(tmp, "sub2api"));
    const stateDir = path.join(tmp, "state");
    const okRun = fakeRun();
    const ok = checkPrerequisites({ platform: "linux", env: {}, repoArg: repo, rootDir: tmp, stateDir, runFn: okRun });
    assert.equal(ok.ok, true);
    assert.deepEqual(ok.missing, []);
    assert.equal(ok.repo.localRepo, repo);
    assert.equal(commandExists("psql", { env: {}, runFn: okRun }), true);
    assert.equal(psqlReachable({ env: { USER: "tester" }, runFn: okRun, platform: "linux" }), true);

    const badRun = fakeRun({ missing: new Set(["redis-server", "go", "postgresql"]) });
    const bad = checkPrerequisites({ platform: "linux", env: {}, repoArg: repo, rootDir: tmp, stateDir, runFn: badRun });
    assert.equal(bad.ok, false);
    const names = bad.missing.map((m) => m.command);
    assert.ok(names.includes("redis-server"));
    assert.ok(names.includes("go"));
    assert.ok(names.includes("postgresql"));
    assert.match(bad.missing.find((m) => m.command === "redis-server").hint, /brew install redis/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("checkPrerequisites plans source acquisition when no local repo", () => {
  const tmp = tmpDir();
  try {
    const stateDir = path.join(tmp, "state");
    const run = fakeRun({ missing: new Set(["git"]) });
    const res = checkPrerequisites({ platform: "linux", env: {}, rootDir: tmp, stateDir, runFn: run });
    assert.equal(res.repo.localRepo, null);
    assert.equal(res.repo.willClone, true);
    assert.equal(res.repo.targetDir, path.join(stateDir, "src"));
    assert.equal(res.missing.some((m) => m.command === "tar"), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("acquireRepo returns existing repo or clones into target", () => {
  const tmp = tmpDir();
  try {
    const repo = makeRepo(path.join(tmp, "existing"));
    const existing = acquireRepo({ repoDir: repo, env: {}, runFn: fakeRun() });
    assert.equal(existing.action, "existing");

    const target = path.join(tmp, "clone");
    const cloneRun = (cmd, args = []) => {
      if (cmd === "bash" && String(args[1]).startsWith("command -v git")) return { status: 0, stdout: "", stderr: "" };
      if (cmd === "git" && args[0] === "clone") {
        makeRepo(target);
        return { status: 0, stdout: "", stderr: "" };
      }
      return { status: 0, stdout: "", stderr: "" };
    };
    const cloned = acquireRepo({ repoDir: target, env: {}, runFn: cloneRun });
    assert.equal(cloned.action, "git-clone");
    assert.ok(fs.existsSync(path.join(target, "deploy", "facet-local.sh")));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("mergeMcpConfig preserves other servers and writes ciyuan-admin envRefs", () => {
  const tmp = tmpDir();
  try {
    const mcpPath = path.join(tmp, "mcp.json");
    fs.writeFileSync(mcpPath, JSON.stringify({ mcpServers: { other: { command: "x" } } }));
    const res = mergeMcpConfig({ mcpPath });
    assert.equal(res.updated, true);
    const doc = JSON.parse(fs.readFileSync(mcpPath, "utf8"));
    assert.equal(doc.mcpServers.other.command, "x");
    assert.deepEqual(doc.mcpServers["ciyuan-admin"].envRefs, ["SUB2API_BASE_URL", "SUB2API_ADMIN_KEY"]);
    assert.ok(doc.mcpServers["ciyuan-admin"].envRefsOptional.includes("FACET_BROKER_URL"));
    const again = mergeMcpConfig({ mcpPath });
    assert.equal(again.updated, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(mcpPath, "utf8")), doc);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("updateBrokerPlist updates EnvironmentVariables and keeps unrelated keys", () => {
  const tmp = tmpDir();
  try {
    const plistPath = path.join(tmp, "broker.plist");
    const make = spawnSync(
      "python3",
      [
        "-c",
        "import plistlib,sys; plistlib.dump({'Label':'x','EnvironmentVariables':{'KEEP':'1'},'RunAtLoad':True}, open(sys.argv[1],'wb'))",
        plistPath,
      ],
      { encoding: "utf8" },
    );
    assert.equal(make.status, 0, make.stderr);
    const res = updateBrokerPlist({
      plistPath,
      values: { FACET_CIYUAN_URL: "http://127.0.0.1:32080", SUB2API_ADMIN_KEY: "key-123" },
    });
    assert.equal(res.updated, true);
    assert.ok(fs.existsSync(`${plistPath}.pre-ciyuan-deploy.bak`));
    const dump = spawnSync(
      "python3",
      [
        "-c",
        "import json,plistlib,sys; d=plistlib.load(open(sys.argv[1],'rb')); print(json.dumps(d['EnvironmentVariables']))",
        plistPath,
      ],
      { encoding: "utf8" },
    );
    assert.equal(dump.status, 0, dump.stderr);
    const env = JSON.parse(dump.stdout);
    assert.equal(env.KEEP, "1");
    assert.equal(env.FACET_CIYUAN_URL, "http://127.0.0.1:32080");
    assert.equal(env.SUB2API_ADMIN_KEY, "key-123");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("wireFacet reads state key, writes facet-env.sh and mcp.json without echoing secrets", async () => {
  const tmp = tmpDir();
  try {
    const stateDir = path.join(tmp, "state");
    fs.mkdirSync(stateDir, { recursive: true });
    fs.writeFileSync(path.join(stateDir, ".env"), "SUB2API_ADMIN_KEY=sk-local-secret\n", { mode: 0o600 });
    const homeDir = path.join(tmp, "home");
    const wire = await wireFacet({
      stateDir,
      port: "32080",
      homeDir,
      platform: "linux",
      env: {},
      runFn: fakeRun(),
      restartBroker: false,
    });
    assert.equal(wire.baseUrl, "http://127.0.0.1:32080");
    assert.equal(wire.mcpUpdated, true);
    assert.equal(JSON.stringify(wire).includes("sk-local-secret"), false);
    const mcp = JSON.parse(fs.readFileSync(path.join(homeDir, ".facet", "mcp.json"), "utf8"));
    assert.equal(mcp.mcpServers["ciyuan-admin"].command, "node");
    const envFile = path.join(stateDir, "facet-env.sh");
    assert.equal(fs.statSync(envFile).mode & 0o777, 0o600);
    assert.match(fs.readFileSync(envFile, "utf8"), /SUB2API_ADMIN_KEY=sk-local-secret/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("deploySteps uses launchd on macOS and up on Linux", () => {
  assert.deepEqual(deploySteps({ platform: "darwin", build: false }), [["install-service"]]);
  assert.deepEqual(deploySteps({ platform: "darwin", build: true }), [["up", "--build"], ["install-service"]]);
  assert.deepEqual(deploySteps({ platform: "linux", build: false }), [["up"]]);
  assert.deepEqual(deploySteps({ platform: "linux", build: true }), [["up", "--build"]]);
  assert.deepEqual(deploySteps({ platform: "win32", build: false }), [["windows-native"]]);
});

test("runLocalDeploy check phase does not run deploy script", async () => {
  const tmp = tmpDir();
  try {
    const repo = makeRepo(path.join(tmp, "sub2api"));
    let ran = 0;
    const run = (cmd, args, opts) => {
      if (cmd === "bash" && String(args[0]).endsWith("facet-local.sh")) ran += 1;
      return fakeRun()(cmd, args, opts);
    };
    const args = parseArgs(["--check", "--repo", repo, "--state-dir", path.join(tmp, "state")], {});
    const result = await runLocalDeploy({ args, env: {}, platform: "linux", rootDir: tmp, homeDir: path.join(tmp, "home"), runFn: run, fetchImpl: okFetch() });
    assert.equal(result.ok, true);
    assert.equal(result.phase, "check");
    assert.equal(ran, 0);
    assert.match(formatHuman(result), /预检通过/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("runLocalDeploy deploys, wires, verifies and redacts deploy output", async () => {
  const tmp = tmpDir();
  try {
    const repo = makeRepo(path.join(tmp, "sub2api"));
    const stateDir = path.join(tmp, "state");
    const homeDir = path.join(tmp, "home");
    const onScript = () => {
      fs.mkdirSync(stateDir, { recursive: true });
      fs.writeFileSync(path.join(stateDir, ".env"), "SUB2API_ADMIN_KEY=sk-deploy-secret\n");
      return { status: 0, stdout: "ready\nSUB2API_ADMIN_KEY=sk-deploy-secret\n", stderr: "" };
    };
    const args = parseArgs(["--repo", repo, "--state-dir", stateDir, "--port", "32080"], {});
    const result = await runLocalDeploy({
      args,
      env: {},
      platform: "linux",
      rootDir: tmp,
      homeDir,
      runFn: fakeRun({ onScript }),
      fetchImpl: okFetch(),
      restartBroker: false,
    });
    assert.equal(result.ok, true);
    assert.equal(result.phase, "done");
    assert.equal(result.deploy.ok, true);
    assert.equal(JSON.stringify(result).includes("sk-deploy-secret"), false);
    assert.ok(result.deploy.outputTail.every((line) => !line.includes("sk-deploy-secret")));
    assert.equal(result.wire.mcpUpdated, true);
    assert.equal(result.verify.local.ok, true);
    assert.equal(result.verify.facet.ok, true);
    assert.match(formatHuman(result), /本地部署完成/);
    assert.match(formatHuman(result), /FACET 自检：通过/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("runLocalDeploy returns deploy failure with redacted error", async () => {
  const tmp = tmpDir();
  try {
    const repo = makeRepo(path.join(tmp, "sub2api"));
    const stateDir = path.join(tmp, "state");
    const args = parseArgs(["--repo", repo, "--state-dir", stateDir], {});
    const onScript = () => ({ status: 1, stdout: "", stderr: "boom SUB2API_ADMIN_KEY=sk-bad-key" });
    const result = await runLocalDeploy({
      args,
      env: {},
      platform: "linux",
      rootDir: tmp,
      homeDir: path.join(tmp, "home"),
      runFn: fakeRun({ onScript }),
      fetchImpl: okFetch(),
    });
    assert.equal(result.ok, false);
    assert.equal(result.phase, "deploy");
    assert.equal(result.exitCode, 1);
    assert.equal(JSON.stringify(result).includes("sk-bad-key"), false);
    assert.match(formatHuman(result), /未完成/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
