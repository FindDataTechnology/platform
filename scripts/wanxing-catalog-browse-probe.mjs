#!/usr/bin/env node
// ── us-wx-catalog-browse 真跑探针（vaas-wanxing MCP + 万星公开目录面）──────────
//
// 用法：node scripts/wanxing-catalog-browse-probe.mjs <root> <acc-wx-1|acc-wx-2>
//
//   acc-wx-1：<root> = 兄弟仓 fd-caas（vaas MCP 服务实现，mcp-server/）。
//     用其 mcp-server 的 fastmcp 真实客户端（in-memory MCP 协议）列出工具并调
//     models_voices，真读 voices_manifest.json + lane_health，断言返回的语音模型
//     列表逐条含模型标识（公开字段 public_model）、音色标识（voices[].id）与
//     定价说明（price_note）三类字段，且工具确实注册在 VAAS MCP 服务上。
//
//   acc-wx-2：<root> = 兄弟仓 fd-wanxing（wanxing-facade 公开目录面实现）。
//     加载真实 wanxing-facade 的 createA2aFace（真实 Express 路由 + 真实 SQLite
//     账本，回环 127.0.0.1，不触网、不读本机凭据），渲染一份含「模型/语音/生成」
//     三类服务的公开目录：
//       · GET /api/wanxing/v1/agents?facets=1 → facets.categories 汇总三类计数；
//       · GET /api/wanxing/v1/agents?category=<类别> → 服务端过滤逐类只返回该类，
//         facets 汇总保持未过滤全量；未知类别 0 条；
//       · 每条服务可展开：按 slug 精确读详情行（详情页数据源），agent-card
//         给出 A2A 调用入口 url（.../api/wanxing/v1/a2a/<slug>）；
//       · 目录页/详情页视图源码：类别 chips 来自 facets.categories 并接
//         category 查询参数；详情页渲染「A2A 调用」curl 样例。
//
// 找不到实现或断言失败时非零退出；不读取本机凭据、不触网（仅 127.0.0.1）。

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const rootArg = process.argv[2];
const scenario = process.argv[3];
if (!rootArg || !scenario) {
  console.error("usage: node scripts/wanxing-catalog-browse-probe.mjs <root> <acc-wx-1|acc-wx-2>");
  process.exit(2);
}
const root = path.resolve(rootArg);

