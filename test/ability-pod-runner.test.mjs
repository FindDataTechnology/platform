import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { createPodWakeRunner, POD_RUNNER_SCHEMA } from "../lib/ability-worker-runner.js";

// 假 kubectl：不碰真集群，只做两件事——把收到的 argv 记进 argv.log，然后把 stdin 的
// 每一行 JSON 当成能力请求回一个协议响应（echo 回显、fail 报错、bye 退出）。
const FAKE_KUBECTL = `#!/usr/bin/env node
import { appendFileSync, writeFileSync } from "node:fs";
const argv = process.argv.slice(2);
appendFileSync(process.env.FAKE_ARGV_LOG, JSON.stringify(argv) + "\\n");
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let i = buf.indexOf("\\n");
  while (i >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    i = buf.indexOf("\\n");
    if (!line) continue;
    const req = JSON.parse(line);
    if (req.tool === "fail") {
      process.stdout.write(JSON.stringify({ schema: "ability-worker-response/1", id: req.id, ok: false, code: "ability_tool_error", message: "boom" }) + "\\n");
      continue;
    }
    if (req.tool === "bye") { process.exit(0); }
    process.stdout.write("worker: starting\\n");
    process.stdout.write(JSON.stringify({ schema: "ability-worker-response/1", id: req.id, ok: true, result: { echo: req.args, inPod: process.env.FAKE_POD_NAME || null } }) + "\\n");
  }
});
`;

function makeFakeKubectl() {
  const dir = mkdtempSync(path.join(tmpdir(), "fake-kubectl-"));
  const bin = path.join(dir, "kubectl");
  writeFileSync(bin, FAKE_KUBECTL);
  chmodSync(bin, 0o755);
  return { bin, argvLog: path.join(dir, "argv.log") };
}

test("pod runner 走 kubectl exec -i：argv 带上 context/namespace/container/pod/脚本", async (t) => {
  const { bin, argvLog } = makeFakeKubectl();
  process.env.FAKE_ARGV_LOG = argvLog;
  process.env.FAKE_POD_NAME = "ability-phone-0";

  const runner = createPodWakeRunner({
    pod: "ability-phone-0",
    namespace: "ability-runtime",
    context: "cheap-ts",
    container: "worker",
    script: "/app/ability-worker.mjs",
    kubectl: bin,
  });
  t.after(() => runner.stopAll());

  assert.equal(runner.schema, POD_RUNNER_SCHEMA);

  const handle = runner.start({ sessionId: "s1", meta: { ability: "phone-farm" } });
  // 假 kubectl 的握手不需要——直接发请求，验证协议与 worker 通道完全一致。
  const result = await handle.request({ tool: "echo", args: { hello: "pod" } });
  assert.deepEqual(result.echo, { hello: "pod" });
  assert.equal(result.inPod, "ability-phone-0");
  assert.equal(handle.alive(), true);

  const argv = JSON.parse(readFileSync(argvLog, "utf8").trim().split("\n")[0]);
  assert.deepEqual(argv, [
    "exec", "-i",
    "--context", "cheap-ts",
    "-n", "ability-runtime",
    "-c", "worker",
    "ability-phone-0",
    "--", "node", "/app/ability-worker.mjs",
  ]);

  // 非协议行不丢：worker 的 stdout 日志作为 notes 附在响应上。
  assert.deepEqual(result.notes, ["worker: starting"]);
  handle.stop();
});

test("pod runner 把 worker 的失败码原样上抛，不吞成通用错误", async (t) => {
  const { bin, argvLog } = makeFakeKubectl();
  process.env.FAKE_ARGV_LOG = argvLog;
  const runner = createPodWakeRunner({ pod: "p", script: "/app/ability-worker.mjs", kubectl: bin });
  t.after(() => runner.stopAll());
  const handle = runner.start({ sessionId: "s2" });
  await assert.rejects(() => handle.request({ tool: "fail", args: {} }), (err) => err.code === "ability_tool_error" && /boom/.test(err.message));
  handle.stop();
});

test("pod 通道挂掉 → 请求以 ability_worker_exited 失败（执行器据此销毁槽）", async (t) => {
  const { bin, argvLog } = makeFakeKubectl();
  process.env.FAKE_ARGV_LOG = argvLog;
  const runner = createPodWakeRunner({ pod: "p", script: "/app/ability-worker.mjs", kubectl: bin });
  t.after(() => runner.stopAll());
  const handle = runner.start({ sessionId: "s3" });
  // bye 让假 kubectl 立刻退出；退出事件后 handle 不可再用。
  await handle.request({ tool: "bye", args: {} }).catch(() => {});
  await new Promise((r) => setTimeout(r, 120));
  assert.equal(handle.alive(), false);
  await assert.rejects(() => handle.request({ tool: "echo", args: {} }), (err) => err.code === "ability_worker_exited");
});

test("缺 pod 或脚本直接拒绝构造（不让 runner 静默变成空转）", () => {
  assert.throws(() => createPodWakeRunner({ script: "/app/w.mjs" }), /requires pod/);
  assert.throws(() => createPodWakeRunner({ pod: "p" }), /requires script/);
});
