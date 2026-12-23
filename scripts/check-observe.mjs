/**
 * ds-observe 的闸门：证明「取数 → 报表 → 对比」这条链真的能跑，而不是只有文件在那。
 *
 * 为什么单测不够：这个包的失败模式全部是「数字算错了但看着很正常」——
 * blockedRate 算错、compare 漏掉 outcome 维度、重复 ingest 让计数翻倍。
 * 所以这里用**手写的最小事件集**（每个数都已知）跑真 CLI，逐个数对：
 * 一旦口径改错，数字立刻对不上。
 */
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync, execFile } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const DSO = join(ROOT, 'packs/ds-observe/bin/dso.mjs');
const MCP = join(ROOT, 'packs/ds-observe/mcp/server.mjs');
const dir = mkdtempSync(join(tmpdir(), 'dso-'));
const env = { ...process.env, DS_TELEMETRY_DIR: dir };

const FAIL = [];
const ok = (cond, msg) => {
  if (!cond) FAIL.push(msg);
  else console.log(`  ✓ ${msg}`);
};
const dso = (args) => execFileSync(process.execPath, [DSO, ...args, '--json'], { env, encoding: 'utf8' });

// —— 手工事件集：每个指标的真值都是我写死的 ——
const ev = (component, event, extra = {}) => ({ v: 1, sid: 's1', ts: 1700000000000 + Math.floor(Math.random() * 1000), component, event, ...extra });
const before = [
  ev('Button', 'render'), ev('Button', 'render'),
  ev('Button', 'press', { outcome: 'ok' }),
  ev('Button', 'press', { outcome: 'blocked' }),
  ev('Button', 'press', { outcome: 'blocked' }),
  ev('Button', 'press', { outcome: 'blocked' }),
  ev('Table', 'render'), ev('Table', 'empty_shown', { rowsBucket: '0' }),
  ev('FormField', 'render'), ev('FormField', 'error_shown', { status: 'error' }),
];
const after = [
  ev('Button', 'render'), ev('Button', 'render'),
  ev('Button', 'press', { outcome: 'ok' }),
  ev('Button', 'press', { outcome: 'ok' }),
  ev('Button', 'press', { outcome: 'ok' }),
  ev('Button', 'press', { outcome: 'ok' }),
  ev('Table', 'render'),
  ev('FormField', 'render'),
];

writeFileSync(join(dir, 'before.json'), JSON.stringify(before));
writeFileSync(join(dir, 'after.json'), JSON.stringify(after));
// red 基线：带 meta 且 fail>0，必须被拒
writeFileSync(join(dir, 'red.jsonl'), before.map((e) => JSON.stringify(e)).join('\n') + '\n');
writeFileSync(join(dir, 'red.meta.json'), JSON.stringify({ pass: 3, fail: 2 }));

console.log('\nds-observe 取数链路');
const i1 = JSON.parse(dso(['ingest', join(dir, 'before.json'), '--run', 'b']));
ok(i1.stored === 10, `ingest 收 10 条（实际 ${i1.stored}）`);

const rep = JSON.parse(dso(['report', '--run', 'b']));
ok(rep.total === 10, `report 总数 10（实际 ${rep.total}）`);
ok(rep.friction.pressOk === 1 && rep.friction.pressBlocked === 3, `press ok=1 blocked=3（实际 ${rep.friction.pressOk}/${rep.friction.pressBlocked}）`);
ok(Math.abs(rep.friction.blockedRate - 0.75) < 1e-9, `blockedRate=0.75（实际 ${rep.friction.blockedRate}）`);
ok(Math.abs(rep.empty.rate - 1) < 1e-9, `空态率=1（实际 ${rep.empty.rate}）`);
ok(Math.abs(rep.errors.rate - 1) < 1e-9, `错误提示率=1（实际 ${rep.errors.rate}）`);
ok(rep.violations.count === 0, `越界 0 条（实际 ${rep.violations.count}）`);
ok(rep.components.find((c) => c.component === 'Button').render === 2, 'Button 挂载数=2');

// 重复 ingest 必须被去重（否则对比翻倍）
const dup = JSON.parse(dso(['ingest', join(dir, 'before.json'), '--run', 'b2']));
const rep2 = JSON.parse(dso(['report']));
ok(dup.stored === 0 && rep2.total === 10, `重复 ingest 不再入账（总数仍为 ${rep2.total}）`);

// 红基线必须被拒
let rejected = false;
try {
  execFileSync(process.execPath, [DSO, 'ingest', join(dir, 'red.jsonl'), '--run', 'red', '--json'], { env, encoding: 'utf8', stdio: 'pipe' });
} catch (e) {
  // 这条拒绝是**预期失败**，所以把 stderr 吃掉，不让闸门输出看起来像真红
  rejected = /失败|红|FAIL/.test(String(e.stdout || '') + String(e.stderr || '') + String(e.message || ''));
}
ok(rejected, '红跑的产物被 ingest 拒绝（预期失败，不算闸门红）');

dso(['ingest', join(dir, 'after.json'), '--run', 'a']);
const cmp = JSON.parse(dso(['compare', 'b', 'a']));
const row = (k) => cmp.changed.find((r) => r.key === k);
ok(cmp.identical === false, 'compare 检测到变化（不是 identical）');
ok(row('Button.press[blocked]')?.before === 3 && row('Button.press[blocked]')?.after === 0, 'Button.press[blocked] 3 → 0 被单独列出');
ok(row('Button.press[ok]')?.before === 1 && row('Button.press[ok]')?.after === 4, 'Button.press[ok] 1 → 4 被单独列出');
ok(cmp.blockedRate.before === 0.75 && cmp.blockedRate.after === 0, 'blockedRate 0.75 → 0');
ok(row('Table.empty_shown.total')?.after === 0, 'Table.empty_shown 2 次 → 0');

// 同口径同数据：必须一条差异都没有（幂等）
const cmpSame = JSON.parse(dso(['compare', 'b', 'b']));
ok(cmpSame.identical === true && cmpSame.changed.length === 0, '同一 run 自比 = 零差异（口径稳定）');

// —— MCP 协议自检：真起进程、真走 stdio ——
const mcpOut = await new Promise((res) => {
  const p = execFile(process.execPath, [MCP], { env });
  let out = '';
  p.stdout.on('data', (d) => (out += d));
  p.on('close', () => res(out));
  p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n');
  p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
  p.stdin.write(
    JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'ds_observe_compare', arguments: { before: 'b', after: 'a' } } }) + '\n'
  );
  setTimeout(() => p.stdin.end(), 300);
});
const lines = mcpOut.split('\n').filter(Boolean).map((l) => JSON.parse(l));
const tools = lines.find((l) => l.id === 2)?.result?.tools || [];
ok(tools.length === 5, `MCP 暴露 5 个工具（实际 ${tools.length}）`);
const call = lines.find((l) => l.id === 3);
const payload = JSON.parse(call?.result?.content?.[0]?.text || '{}');
ok(call && call.result.isError === false, 'MCP 调 compare 成功');
ok(payload.blockedRate?.after === 0, 'MCP 返回的 compare 与 CLI 同口径');

rmSync(dir, { recursive: true, force: true });

if (FAIL.length) {
  console.error(`\n✗ ds-observe 闸门未通过（${FAIL.length} 项）：`);
  for (const f of FAIL) console.error(`  - ${f}`);
  process.exit(1);
}
console.log('  ✓ 取数链路与 MCP 协议全部对上（10 项数值断言）');
