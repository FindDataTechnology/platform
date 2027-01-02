// 宿主路由入清单盘点脚本（scripts/rbac-host-inventory.mjs）的契约测试：
// 对应蓝图故事 us-rbac-host-routes-inventory A1——
//   · 运行 node scripts/rbac-host-inventory.mjs 输出 HOST_INVENTORY 汇总行；
//   · 扫描结果可重复（同 method+path 去重、重复扫描一致）；
//   · 已入清单的 /api/acp-chat 与 /api/packs 写路由全部算作已映射。
// 注：蓝图里的 total/reads/writes 是 2026-12-25 首次盘点快照；后续新增路由或收编
// 映射会改变具体数字，因此这里锁定「CLI 输出与扫描统计自洽 + 关键服务全映射」，
// 不硬编码历史总数。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { extractFileRoutes, groupRoutes, scanHost, summarizeRoutes } from "../scripts/rbac-host-inventory.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function runCli(args = []) {
  const out = spawnSync(process.execPath, [path.join(ROOT, "scripts", "rbac-host-inventory.mjs"), ...args], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(out.status, 0, out.stderr);
  return out.stdout;
}

function parseSummary(line) {
  const m = String(line).match(/^HOST_INVENTORY total=(\d+) reads=(\d+) writes=(\d+) mappedWrites=(\d+) unmappedWrites=(\d+)$/);
  assert.ok(m, `汇总行格式不符：${line}`);
  const [, total, reads, writes, mappedWrites, unmappedWrites] = m.map(Number);
  return { total, reads, writes, mappedWrites, unmappedWrites };
}

test("宿主扫描覆盖 facet/server 路由且基线可重复", () => {
  const routes = scanHost();
  assert.ok(routes.length >= 500, `路由数过少：${routes.length}`);
  assert.ok(routes.some((r) => r.method === "POST" && r.path.startsWith("/api/")));
  assert.ok(routes.some((r) => r.method === "GET" && r.path.startsWith("/api/")));
  assert.ok(routes.some((r) => r.file.startsWith("facet/")), "应扫到 facet/ 下的路由");
  assert.ok(routes.some((r) => r.file.startsWith("server/")), "应扫到 server/ 下的路由");
  const keys = routes.map((r) => `${r.method} ${r.path}`);
  assert.equal(new Set(keys).size, keys.length, "同一 method+path 应只计一次");
  assert.deepEqual(scanHost(), routes, "重复扫描应得到同一基线");
});

test("已入清单的 acp-chat 与 packs 写路由全部识别为已映射", () => {
  const routes = scanHost();
  const groups = new Map(groupRoutes(routes).map((g) => [g.service, g]));
  const acp = groups.get("/api/acp-chat");
  assert.ok(acp, "缺少 /api/acp-chat 分组");
  assert.ok(acp.writes >= 24, `/api/acp-chat 写路由少于基线 24：${acp.writes}`);
  assert.equal(acp.unmappedWrites, 0);
  assert.equal(acp.mappedWrites, acp.writes);
  const packs = groups.get("/api/packs");
  assert.ok(packs, "缺少 /api/packs 分组");
  assert.equal(packs.writes, 1);
  assert.equal(packs.mappedWrites, 1);
  assert.equal(packs.unmappedWrites, 0);
});

test("CLI 输出 HOST_INVENTORY 汇总行且与扫描统计一致", () => {
  const stdout = runCli();
  const totals = parseSummary(stdout.split(/\r?\n/)[0]);
  const routes = scanHost();
  const expected = summarizeRoutes(routes);
  assert.deepEqual(totals, expected);
  assert.equal(totals.reads + totals.writes, totals.total);
  assert.equal(totals.mappedWrites + totals.unmappedWrites, totals.writes);
  const groupSum = groupRoutes(routes).reduce(
    (acc, g) => ({
      total: acc.total + g.reads + g.writes,
      reads: acc.reads + g.reads,
      writes: acc.writes + g.writes,
      mappedWrites: acc.mappedWrites + g.mappedWrites,
      unmappedWrites: acc.unmappedWrites + g.unmappedWrites,
    }),
    { total: 0, reads: 0, writes: 0, mappedWrites: 0, unmappedWrites: 0 },
  );
  assert.deepEqual(groupSum, expected, "分组统计应加总回汇总统计");
});

test("路由提取支持默认挂载、同文件常量与 for-of 模板展开", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rbac-host-inventory-"));
  const file = path.join(dir, "routes-fixture.js");
  const tplOpen = `\${`;
  try {
    fs.writeFileSync(
      file,
      [
        'export const RELAY_PREFIX = "/api/relay/";',
        'export function registerDemoRoutes(app, ctx, { mount = "/api/demo" } = {}) {',
        "  const router = express.Router();",
        "  app.use(mount, guard, router);",
        '  router.post("/items", handler);',
        `  app.post(\`${tplOpen}RELAY_PREFIX}send\`, handler);`,
        '  for (const gesture of ["accept", "ignore"]) {',
        `    app.post(\`/api/gestures/${tplOpen}gesture}\`, handler);`,
        "  }",
        '  const BASE = "/api/wrapped";',
        "  const route = (method, path, handler) => app[method](path, (req, res) => handler(req, res));",
        '  route("post", `${BASE}/items`, handler);',
        '  route("get", `${BASE}/items`, handler);',
        "}",
      ].join("\n"),
    );
    const routes = extractFileRoutes(file).map((r) => `${r.method} ${r.path}`).sort();
    assert.deepEqual(routes, [
      "GET /api/wrapped/items",
      "POST /api/demo/items",
      "POST /api/gestures/accept",
      "POST /api/gestures/ignore",
      "POST /api/relay/send",
      "POST /api/wrapped/items",
    ]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI --service / --json 可按服务查看已映射写路由", () => {
  const acp = parseSummary(runCli(["--service", "/api/acp-chat"]).split(/\r?\n/)[0]);
  assert.ok(acp.writes >= 24, `acp-chat 写路由过少：${acp.writes}`);
  assert.equal(acp.mappedWrites, acp.writes);
  assert.equal(acp.unmappedWrites, 0);

  const packsOut = runCli(["--service", "/api/packs"]);
  const packs = parseSummary(packsOut.split(/\r?\n/)[0]);
  assert.equal(packs.writes, 1);
  assert.equal(packs.mappedWrites, 1);
  assert.equal(packs.unmappedWrites, 0);
  assert.match(packsOut, /\/api\/packs\s+read=\s*\d+ write=\s*1 mapped=\s*1 unmapped=\s*0/);

  const json = JSON.parse(runCli(["--json"]));
  assert.deepEqual(json.totals, summarizeRoutes(scanHost()));
  assert.equal(json.routes.length, json.totals.total);
  assert.ok(json.groups.length >= 100, `分组数过少：${json.groups.length}`);
});
