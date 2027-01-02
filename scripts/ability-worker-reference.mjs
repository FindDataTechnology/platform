#!/usr/bin/env node
// ── 参考 worker：证明"云端 ability 真能干活"（不是起个空转进程）────────────────
//
// 这个 worker 不是产品能力本体，而是**通道的参照实现**：真进程、真行分隔 JSON 协议、
// 真结果。接入真能力时换的是工具映射，不是协议。
//
// 工具：
//   echo     {text}            → { text }
//   describe {}                → { workerPid, uptimeMs, tools }
//   count    {n}               → { counted: n }（用于验证"重件跑在云端"这类耗时活）
//   fail     {message}         → 故意失败，验证 ability_tool_error 可区分
//   sleep    {ms}              → 超过请求超时，验证 ability_invoke_timeout
//
// 纪律：未知工具一律 ability_tool_not_found，且不执行任何东西。

const START = Date.now();
const TOOLS = ["echo", "describe", "count", "fail", "sleep"];

function handle({ tool, args }) {
  switch (tool) {
    case "echo":
      return { text: args?.text ?? "" };
    case "describe":
      return { workerPid: process.pid, uptimeMs: Date.now() - START, tools: TOOLS };
    case "count": {
      const n = Number(args?.n ?? 0);
      if (!Number.isFinite(n) || n < 0 || n > 5_000_000) throw new Error("n 必须是 0..5000000 的数字");
      let counted = 0;
      for (let i = 0; i < n; i += 1) counted += 1;
      return { counted };
    }
    case "fail":
      throw new Error(args?.message || "故意失败");
    case "sleep": {
      const ms = Number(args?.ms ?? 0);
      const end = Date.now() + (Number.isFinite(ms) ? ms : 0);
      while (Date.now() < end) {
        // 故意阻塞：用来验证超时会被真处理
      }
      return { sleptMs: ms };
    }
    default: {
      const err = new Error(`未知工具：${tool}`);
      err.code = "ability_tool_not_found";
      throw err;
    }
  }
}

function write(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let idx = buffer.indexOf("\n");
  while (idx >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    idx = buffer.indexOf("\n");
    if (!line) continue;
    let req = null;
    try {
      req = JSON.parse(line);
    } catch {
      continue;
    }
    if (req?.schema !== "ability-worker-request/1") continue;
    try {
      const result = handle(req);
      write({ schema: "ability-worker-response/1", id: req.id, ok: true, result });
    } catch (err) {
      write({
        schema: "ability-worker-response/1",
        id: req.id,
        ok: false,
        code: err?.code || "ability_tool_error",
        message: String(err?.message || err),
      });
    }
  }
});

process.stdin.on("end", () => process.exit(0));
