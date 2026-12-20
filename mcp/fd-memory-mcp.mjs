#!/usr/bin/env node
// 永忆（fd-memory）本地 MCP 入口：`yongyi serve` 同时提供 /mcp（streamable-http）。
// 存在意义是让「本地形态」用与其他 MCP 条目同形的 stdio 模板表达。
// env：FD_MEMORY_PORT（缺省 49375）、FD_MEMORY_DATA。
import { spawn } from "node:child_process";

const port = process.env.FD_MEMORY_PORT || "49375";
console.error(`fd-memory-mcp: starting yongyi serve on :${port} — MCP endpoint http://127.0.0.1:${port}/mcp`);
const child = spawn("yongyi", ["serve", "--port", port], { stdio: "inherit", env: process.env });
child.on("error", (e) => {
  console.error(`fd-memory-mcp: yongyi not found (${e.message}) — install 永忆 or use the cloud form`);
  process.exit(1);
});
child.on("exit", (c) => process.exit(c ?? 0));
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));
