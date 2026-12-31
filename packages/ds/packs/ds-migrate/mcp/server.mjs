#!/usr/bin/env node
/**
 * ds-migrate 的 MCP 入口（stdio，零依赖，不引 @modelcontextprotocol/sdk）。
 *
 * 为什么不引 SDK：这个包要能被任何 harness（Claude Code / Codex / Cursor / 自研）直接挂上。
 * MCP 的 stdio 协议就是「一行一条 JSON-RPC」，引一个 SDK 换来的只有 5MB node_modules 和一次
 * 版本漂移的机会。协议窄、稳定，自己写 100 行比维护依赖划算。
 *
 * 用法（在 harness 的 mcp 配置里）：
 *   { "command": "node", "args": ["<repo>/packs/ds-migrate/mcp/server.mjs"] }
 *
 * 六个工具 == 六条 dsm 命令，参数统一 { root?: string, file?: string, dry?: boolean }。
 * 工具只负责「跑命令 + 把结构化结果吐回去」，判定逻辑一律在 dsm.mjs 里，
 * 不许在这里出现第二套实现 —— 那是所有协议适配层最后都会烂掉的地方。
 */
import { createInterface } from 'node:readline';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const DSM = resolve(HERE, '..', 'bin', 'dsm.mjs');
const PROTOCOL = '2024-11-05';

const run = (args) =>
  new Promise((res) => {
    execFile(process.execPath, [DSM, ...args, '--json'], { maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err && !stdout) return res({ ok: false, error: String(stderr || err.message).slice(0, 4000) });
      try {
        res({ ok: !err, exitCode: err?.code ?? 0, data: JSON.parse(stdout) });
      } catch {
        // dsm 的 verify 会用非零码表达「闸门红」，但 JSON 仍然是完整的 —— 解析失败才算真错
        res({ ok: false, error: `dsm 输出不是 JSON：${stdout.slice(0, 500)}` });
      }
    });
  });

const ROOT_SCHEMA = {
  type: 'object',
  properties: {
    root: { type: 'string', description: '项目根目录（绝对路径或相对当前工作目录），默认当前目录' },
    file: { type: 'string', description: '只处理这一个文件（相对 root 的路径）' },
    dry: { type: 'boolean', description: '只看不改，migrate 用' },
  },
};

const TOOLS = [
  { name: 'dsm_scan', cmd: 'scan', desc: '清点项目里哪些文件用了 antd、用了哪些组件、还有多少原生控件。迁移前第一步。' },
  { name: 'dsm_plan', cmd: 'plan', desc: '出迁移计划：每个文件的逐元素动作、阻塞项（带行号与理由）、工时估算。不改代码。' },
  { name: 'dsm_migrate', cmd: 'migrate', desc: '只改「全自动」的文件，有任一阻塞项的文件整文件跳过。改完必须调 dsm_verify。' },
  { name: 'dsm_verify', cmd: 'verify', desc: '对已迁移文件跑 lint-ast + 整个项目跑 tsc。exitCode 非 0 就是闸门红，别自称完成。' },
  { name: 'dsm_status', cmd: 'status', desc: '读台账：每个文件停在哪一步、试过几次、卡在什么。' },
  { name: 'dsm_report', cmd: 'report', desc: '生成 Markdown 迁移报告（台账摘要 + 逐文件表格）。' },
];

const buildArgs = (cmd, a = {}) => {
  const out = [cmd];
  if (a.root) out.push('--root', String(a.root));
  if (a.file) out.push('--file', String(a.file));
  if (a.dry) out.push('--dry');
  return out;
};

const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');

async function handle(req) {
  const { id, method, params } = req;
  if (method === 'initialize') {
    return { jsonrpc: '2.0', id, result: { protocolVersion: PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: 'ds-migrate', version: '1.0.0' } } };
  }
  if (method === 'notifications/initialized' || method === 'initialized') return null;
  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: TOOLS.map((t) => ({ name: t.name, description: t.desc, inputSchema: ROOT_SCHEMA })) },
    };
  }
  if (method === 'tools/call') {
    const t = TOOLS.find((x) => x.name === params?.name);
    if (!t) return { jsonrpc: '2.0', id, error: { code: -32602, message: `未知工具 ${params?.name}` } };
    const r = await run(buildArgs(t.cmd, params?.arguments));
    const text = r.ok ? JSON.stringify(r.data, null, 2) : `失败：${r.error}`;
    return {
      jsonrpc: '2.0',
      id,
      result: {
        // 闸门红（verify 失败）也是一条有效结果，不抛协议错误 —— 让 agent 看到红在哪，而不是「工具崩了」
        isError: !r.ok && !r.data,
        content: [{ type: 'text', text }],
      },
    };
  }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} };
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `未实现的方法 ${method}` } };
}

const rl = createInterface({ input: process.stdin });
rl.on('line', async (line) => {
  const s = line.trim();
  if (!s) return;
  let req;
  try {
    req = JSON.parse(s);
  } catch {
    return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON 解析失败' } });
  }
  const res = await handle(req);
  if (res) send(res);
});
