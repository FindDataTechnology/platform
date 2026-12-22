import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const ROOT = path.resolve(new URL(".", import.meta.url).pathname, "..");

test("supervisor TERM 会退出并清理 pidfile（launcher 重启能收掉旧实例）", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "tide-sup-"));
  const pidfile = path.join(dir, "slot-supervisor.pid");
  const log = path.join(dir, "supervisor.log");
  const child = spawn("bash", [path.join(ROOT, "scripts/tide-slot-supervisor.sh")], {
    env: {
      ...process.env,
      TIDE_DISPATCH_DIR: dir,
      TIDE_SLOT_SUPERVISOR_LOG: log,
      TIDE_SLOT_TARGET: "0",
      TIDE_SLOT_SUPERVISOR_INTERVAL: "1",
    },
    stdio: "ignore",
  });
  try {
    for (let i = 0; i < 50 && !existsSync(pidfile); i++) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(existsSync(pidfile), true, "supervisor 应写入 pidfile");
    child.kill("SIGTERM");
    const code = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("TERM 后 supervisor 未退出")), 4000);
      child.once("exit", (c) => { clearTimeout(timer); resolve(c); });
    });
    assert.equal(code, 0);
    assert.equal(existsSync(pidfile), false, "退出时应清理 pidfile");
  } finally {
    if (child.exitCode == null) child.kill("SIGKILL");
    rmSync(dir, { recursive: true, force: true });
  }
});