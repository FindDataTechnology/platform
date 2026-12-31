#!/usr/bin/env node
/**
 * ds-observe 的 MCP 入口（stdio，零依赖）。
 *
 * 为什么这个 pack 必须是 MCP 而不是一段脚本：agent 改 UI 的循环是
 * 「取基线 → 改 → 再取 → 对比 → 决定留不留」。中间任何一步要人手贴数据，这个循环就会断，
 * 断了之后就退化成「看截图说好像好看了」——这正是我们要消灭的工作方式。
 *
 * 用法（harness 的 mcp 配置）：
 *   { "command": "node", "args": ["<repo>/packs/ds-observe/mcp/server.mjs"] }
 *
 * 五个工具 == 五条 dso 命令。判定逻辑一律在 bin/dso.mjs 与 lib/aggregate.mjs 里，
 * 这里只做协议翻译 —— 协议层里出现第二套口径，是所有适配层最后烂掉的地方。
 */
import { createInterface } from 'node:readline';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const DSO = resolve(HERE, '..', 'bin', 'dso.mjs');
const PROTOCOL = '2024-11-05';

const run = (args) =>
  new Promise((res) => {
    execFile(process.execPath, [DSO, ...args, '--json'], { maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err && !stdout) return res({ ok: false, error: String(stderr || err.message).slice(0, 4000) });
      try {
        res({ ok: !err, data: JSON.parse(stdout) });
      } catch {
        res({ ok: false, error: `dso 输出不是 JSON：${stdout.slice(0, 500)}` });
      }
    });
  });

const SCHEMAS = {
  ds_observe_ingest: {
    type: 'object',
    properties: {
      files: { type: 'array', items: { type: 'string' }, description: '事件文件（ndjson 或 json 数组），通常传 telemetry/*.jsonl' },
      run: { type: 'string', description: '这次取数的标签，比如 change-xxx-before。对比靠它，别省' },
      force: { type: 'boolean', description: '越过「红跑不许当基线」与「同文件已收过」两道检查。只在明确知道原因时用' },
    },
    required: ['files', 'run'],
  },
  ds_observe_report: {
    type: 'object',
    properties: { run: { type: 'string', description: '只看这一次取数；省略则看全部' } },
  },
  ds_observe_compare: {
    type: 'object',
    properties: {
      before: { type: 'string', description: 'before 的 run 标签，或一个事件文件路径' },
      after: { type: 'string', description: 'after 的 run 标签，或一个事件文件路径' },
    },
    required: ['before', 'after'],
  },
  ds_observe_query: {
    type: 'object',
    properties: {
      component: { type: 'string', description: '组件名，如 Button' },
      event: { type: 'string', description: '事件名，如 press / violation' },
      run: { type: 'string', description: '限定某次取数' },
      limit: { type: 'number', description: '最多返回多少条（默认 20，取最近的）' },
    },
  },
  ds_observe_status: { type: 'object', properties: {} },
};

const TOOLS = [
  { name: 'ds_observe_ingest', desc: '把组件传感事件收进本地库并打 run 标签。**任何 UI 改动之前，先收一次基线**，否则后面的对比无从谈起。' },
  { name: 'ds_observe_report', desc: '读当前报表：组件挂载数、交互事件排行、blocked 摩擦率、空态率、错误提示率、契约越界、隐私擦除。' },
  { name: 'ds_observe_compare', desc: '同口径前后对比。交付时把这里的数字贴进证据：「Button.press[blocked] 3 → 0」这种。' },
  { name: 'ds_observe_query', desc: '按组件/事件/run 检索原始事件，用来解释「这个数为什么长这样」。' },
  { name: 'ds_observe_status', desc: '看库里有哪些 run、各多少条、时间跨度。交付前确认自己引用的 run 真的存在。' },
];

const buildArgs = (name, a = {}) => {
  switch (name) {
    case 'ds_observe_ingest': {
      const out = ['ingest', ...(a.files || []).map(String), '--run', String(a.run)];
      if (a.force) out.push('--force');
      return out;
    }
    case 'ds_observe_report':
      return a.run ? ['report', '--run', String(a.run)] : ['report'];
    case 'ds_observe_compare':
      return ['compare', String(a.before), String(a.after)];
    case 'ds_observe_query': {
      const out = ['query'];
      if (a.component) out.push('--component', String(a.component));
      if (a.event) out.push('--event', String(a.event));
      if (a.run) out.push('--run', String(a.run));
      if (a.limit) out.push('--limit', String(a.limit));
      return out;
    }
    case 'ds_observe_status':
      return ['status'];
    default:
      return [];
  }
};

// 调用方（harness / head）提前关管道时别把进程炸掉：MCP 是长连接，EPIPE 属正常收尾
process.stdout.on('error', (e) => {
  if (e && e.code === 'EPIPE') process.exit(0);
});
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\n');

async function handle(req) {
  const { id, method, params } = req;
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: { protocolVersion: PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: 'ds-observe', version: '1.0.0' } },
    };
  }
  if (method === 'notifications/initialized' || method === 'initialized') return null;
  if (method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        tools: TOOLS.map((t) => ({ name: t.name, description: t.desc, inputSchema: SCHEMAS[t.name] || { type: 'object', properties: {} } })),
      },
    };
  }
  if (method === 'tools/call') {
    const t = TOOLS.find((x) => x.name === params?.name);
    if (!t) return { jsonrpc: '2.0', id, error: { code: -32602, message: `未知工具 ${params?.name}` } };
    const r = await run(buildArgs(t.name, params?.arguments));
    const text = r.ok ? JSON.stringify(r.data, null, 2) : `失败：${r.error}`;
    return {
      jsonrpc: '2.0',
      id,
      result: { isError: !r.ok, content: [{ type: 'text', text }] },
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
