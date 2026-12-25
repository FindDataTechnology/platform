// ── ACP Registry: official catalog discovery + on-demand binary install ──────
// Run: node --test test/acp-registry.test.mjs

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { execFileSync } from "node:child_process";

const {
  acpRegistryTargetKey,
  installRegistryHarness,
  loadAcpRegistry,
  registryEntryFor,
  registryIdForCatalogHarness,
  registryPickerRow,
  resolveRegistryLaunch,
} = await import("../server/acp-registry.js");

function tempRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "facet-acp-registry-"));
}

function fakeBinDir(root, names) {
  const dir = path.join(root, "bin");
  fs.mkdirSync(dir, { recursive: true });
  for (const name of names) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, "#!/bin/sh\nexit 0\n");
    fs.chmodSync(file, 0o755);
  }
  return dir;
}

test("bundled snapshot exposes dozens of ACP harnesses offline", () => {
  const root = tempRoot();
  const registry = loadAcpRegistry({ dataRoot: path.join(root, "data") });
  assert.ok(registry.agents.length >= 40, `expected >= 40 agents, got ${registry.agents.length}`);
  assert.equal(registry.source, "snapshot");
  assert.ok(registry.agents.some((a) => a.id === "amp-acp"));
  assert.ok(registry.agents.some((a) => a.id === "cursor"));
  assert.ok(registry.agents.some((a) => a.id === "grok-build"));
});

test("catalog rows map to their registry entries; aliases resolve", () => {
  const root = tempRoot();
  const opts = { dataRoot: path.join(root, "data") };
  assert.equal(registryIdForCatalogHarness("claude-code"), "claude-acp");
  assert.equal(registryIdForCatalogHarness("opencode"), "opencode");
  assert.equal(registryEntryFor("claude-code", opts)?.id, "claude-acp");
  assert.equal(registryEntryFor("codex", opts)?.id, "codex-acp");
  assert.equal(registryEntryFor("gemini-cli", opts)?.id, "gemini");
  assert.equal(registryEntryFor("claude-acp", opts)?.id, "claude-acp");
  assert.equal(registryEntryFor("not-a-real-agent", opts), null);
});

test("npx/uvx registry entries launch lazily when the runner is on PATH", () => {
  const root = tempRoot();
  const dataRoot = path.join(root, "data");
  const bin = fakeBinDir(root, ["npx", "uvx"]);
  const px = registryEntryFor("codex", { dataRoot });
  const launch = resolveRegistryLaunch(px, { runtimeDir: path.join(root, "runtime"), pathEnv: bin });
  assert.equal(launch.installed, true);
  assert.equal(launch.kind, "npx");
  assert.equal(launch.command, path.join(bin, "npx"));
  assert.deepEqual(launch.args.slice(0, 2), ["-y", "@agentclientprotocol/codex-acp@2.18.0"]);

  const py = registryEntryFor("fast-agent", { dataRoot });
  const uv = resolveRegistryLaunch(py, { runtimeDir: path.join(root, "runtime"), pathEnv: bin });
  assert.equal(uv.installed, true);
  assert.equal(uv.kind, "uvx");
  assert.equal(uv.command, path.join(bin, "uvx"));
});

test("binary-only registry entries report needs-install until a verified build lands", async () => {
  const root = tempRoot();
  const dataRoot = path.join(root, "data");
  const runtimeDir = path.join(root, "runtime");
  const bin = fakeBinDir(root, []); // no npx/uvx: only the binary archive can satisfy this host
  const targetKey = acpRegistryTargetKey();
  if (!targetKey) return; // unsupported host

  // Make a tiny release archive and a registry cache pointing at it.
  const releaseDir = path.join(root, "release");
  fs.mkdirSync(releaseDir, { recursive: true });
  const script = path.join(releaseDir, "acp-demo");
  fs.writeFileSync(script, "#!/bin/sh\necho acp-demo\n");
  fs.chmodSync(script, 0o755);
  const archive = path.join(root, "acp-demo.tar.gz");
  execFileSync("tar", ["-czf", archive, "-C", releaseDir, "acp-demo"]);
  const sha256 = crypto.createHash("sha256").update(fs.readFileSync(archive)).digest("hex");
  fs.mkdirSync(path.join(dataRoot, "acp-chat"), { recursive: true });
  fs.writeFileSync(
    path.join(dataRoot, "acp-chat", "acp-registry.json"),
    JSON.stringify({
      fetchedAt: Date.now(),
      version: "test",
      agents: [
        {
          id: "acp-demo",
          name: "ACP Demo",
          version: "1.2.3",
          description: "test agent",
          distribution: {
            binary: {
              [targetKey]: {
                archive: "https://example.test/acp-demo.tar.gz",
                cmd: "./acp-demo",
                args: ["--acp"],
                sha256,
              },
            },
          },
        },
      ],
    }),
  );

  const entry = registryEntryFor("acp-demo", { dataRoot });
  assert.equal(entry?.version, "1.2.3");
  const probe = resolveRegistryLaunch(entry, { runtimeDir, pathEnv: bin, targetKey });
  assert.equal(probe.installed, false);
  assert.equal(probe.installable, true);
  assert.equal(probe.installState, undefined);
  const row = registryPickerRow(entry, { runtimeDir, pathEnv: bin, targetKey, dataRoot });
  assert.equal(row.installState, "needs-install");

  const fetchImpl = async () => new Response(fs.readFileSync(archive), { status: 200 });
  const installed = await installRegistryHarness("acp-demo", {
    dataRoot,
    runtimeDir,
    targetKey,
    pathEnv: bin,
    fetchImpl,
  });
  assert.equal(installed.installed, true);
  assert.equal(installed.transport, "binary");
  assert.equal(fs.existsSync(installed.command), true);
  assert.deepEqual(installed.args, ["--acp"]);

  const after = resolveRegistryLaunch(entry, { runtimeDir, pathEnv: bin, targetKey });
  assert.equal(after.installed, true);
  assert.equal(after.command, installed.command);

  const again = await installRegistryHarness("acp-demo", { dataRoot, runtimeDir, targetKey, pathEnv: bin, fetchImpl });
  assert.equal(again.alreadyInstalled, true);
});

