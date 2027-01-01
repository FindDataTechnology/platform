// expose-node-service 单测：plist/unit 构建、0600 配置、安装/状态/卸载命令编排（注入 exec）。
// Run: node --test lib/expose-node-service.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  planNodeService,
  installNodeService,
  statusNodeService,
  uninstallNodeService,
  writeNodeConfig,
  readNodeConfig,
  xmlEscape,
  resolveNodeServicePaths,
} from "./expose-node-service.js";

const GOOD = {
  machineId: "m_abc123",
  nodeToken: "exn_TESTTOKEN_123",
  edgeUrl: "https://hub.example.test",
};

function tmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "facet-expose-node-"));
}

test("xmlEscape escapes XML metacharacters", () => {
  assert.equal(xmlEscape('a&b<c>"d\'e'), "a&amp;b&lt;c&gt;&quot;d&apos;e");
});

test("darwin plan builds LaunchAgent plist with KeepAlive and keeps token out of the plist", () => {
  const home = tmpHome();
  try {
    const plan = planNodeService({ platform: "darwin", home, label: "com.test.expose", nodePath: "/usr/local/bin/node", facetEntry: "/opt/homebrew/bin/facet", ...GOOD });
    assert.equal(plan.ok, true);
    assert.equal(plan.serviceFile, path.join(home, "Library", "LaunchAgents", "com.test.expose.plist"));
    const plist = plan.files.find((f) => f.path === plan.serviceFile);
    assert.equal(plist.mode, 0o600);
    assert.match(plist.content, /<key>RunAtLoad<\/key>\s*<true\/>/);
    assert.match(plist.content, /<key>KeepAlive<\/key>\s*<true\/>/);
    assert.match(plist.content, /<string>\/opt\/homebrew\/bin\/facet<\/string>/);
    assert.match(plist.content, /<string>--config<\/string>\s*<string>.*node\.json<\/string>/);
    assert.ok(!plist.content.includes(GOOD.nodeToken), "plist must not embed the node token");
    const cfg = plan.files.find((f) => f.path === plan.configPath);
    assert.equal(cfg.mode, 0o600);
    assert.ok(cfg.content.includes(GOOD.nodeToken), "0600 node.json carries the token");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("linux plan builds a systemd --user unit with Restart=always and no token in unit", () => {
  const home = tmpHome();
  try {
    const plan = planNodeService({ platform: "linux", home, nodePath: "/usr/bin/node", facetEntry: "/repo/facet/cli/facet.js", ...GOOD });
    assert.equal(plan.ok, true);
    assert.equal(plan.serviceFile, path.join(home, ".config", "systemd", "user", "facet-expose-node.service"));
    const unit = plan.files.find((f) => f.path === plan.serviceFile);
    assert.match(unit.content, /Restart=always/);
    assert.match(unit.content, /WantedBy=default\.target/);
    assert.match(unit.content, /expose node --config /);
    assert.ok(!unit.content.includes(GOOD.nodeToken));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("validation rejects bad machine/token/edge and unsupported platforms", () => {
  assert.equal(planNodeService({ platform: "darwin", home: tmpHome(), facetEntry: "/x", ...GOOD, machineId: "nope" }).ok, false);
  assert.equal(planNodeService({ platform: "darwin", home: tmpHome(), facetEntry: "/x", ...GOOD, nodeToken: "sk-123" }).ok, false);
  assert.equal(planNodeService({ platform: "darwin", home: tmpHome(), facetEntry: "/x", ...GOOD, edgeUrl: "ftp://x" }).ok, false);
  const win = planNodeService({ platform: "win32", home: tmpHome(), facetEntry: "/x", ...GOOD });
  assert.equal(win.ok, false);
  assert.match(win.error, /暂不支持/);
});

test("writeNodeConfig persists 0600 JSON and round-trips through readNodeConfig", () => {
  const home = tmpHome();
  try {
    const { configPath } = resolveNodeServicePaths({ platform: "darwin", home });
    const data = writeNodeConfig(configPath, { ...GOOD, label: "lab" });
    assert.equal(data.schema, "facet-expose-node-service/1");
    assert.equal(fs.statSync(configPath).mode & 0o777, 0o600);
    const read = readNodeConfig(configPath);
    assert.equal(read.machineId, GOOD.machineId);
    assert.equal(read.nodeToken, GOOD.nodeToken);
    assert.equal(read.edgeUrl, GOOD.edgeUrl);
    assert.equal(read.label, "lab");
    assert.equal(readNodeConfig(path.join(home, "missing.json")), null);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("installNodeService dryRun writes nothing and returns planned files", () => {
  const home = tmpHome();
  try {
    const res = installNodeService({ platform: "darwin", home, facetEntry: "/opt/facet/facet.js", dryRun: true, ...GOOD });
    assert.equal(res.ok, true);
    assert.equal(res.dryRun, true);
    assert.equal(fs.existsSync(res.serviceFile), false);
    assert.equal(fs.existsSync(res.configPath), false);
    assert.equal(res.files.length, 2);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("installNodeService (darwin) writes 0600 files and bootstraps the LaunchAgent via launchctl", () => {
  const home = tmpHome();
  try {
    const calls = [];
    const exec = (cmd, args) => {
      calls.push([cmd, ...args]);
      if (cmd === "launchctl" && args[0] === "bootout") return { status: 113, stderr: "no such service" };
      return { status: 0, stdout: "", stderr: "" };
    };
    const res = installNodeService({ platform: "darwin", home, label: "com.test.expose", facetEntry: "/opt/facet/facet.js", exec, ...GOOD });
    assert.equal(res.ok, true, res.error);
    assert.equal(fs.existsSync(res.serviceFile), true);
    assert.equal(fs.statSync(res.serviceFile).mode & 0o777, 0o600);
    assert.equal(fs.statSync(res.configPath).mode & 0o777, 0o600);
    const bootstraps = calls.filter((c) => c[0] === "launchctl" && c[1] === "bootstrap");
    assert.equal(bootstraps.length, 1);
    assert.equal(bootstraps[0][2].startsWith("gui/"), true);
    assert.equal(bootstraps[0][3], res.serviceFile);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("installNodeService reports bootstrap failure honestly", () => {
  const home = tmpHome();
  try {
    const exec = (cmd, args) => (cmd === "launchctl" && args[0] === "bootstrap" ? { status: 5, stderr: "Bootstrap failed: 5" } : { status: 0, stdout: "", stderr: "" });
    const res = installNodeService({ platform: "darwin", home, label: "com.test.expose", facetEntry: "/opt/facet/facet.js", exec, ...GOOD });
    assert.equal(res.ok, false);
    assert.match(res.error, /Bootstrap failed/);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("installNodeService (linux) runs daemon-reload and enable --now", () => {
  const home = tmpHome();
  try {
    const calls = [];
    const exec = (cmd, args) => {
      calls.push([cmd, ...args]);
      return { status: 0, stdout: "", stderr: "" };
    };
    const res = installNodeService({ platform: "linux", home, facetEntry: "/opt/facet/facet.js", exec, ...GOOD });
    assert.equal(res.ok, true, res.error);
    assert.deepEqual(calls, [
      ["systemctl", "--user", "daemon-reload"],
      ["systemctl", "--user", "enable", "--now", "facet-expose-node.service"],
    ]);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("statusNodeService reflects installed/active state via injected exec", () => {
  const home = tmpHome();
  try {
    let active = false;
    const exec = (cmd, args) => {
      if (cmd === "launchctl" && args[0] === "print") return active ? { status: 0, stdout: "state = running", stderr: "" } : { status: 113, stdout: "", stderr: "Could not find service" };
      return { status: 0, stdout: "", stderr: "" };
    };
    let st = statusNodeService({ platform: "darwin", home, label: "com.test.expose", exec });
    assert.equal(st.installed, false);
    assert.equal(st.active, false);
    installNodeService({ platform: "darwin", home, label: "com.test.expose", facetEntry: "/opt/facet/facet.js", exec, ...GOOD });
    active = true;
    st = statusNodeService({ platform: "darwin", home, label: "com.test.expose", exec });
    assert.equal(st.installed, true);
    assert.equal(st.active, true);
    assert.equal(st.config.machineId, GOOD.machineId);
    assert.equal(st.hasToken, true);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("uninstallNodeService boots out, removes service file, keeps config unless purge", () => {
  const home = tmpHome();
  try {
    const calls = [];
    const exec = (cmd, args) => {
      calls.push([cmd, ...args]);
      return { status: 0, stdout: "", stderr: "" };
    };
    const inst = installNodeService({ platform: "darwin", home, label: "com.test.expose", facetEntry: "/opt/facet/facet.js", exec, ...GOOD });
    const res = uninstallNodeService({ platform: "darwin", home, label: "com.test.expose", exec });
    assert.equal(res.ok, true);
    assert.equal(fs.existsSync(inst.serviceFile), false);
    assert.equal(fs.existsSync(inst.configPath), true, "config kept without --purge");
    assert.ok(calls.some((c) => c[0] === "launchctl" && c[1] === "bootout"));
    const purged = uninstallNodeService({ platform: "darwin", home, label: "com.test.expose", exec, purge: true });
    assert.equal(purged.removedConfig, true);
    assert.equal(fs.existsSync(inst.configPath), false);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
