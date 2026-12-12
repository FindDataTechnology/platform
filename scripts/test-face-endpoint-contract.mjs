// pack-face-references 3.4 —— 同一 face 引用：详情解析端点 === CLI 写入端点 === 目录卡片端点（逐字节）
//
// 三处同源：详情由服务端 resolveMcpReference(install) 产出；CLI 直读详情 resolvedEndpoint，
// 不本地拼 `${registry}/<name>/mcp`；目录卡片 face 条目原样取 bridge face endpoint。
// 本契约用一条桥接索引把三个生产者串起来，断言三者端点字符串严格相等。
//
// Run: node --test scripts/test-face-endpoint-contract.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const CLI = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "facet", "cli", "facet.js");
const PACK_ID = "contract-pack";
const FACE_ENDPOINT = "https://mcp.example.test/virtual/quant/mcp";

const { resolveMcpReference } = await import("../registry-bridge.js");
const { createSupplyStore } = await import("../gateway/supply-store.js");

function index() {
  return new Map([
    ["quant", { name: "quant", kind: "server", toolList: ["t1"], commercialTools: ["t1"], surfaceCountsOnly: false, endpoint: "https://mcp.example.test/quant/mcp" }],
    ["virtual-quant", { name: "virtual-quant", kind: "face", toolList: ["a1", "a2"], commercialTools: ["a1", "a2"], surfaceCountsOnly: false, endpoint: FACE_ENDPOINT, members: ["fd-quant"], aliasCount: 2 }],
  ]);
}

test("detail === CLI === card: face reference endpoint byte-identical across all three producers", async () => {
  // 1) 详情生产者：服务端 install 模式解析（gateway/packs.js:65 resolvedEndpoint）。
  const detail = resolveMcpReference({ name: "quant", face: true }, { index: index(), mode: "install" });
  assert.equal(detail.kind, "face");
  const detailEndpoint = detail.endpoint;
  assert.equal(detailEndpoint, FACE_ENDPOINT);

  // 2) 目录卡片生产者：supply-store face 条目原样取 bridge endpoint（supply-store.js:555）。
  const cardDb = path.join(await mkdtemp(path.join(tmpdir(), "contract-card-")), "packs.db");
  const store = createSupplyStore({ file: cardDb, gatewayBase: "https://mcp.example.test" });
  const faceEntry = {
    name: "quant",
    path: "virtual-quant",
    members: ["fd-quant"],
    aliases: ["a1", "a2"],
    endpoint: detailEndpoint,
  };
  const card = store.catalogMcpEntries({ faceEntries: [faceEntry] }).find((e) => e.kind === "face");
  assert.ok(card, "face card entry present");
  const cardEndpoint = card.configTemplate.url;
  assert.equal(cardEndpoint, detailEndpoint);

  // 3) CLI 生产者：编辑器配置直读详情 resolvedEndpoint（facet.js:504），不本地拼接。
  const detailDoc = {
    id: PACK_ID,
    name: "Contract Pack",
    version: 1,
    manifest: {
      skills: [],
      mcpServers: [
        { registryName: "quant", resolvedKind: detail.kind, resolvedEndpoint: detailEndpoint, resolvedToolFace: detail.toolFace },
      ],
    },
  };
  const server = http.createServer((req, res) => {
    if (req.url === `/api/packs/${PACK_ID}`) {
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(detailDoc));
    } else {
      res.writeHead(404).end("{}");
    }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;

  const home = await mkdtemp(path.join(tmpdir(), "contract-cli-"));
  try {
    await mkdir(path.join(home, ".facet"), { recursive: true });
    await writeFile(path.join(home, ".facet", "credentials.json"), JSON.stringify({ key: "wgk-good", registry: base, verifiedAt: new Date().toISOString() }), "utf8");
    await run(process.execPath, [CLI, "install", PACK_ID, "--target", "claude-code", "--registry", base, "--base", base, "--write-mcp"], {
      env: { ...process.env, FACET_HOME: home },
    });
    const claude = JSON.parse(await readFile(path.join(home, ".claude.json"), "utf8"));
    const cliEndpoint = claude.mcpServers["quant"].url;

    // 三处端点逐字节相等。
    assert.equal(cliEndpoint, detailEndpoint);
    assert.equal(cardEndpoint, detailEndpoint);
    assert.equal(cliEndpoint, cardEndpoint);
  } finally {
    server.close();
    await rm(home, { recursive: true, force: true });
    await rm(path.dirname(cardDb), { recursive: true, force: true });
  }
});