test("binary install rejects a checksum mismatch and leaves no install behind", async () => {
  const root = tempRoot();
  const dataRoot = path.join(root, "data");
  const runtimeDir = path.join(root, "runtime");
  const targetKey = acpRegistryTargetKey();
  if (!targetKey) return;
  const releaseDir = path.join(root, "release");
  fs.mkdirSync(releaseDir, { recursive: true });
  fs.writeFileSync(path.join(releaseDir, "bad-demo"), "#!/bin/sh\n");
  const archive = path.join(root, "bad-demo.tar.gz");
  execFileSync("tar", ["-czf", archive, "-C", releaseDir, "bad-demo"]);
  fs.mkdirSync(path.join(dataRoot, "acp-chat"), { recursive: true });
  fs.writeFileSync(
    path.join(dataRoot, "acp-chat", "acp-registry.json"),
    JSON.stringify({
      fetchedAt: Date.now(),
      agents: [
        {
          id: "bad-demo",
          name: "Bad Demo",
          version: "0.1.0",
          distribution: {
            binary: {
              [targetKey]: {
                archive: "https://example.test/bad-demo.tar.gz",
                cmd: "./bad-demo",
                sha256: "0".repeat(64),
              },
            },
          },
        },
      ],
    }),
  );
  await assert.rejects(
    () =>
      installRegistryHarness("bad-demo", {
        dataRoot,
        runtimeDir,
        targetKey,
        pathEnv: fakeBinDir(root, []),
        fetchImpl: async () => new Response(fs.readFileSync(archive), { status: 200 }),
      }),
    (err) => err.code === "HARNESS_CHECKSUM_MISMATCH",
  );
  assert.equal(fs.existsSync(path.join(runtimeDir, "bad-demo", "0.1.0")), false);
});

test("binary install without a published checksum records the local digest and marks it unverified", async () => {
  const root = tempRoot();
  const dataRoot = path.join(root, "data");
  const runtimeDir = path.join(root, "runtime");
  const targetKey = acpRegistryTargetKey();
  if (!targetKey) return;
  const releaseDir = path.join(root, "release");
  fs.mkdirSync(releaseDir, { recursive: true });
  const script = path.join(releaseDir, "unverified-demo");
  fs.writeFileSync(script, "#!/bin/sh\necho ok\n");
  fs.chmodSync(script, 0o755);
  const archive = path.join(root, "unverified-demo.tar.gz");
  execFileSync("tar", ["-czf", archive, "-C", releaseDir, "unverified-demo"]);
  const expectedDigest = crypto.createHash("sha256").update(fs.readFileSync(archive)).digest("hex");
  fs.mkdirSync(path.join(dataRoot, "acp-chat"), { recursive: true });
  fs.writeFileSync(
    path.join(dataRoot, "acp-chat", "acp-registry.json"),
    JSON.stringify({
      fetchedAt: Date.now(),
      agents: [
        {
          id: "unverified-demo",
          name: "Unverified Demo",
          version: "0.1.0",
          distribution: {
            binary: {
              [targetKey]: { archive: "https://example.test/unverified-demo.tar.gz", cmd: "./unverified-demo" },
            },
          },
        },
      ],
    }),
  );
  const installed = await installRegistryHarness("unverified-demo", {
    dataRoot,
    runtimeDir,
    targetKey,
    pathEnv: fakeBinDir(root, []),
    fetchImpl: async () => new Response(fs.readFileSync(archive), { status: 200 }),
  });
  assert.equal(installed.installed, true);
  assert.equal(installed.checksumVerified, false);
  assert.equal(installed.sha256, expectedDigest);
  assert.equal(fs.existsSync(installed.command), true);
});