function gitShortHead(dir) {
  try {
    return execFileSync("git", ["-C", dir, "rev-parse", "--short", "HEAD"], {
      encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "unknown";
  }
}

// ── acc-wx-1：vaas-wanxing MCP · models_voices ─────────────────────────────
// 子进程里用 fastmcp 客户端连真实 VAAS MCP app（in-memory），列工具并调用
// models_voices；只把一行带 marker 的 JSON 读回 Node 侧做字段断言。
const MODELS_VOICES_PY = `
import asyncio
import json
import sys

sys.path.insert(0, ".")

from fastmcp import Client
from mcp_server.main import mcp


async def run():
    async with Client(mcp) as client:
        tools = await client.list_tools()
        names = sorted(t.name for t in tools)
        res = await client.call_tool("models_voices", {})
        data = res.structured_content
        if data is None:
            data = json.loads(res.content[0].text)
        return {
            "listed": "models_voices" in names,
            "tool_count": len(names),
            "is_error": bool(getattr(res, "is_error", False)),
            "result": data,
        }


print("WANXING_CATALOG_BROWSE_MODELS_VOICES " + json.dumps(asyncio.run(run()), ensure_ascii=False))
`;

function resolveCaasPython(serverDir) {
  const local = path.join(serverDir, ".venv", "bin", "python");
  const candidates = [
    process.env.FD_CAAS_PYTHON,
    existsSync(local) ? local : null,
    "python3",
  ].filter(Boolean);
  for (const py of candidates) {
    const probe = spawnSync(py, ["-c", "import fastmcp, pydantic"], {
      cwd: serverDir, encoding: "utf8", timeout: 60_000, stdio: ["ignore", "pipe", "pipe"],
    });
    if (probe.status === 0) return py;
  }
  throw new Error(`fd-caas mcp-server 无可用 Python（缺 fastmcp/pydantic）：已试 ${candidates.join(", ")}`);
}

function runModelsVoicesProbe() {
  const serverDir = path.join(root, "mcp-server");
  const generateFile = path.join(serverDir, "mcp_server", "tools", "generate.py");
  const manifestFile = path.join(serverDir, "mcp_server", "generators", "voices_manifest.json");
  for (const f of [generateFile, manifestFile]) {
    assert.ok(existsSync(f), `fd-caas vaas MCP 实现缺失：${f}`);
  }
  const generateSrc = readFileSync(generateFile, "utf8");
  assert.ok(/def models_voices\s*\(/.test(generateSrc), `fd-caas generate.py 缺 models_voices 实现：${generateFile}`);

  const py = resolveCaasPython(serverDir);
  const proc = spawnSync(py, ["-"], {
    cwd: serverDir,
    input: MODELS_VOICES_PY,
    encoding: "utf8",
    timeout: 120_000,
    maxBuffer: 8 * 1024 * 1024,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const stdout = proc.stdout || "";
  const stderr = proc.stderr || "";
  if (proc.status !== 0) {
    throw new Error(`fd-caas models_voices MCP 调用失败（exit=${proc.status}）：${(stderr || stdout).slice(-800)}`);
  }
  const line = stdout.split("\n").find((l) => l.startsWith("WANXING_CATALOG_BROWSE_MODELS_VOICES "));
  if (!line) throw new Error(`fd-caas models_voices 未输出结果行：${(stdout || stderr).slice(-400)}`);
  const out = JSON.parse(line.slice("WANXING_CATALOG_BROWSE_MODELS_VOICES ".length));

  assert.equal(out.listed, true, "models_voices 应注册在 VAAS MCP 工具清单里");
  assert.equal(out.is_error, false, "models_voices 调用不应报错");
  const doc = out.result ?? {};
  assert.ok(doc && typeof doc === "object", "models_voices 应返回对象");
  const providers = doc.providers && typeof doc.providers === "object" ? doc.providers : {};
  const providerNames = Object.keys(providers);
  assert.ok(providerNames.length >= 1, "models_voices 应返回至少一个 provider");

  const models = [];
  const voices = [];
  for (const [provider, block] of Object.entries(providers)) {
    assert.ok(Array.isArray(block?.models), `${provider}.models 应为数组`);
    for (const m of block.models) {
      assert.ok(typeof m.public_model === "string" && m.public_model.trim(), `${provider} 模型缺模型标识（public_model）：${JSON.stringify(m).slice(0, 200)}`);
      assert.ok(typeof m.price_note === "string" && m.price_note.trim(), `模型 ${m.public_model} 缺定价说明（price_note）`);
      assert.ok(Array.isArray(m.voices), `模型 ${m.public_model} 的 voices 应为数组`);
      models.push({ provider, model_id: m.public_model, pricing: m.price_note });
      for (const v of m.voices) {
        assert.ok(typeof v.id === "string" && v.id.trim(), `模型 ${m.public_model} 的音色缺 voice_id（voices[].id）`);
        voices.push({ provider, model_id: m.public_model, voice_id: v.id, pricing: m.price_note });
      }
    }
  }
  assert.ok(models.length >= 1, "models_voices 应返回至少一个可用模型");
  assert.ok(voices.length >= 1, "models_voices 应返回至少一个带 voice_id 的音色");
  const sample = voices[0];
  return `models_voices 经真实 fastmcp 客户端可调（tools=${out.tool_count}，listed=true）：${providerNames.length} providers / ${models.length} models / ${voices.length} voices，逐条含 model_id(public_model)/voice_id(voices[].id)/pricing(price_note)；样例 model_id=${sample.model_id} voice_id=${sample.voice_id} pricing=${sample.pricing}`;
}

// ── acc-wx-2：万星公开目录面 · 按类别可筛 + 每条可展开看调用方式 ───────────
const CATALOG = [
  { category: "模型", slug: "packs-cat-model-a", agentPath: "/packs/cat-model/deployments/a", packId: "cat-model", name: "模型服务" },
  { category: "语音", slug: "packs-cat-voice-a", agentPath: "/packs/cat-voice/deployments/a", packId: "cat-voice", name: "语音服务" },
  { category: "生成", slug: "packs-cat-gen-a", agentPath: "/packs/cat-gen/deployments/a", packId: "cat-gen", name: "生成服务" },
];

function assertViewSurfaces() {
  const catalogView = readFileSync(path.join(root, "wanxing-web/src/views/CatalogView.jsx"), "utf8");
  for (const needle of [
    "facets?.categories",
    "pickCategory",
    "category ? { category }",
    "category-badge-",
    "#/agent/",
  ]) {
    assert.ok(catalogView.includes(needle), `目录页视图缺类别筛选/详情入口表面（缺「${needle}」）`);
  }
  const detailView = readFileSync(path.join(root, "wanxing-web/src/views/AgentDetailView.jsx"), "utf8");
  for (const needle of [
    "A2A 调用",
    "curl -X POST",
    "/api/wanxing/v1/a2a/",
    "page_size=1&slug=",
    "agent-card.json",
  ]) {
    assert.ok(detailView.includes(needle), `详情页视图缺调用方式/详情数据源表面（缺「${needle}」）`);
  }
}

async function runCatalogProbe() {
  for (const rel of [
    "services/wanxing-facade/a2a.js",
    "services/wanxing-facade/core.js",
    "services/wanxing-facade/store.js",
    "wanxing-web/src/views/CatalogView.jsx",
    "wanxing-web/src/views/AgentDetailView.jsx",
  ]) {
    assert.ok(existsSync(path.join(root, rel)), `fd-wanxing 目录面实现缺失：${path.join(root, rel)}`);
  }
  if (!existsSync(path.join(root, "node_modules", "express", "package.json"))
    || !existsSync(path.join(root, "node_modules", "better-sqlite3", "package.json"))) {
    throw new Error(`fd-wanxing 依赖未安装（node_modules 缺 express/better-sqlite3）：${root}`);
  }
  const a2aSrc = readFileSync(path.join(root, "services/wanxing-facade/a2a.js"), "utf8");
  assert.ok(/export function createA2aFace\s*\(/.test(a2aSrc) && /facets/.test(a2aSrc) && /q\.category/.test(a2aSrc),
    `fd-wanxing 公开目录缺类别分面/filter 实现（facets + category 过滤）：${root}`);

  const { createWanxingStore } = await import(pathToFileURL(path.join(root, "services/wanxing-facade/store.js")).href);
  const { createWanxingCore } = await import(pathToFileURL(path.join(root, "services/wanxing-facade/core.js")).href);
  const { createA2aFace } = await import(pathToFileURL(path.join(root, "services/wanxing-facade/a2a.js")).href);
  const express = createRequire(path.join(root, "package.json"))("express");

  const tmp = mkdtempSync(path.join(tmpdir(), "wanxing-catalog-browse-"));
  const store = createWanxingStore({ file: path.join(tmp, "wanxing.db") });
  let srv = null;
  try {
    const sub2api = {
      userId: 7, email: "platform@finddata.tech", degraded: () => false,
      async probeKeyLiveness() { return { ok: true }; },
      async findUserByKey() { return null; },
      async findUserByEmail() { return { userId: 7, email: "platform@finddata.tech" }; },
      async adjustBalance() { return { ok: true }; },
    };
    const core = createWanxingCore({ store, sub2api, config: { ratePerMin: 0.1, rpmMax: 1000 } });
    const deployments = CATALOG.map(({ slug, agentPath, packId }) => ({ slug, agentPath, packId }));
    const entries = Object.fromEntries(CATALOG.map((c) => [c.slug, {
      name: c.name,
      description: `${c.name}探针：公开目录类别筛选与调用方式`,
      version: "1",
      visibility: "public",
      tags: [c.category],
      skills: [],
      capabilities: { streaming: true },
      metadata: {},
    }]));
    const face = createA2aFace({
      core,
      resolveDeployment: async (slug) => deployments.find((d) => d.slug === slug) ?? null,
      listDeployments: async () => deployments,
      hardStale: () => false,
      ensureFresh: async () => {},
      snapshotAt: () => Date.parse("2026-12-29T03:00:00.000Z"),
      report: null,
      forwardHeaders: () => ({}),
      registryFetch: async (p) => {
        const hit = deployments.find((d) => p === `/api/agents${d.agentPath}`);
        const entry = hit ? entries[hit.slug] : null;
        return new Response(entry ? JSON.stringify(entry) : "{}", { status: entry ? 200 : 404 });
      },
      usageTurnsByAgent: async () => new Map(),
      chatability: () => true,
      // 类别标签来自策展 feeders（packs browse 的 category 列），探针按验收
      // 场景字面给三类：模型 / 语音 / 生成。
      packsBrowseFetch: async () => CATALOG.map((c) => ({
        id: c.packId, version: "1", agentCount: 1, category: c.category,
      })),
      packsDetailFetch: async () => ({ manifest: {} }),
      config: { agentUrlFor: (p) => `http://upstream${p}/` },
      upstreamFetch: async () => new Response("{}", { status: 200 }),
    });
    const app = express();
    face.register(app);
    await new Promise((resolve) => { srv = app.listen(0, "127.0.0.1", resolve); });
    const base = `http://127.0.0.1:${srv.address().port}`;
    const get = async (p) => {
      const res = await fetch(`${base}${p}`);
      const text = await res.text();
      let json = null;
      try { json = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
      return { status: res.status, json, text };
    };

    // 1) 类别分面：facets.categories 汇总未过滤全量目录，三类各 1；每行带 category。
    const facetsRes = await get("/api/wanxing/v1/agents?facets=1");
    assert.equal(facetsRes.status, 200, `公开目录读取失败：${facetsRes.text}`);
    assert.equal(facetsRes.json?.total, CATALOG.length, "公开目录应列出全部三条服务");
    assert.equal(facetsRes.json?.facets?.total, CATALOG.length, "facets.total 应为未过滤全量");
    const catCounts = Object.fromEntries((facetsRes.json.facets.categories ?? []).map((c) => [c.name, c.count]));
    assert.deepEqual(catCounts, { 模型: 1, 语音: 1, 生成: 1 }, `facets.categories 应为 模型/语音/生成 各 1，实际 ${JSON.stringify(catCounts)}`);
    for (const row of facetsRes.json.agents) {
      const want = CATALOG.find((c) => c.slug === row.slug);
      assert.ok(want, `目录出现未知服务 ${row.slug}`);
      assert.equal(row.category, want.category, `服务 ${row.slug} 的 category 应为 ${want.category}`);
    }

    // 2) 按类别可筛：服务端过滤在分页之前，逐类只返回该类；facets 保持全量汇总。
    const filteredSlugs = {};
    for (const c of CATALOG) {
      const filtered = await get(`/api/wanxing/v1/agents?category=${encodeURIComponent(c.category)}&facets=1&page_size=50`);
      assert.equal(filtered.status, 200, `按类别 ${c.category} 过滤失败：${filtered.text}`);
      assert.equal(filtered.json?.total, 1, `按类别 ${c.category} 过滤应只剩 1 条，实际 ${filtered.json?.total}`);
      assert.equal(filtered.json.agents.length, 1);
      assert.equal(filtered.json.agents[0].slug, c.slug, `类别 ${c.category} 应命中 ${c.slug}`);
      assert.equal(filtered.json.agents[0].category, c.category);
      const filteredCounts = Object.fromEntries((filtered.json.facets?.categories ?? []).map((x) => [x.name, x.count]));
      assert.deepEqual(filteredCounts, { 模型: 1, 语音: 1, 生成: 1 }, "带过滤请求的 facets 仍应是未过滤全量的类别汇总（chip 行不缩水）");
      filteredSlugs[c.category] = filtered.json.agents[0].slug;
    }
    const unknown = await get(`/api/wanxing/v1/agents?category=${encodeURIComponent("不存在的类别")}&facets=1`);
    assert.equal(unknown.status, 200);
    assert.equal(unknown.json?.total, 0, "未知类别应过滤为 0 条");
    assert.deepEqual(unknown.json.agents, []);

    // 3) 每条可展开看调用方式：按 slug 精确读详情行（详情页数据源）+ agent-card 调用入口。
    const detail = [];
    for (const c of CATALOG) {
      const rowRes = await get(`/api/wanxing/v1/agents?page_size=1&slug=${encodeURIComponent(c.slug)}`);
      assert.equal(rowRes.status, 200, `按 slug 展开 ${c.slug} 失败：${rowRes.text}`);
      assert.equal(rowRes.json?.total, 1, `按 slug 展开 ${c.slug} 应只返回 1 条`);
      assert.equal(rowRes.json.agents[0].slug, c.slug);
      assert.equal(rowRes.json.agents[0].category, c.category);

      const cardRes = await get(`/api/wanxing/v1/a2a/${c.slug}/.well-known/agent-card.json`);
      assert.equal(cardRes.status, 200, `服务卡片读取失败 ${c.slug}：${cardRes.text}`);
      assert.equal(cardRes.json?.name, c.name);
      assert.equal(cardRes.json?.url, `${base}/api/wanxing/v1/a2a/${c.slug}`, `agent-card url 应为该服务的 A2A 调用入口（${c.slug}）`);
      detail.push(`${c.slug}→${cardRes.json.url}`);
    }

    // 4) 目录页/详情页视图表面：类别 chips 接 category 查询参数，详情页渲染 A2A 调用样例。
    assertViewSurfaces();

    return `公开目录 facets 三类（模型/语音/生成 各 1）→ ?category= 逐类过滤只返回该类服务（${Object.entries(filteredSlugs).map(([k, v]) => `${k}=${v}`).join(" ")}；未知类别 0 条）且 facets 保持全量 3 类；每条按 slug 展开详情行 + agent-card 调用入口（${detail.join(" ")}）；CatalogView 类别 chips→category 参数、AgentDetailView 渲染 A2A 调用 curl 样例`;
  } finally {
    if (srv) {
      srv.closeAllConnections?.();
      await new Promise((resolve) => srv.close(resolve));
    }
    try { store.close(); } catch { /* already closed */ }
    rmSync(tmp, { recursive: true, force: true });
  }
}

const RUNNERS = {
  "acc-wx-1": () => runModelsVoicesProbe(),
  "acc-wx-2": () => runCatalogProbe(),
};
const run = RUNNERS[scenario];
if (!run) {
  console.error(`unknown scenario ${scenario}`);
  process.exit(2);
}
try {
  const detail = await run();
  console.log(`ok ${scenario} (${root}@${gitShortHead(root)}): ${detail}`);
} catch (e) {
  console.error(`fail ${scenario}: ${e?.stack || e}`);
  process.exit(1);
}