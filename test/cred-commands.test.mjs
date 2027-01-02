import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { runCredCommand } from "../facet/cli/cred-commands.mjs";

function capture() {
  const chunks = [];
  return {
    out: { write: (s) => (chunks.push(String(s)), true) },
    text: () => chunks.join(""),
  };
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cred-cli-"));
  const env = { FACET_CRED_DIR: dir, HOME: os.homedir(), FACET_CRED_PRINCIPAL: `user:${os.userInfo().username}` };
  return { dir, env, key: path.join(dir, "key.pem") };
}

test("cli: set → ls → get（遮罩）→ resolve → env → audit", async () => {
  const { env, key } = setup();
  fs.writeFileSync(key, "-----BEGIN OPENSSH PRIVATE KEY-----\nCLI\n-----END OPENSSH PRIVATE KEY-----\n");
  const c1 = capture();
  const code1 = await runCredCommand(
    ["set", "cred-win", "--kind", "ssh-key", "--host", "windows-admin", "--user", "Admin", "--file", key],
    { env, ...c1 },
  );
  assert.equal(code1, 0);

  const c2 = capture();
  assert.equal(await runCredCommand(["ls"], { env, ...c2 }), 0);
  assert.match(c2.text(), /cred-win\tssh-key\tAdmin\thost:windows-admin/);
  assert.equal(c2.text().includes("PRIVATE KEY"), false, "ls 不得出现明文");

  const c3 = capture();
  assert.equal(await runCredCommand(["get", "cred-win"], { env, ...c3 }), 0);
  assert.equal(c3.text().includes("BEGIN OPENSSH"), false, "get 默认遮罩");
  assert.match(c3.text(), /\*\*\*\*\*\*\*\*/);

  const c4 = capture();
  assert.equal(await runCredCommand(["resolve", "windows-admin"], { env, ...c4 }), 0);
  assert.match(c4.text(), /windows-admin → cred-win \(ssh-key, user=Admin, port=22\)/);

  // env：单引号要转义，值要能 eval 回来
  const c5 = capture();
  assert.equal(await runCredCommand(["env", "cred-win", "--name", "FOO"], { env, ...c5 }), 0);
  const line = c5.text().trim();
  assert.ok(line.startsWith("export FOO='"));
  const value = line.slice("export FOO='".length, -1).replace(/'\\''/g, "'");
  assert.ok(value.startsWith("-----BEGIN OPENSSH PRIVATE KEY-----"));

  // 越权身份：env 必须被拒
  const c6 = capture();
  const denied = await runCredCommand(["env", "cred-win", "--name", "BAR"], {
    env: { ...env, FACET_CRED_PRINCIPAL: "agent:some-slot" },
    ...c6,
  });
  assert.equal(denied, 1);
  assert.match(c6.text(), /CRED_DENIED/);
});

test("cli: env --style cmd 产出 set \"K=V\"（Windows 启动脚本用）", async () => {
  const { env, key } = setup();
  fs.writeFileSync(key, "postgres://u:p@h:5432/db?schema=fleet");
  await runCredCommand(["set", "cred-store", "--kind", "url", "--file", key], { env, ...capture() });
  const c = capture();
  assert.equal(await runCredCommand(["env", "cred-store", "--name", "FACET_WORK_STORE_URL", "--style", "cmd"], { env, ...c }), 0);
  const line = c.text();
  assert.ok(line.startsWith('set "FACET_WORK_STORE_URL=postgres://u:p@h:5432/db?schema=fleet"'));
  assert.ok(line.trimEnd().length === 'set "FACET_WORK_STORE_URL=postgres://u:p@h:5432/db?schema=fleet"'.length);
});

test("cli: 不认识的身份写不进（bootstrap 只给本机人类账号）", async () => {
  const { env, key } = setup();
  fs.writeFileSync(key, "tok");
  const c = capture();
  const code = await runCredCommand(["set", "cred-x", "--kind", "token", "--file", key], {
    env: { ...env, FACET_CRED_PRINCIPAL: "service:tide" },
    ...c,
  });
  assert.equal(code, 1);
  assert.match(c.text(), /CRED_DENIED/);
});

test("cli: 作为子进程直接运行时真的会执行（main 判定回归）", async () => {
  const { execFile } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const cliPath = fileURLToPath(new URL("../facet/cli/cred-commands.mjs", import.meta.url));
  const out = await new Promise((resolve, reject) => {
    execFile(process.execPath, [cliPath, "--help"], { env: { ...process.env, FACET_CRED_DIR: os.tmpdir() } }, (err, stdout) => {
      if (err) reject(err);
      else resolve(String(stdout));
    });
  });
  assert.match(out, /usage: facet cred/, "直接运行必须打印用法，而不是静默退出");
});
