// 数据面演示的"回归锁"：演示本身不是断言，脚本退出码才是。
//
// 为什么要这一层：scripts/ability-data-face-demo.mjs 的价值在于**真的量**（8.6MB 的库回 0.9KB、
// 不调用时 0 个 worker、再调用是新 pid）。它在 CI 里必须能被一个断言盯住，否则哪天
// "按需不常驻"退化成"常驻"，演示照样打印一堆 ✓ 而没人看输出。
//
// 这里只做一件事：把演示当子进程跑完，要求 12/12 且退出码 0，任何一项不成立就是红。
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function runDemo() {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, "scripts/ability-data-face-demo.mjs")], {
      cwd: ROOT,
      env: { ...process.env, HOME: process.env.HOME || "/tmp" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (b) => (out += String(b)));
    child.stderr.on("data", (b) => (out += String(b)));
    child.on("close", (code) => resolve({ code, out }));
  });
}

test("数据面演示 12/12：只给结果、按需起、释放后归零", async () => {
  const { code, out } = await runDemo();
  const failures = out.split("\n").filter((l) => l.startsWith("✗"));
  assert.deepEqual(failures, [], `演示里有不成立的项：\n${out}`);
  assert.match(out, /12\/12 项成立/, `演示没有跑到 12/12：\n${out}`);
  assert.equal(code, 0, `演示退出码应为 0：\n${out}`);
});
