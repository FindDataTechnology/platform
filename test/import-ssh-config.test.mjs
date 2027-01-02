import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { openVault } from "../lib/credential-vault.js";
import { importSshConfig } from "../scripts/import-ssh-config.mjs";

const POLICY = JSON.stringify({
  allow: [
    { principal: "*", action: "credential.read", resource: "*" },
    { principal: "*", action: "credential.write", resource: "*" },
  ],
});

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cred-migrate-"));
  const env = { FACET_CRED_DIR: dir, FACET_CRED_POLICY: POLICY };
  const keyFile = path.join(dir, "windows-admin-control");
  fs.writeFileSync(keyFile, "-----BEGIN OPENSSH PRIVATE KEY-----\nMIGRATED\n-----END OPENSSH PRIVATE KEY-----\n");
  const configPath = path.join(dir, "ssh-config.json");
  fs.writeFileSync(
    configPath,
    JSON.stringify({
      hosts: {
        "windows-admin": { host: "192.0.2.5", port: 22, username: "Admin", privateKey: keyFile, pty: false },
        chengsi: { host: "124.220.7.175", port: 2222, username: "Administrator", password: "pw-chengsi" },
        "ghost-host": { host: "10.0.0.1", username: "root", privateKey: path.join(dir, "no-such-key") },
      },
    }),
  );
  return { dir, env, vault: openVault({ dir, env }), configPath, keyFile };
}

test("migrate: 私钥与口令都入 vault，缺文件的跳过", () => {
  const { vault, configPath } = setup();
  const report = importSshConfig({ configPath, vault, principal: "migrate" });
  assert.equal(report.total, 3);
  const kinds = report.imported.map((e) => e.kind).sort();
  assert.deepEqual(kinds, ["password", "ssh-key"]);
  assert.deepEqual(report.missingKeyFiles.map((m) => m.alias), ["ghost-host"]);
  assert.ok(report.skipped.some((s) => s.alias === "ghost-host" && s.reason === "key_file_missing"));

  const win = report.imported.find((e) => e.alias === "windows-admin");
  const got = vault.reveal({ id: win.id, principal: "migrate", host: "windows-admin" });
  assert.equal(got.ok, true);
  assert.ok(got.secret.includes("MIGRATED"));
  assert.equal(got.entry.meta.user, "Admin");

  const resolved = vault.resolve({ host: "windows-admin", principal: "migrate" });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.user, "Admin");
  assert.equal(resolved.port, 22);
});

test("migrate dry-run: 不落盘", () => {
  const { vault, configPath, dir } = setup();
  const report = importSshConfig({ configPath, vault, dryRun: true, principal: "migrate" });
  assert.equal(report.imported.length, 2);
  assert.ok(fs.existsSync(path.join(dir, "vault.json")) === false, "dry-run 不应写 vault.json");
});

test("migrate keep-missing: 只登记元数据，明文为空", () => {
  const { vault, configPath } = setup();
  const report = importSshConfig({ configPath, vault, keepMissing: true, principal: "migrate" });
  assert.equal(report.imported.length, 3);
  const ghost = report.imported.find((e) => e.alias === "ghost-host");
  assert.ok(ghost, "keep-missing 应把 ghost-host 也登记");
  const got = vault.reveal({ id: ghost.id, principal: "migrate", host: "ghost-host" });
  assert.equal(got.ok, true);
  assert.equal(got.secret, "");
  assert.equal(got.entry.meta.hasSecret, false);
});
