// probe-tombstone-restart.mjs —— 验证岗补充探针（openspec: audit-ledger-plugin, ac-pad-2）
//
// 与 test/audit-ledger-plugin.test.mjs 的分工：那份在同一宿主实例内证明「remove → 404」；
// 这份证明**跨进程/跨宿主实例**也成立——墓碑落了盘（tombstones.json），新起的宿主
// 从盘上重建 ownership 后仍答 404，不会因为进程重启把 /audit/* 还给 SPA 外壳。
//
// 这是真判点：真 createPluginHost、真 pack 目录、真 node:http loopback、真 express
// 语义的收尾（facet/index.js:712 的 SPA 正则：非 /api/、非 /auth/ 的 GET → 200 index.html）。
//
// 复跑：node openspec/changes/audit-ledger-plugin/notes/probe-tombstone-restart.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = fileURLToPath(new URL("../../../../../", import.meta.url));
const PACK_DIR = path.join(REPO, "packs", "audit-ledger");
const { createPluginHost } = await import(pathToFileURL(path.join(REPO, "facet", "plugin-host.js")).href);

const SPA_RE = /^\/(?!api\/|auth\/).*/; // facet/index.js:712 的正则，逐字抄

/** 与 facet/index.js 的收尾同形：/api/ 与 /auth/ 之外一律 200 index.html。 */
function coreTail(req, res) {
  const url = new URL(req.url, "http://x");
  if (req.method === "GET" && SPA_RE.test(url.pathname)) {
    res.statusCode = 200;
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.end("<!doctype html><html><body>facet shell</body></html>");
    return;
  }
  res.statusCode = 404;
  res.end("core 404");
}

function serve(host) {
  const mw = host.middleware();
  const server = http.createServer((req, res) => mw(req, res, () => coreTail(req, res)));
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({
      origin: `http://127.0.0.1:${server.address().port}`,
      close: () => new Promise((done) => { server.closeAllConnections?.(); server.close(done); }),
    }));
  });
}

async function hit(origin, p) {
  const res = await fetch(origin + p);
  return { status: res.status, body: await res.text(), type: res.headers.get("content-type") ?? "" };
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "audit-tombstone-probe-"));
const out = [];
const step = (name, detail) => { out.push(`[${name}] ${detail}`); console.log(out.at(-1)); };

try {
  // ── 宿主 A：装 → 200 / 卸载 → 404 ────────────────────────────────────────
  const hostA = createPluginHost({ root, operator: () => "probe" });
  await hostA.open();
  hostA.install({ source: PACK_DIR });
  const srvA = await serve(hostA);
  try {
    const up = await hit(srvA.origin, "/audit/events");
    assert.equal(up.status, 200);
    const rows = JSON.parse(up.body);
    step("A.install", `GET /audit/events → 200, rows=${rows.length}, first.action=${rows[0]?.action}, hash=${String(rows[0]?.declarationHash).slice(0, 12)}`);

    hostA.remove("audit");
    const gone = await hit(srvA.origin, "/audit/events");
    assert.equal(gone.status, 404);
    assert.match(gone.body, /is not installed/);
    step("A.remove", `GET /audit/events → 404, body=${gone.body}`);

    // 反证：非插件路径仍掉进 SPA 外壳（宿主不是把所有请求都吃了）
    const shell = await hit(srvA.origin, "/plaza");
    assert.equal(shell.status, 200);
    assert.match(shell.type, /text\/html/);
    step("A.control", `GET /plaza（非插件路径）→ ${shell.status} ${shell.type}（SPA 外壳仍在，宿主未吞全站）`);

    const graveFile = path.join(root, "tombstones.json");
    assert.ok(fs.existsSync(graveFile), "墓碑必须落盘");
    step("A.tombstone", `tombstones.json = ${fs.readFileSync(graveFile, "utf8").trim()}`);
  } finally {
    await srvA.close();
    await hostA.close();
  }

  // ── 宿主 B：同 root 重新起（进程重启语义）→ 404 仍然成立 ────────────────
  const hostB = createPluginHost({ root, operator: () => "probe" });
  await hostB.open();
  const srvB = await serve(hostB);
  try {
    assert.deepEqual(hostB.list(), [], "卸载后注册表是空的");
    const goneAfterRestart = await hit(srvB.origin, "/audit/events");
    assert.equal(goneAfterRestart.status, 404, `重启后墓碑必须仍认领命名空间，实际 ${goneAfterRestart.status}: ${goneAfterRestart.body.slice(0, 120)}`);
    assert.match(goneAfterRestart.body, /is not installed/);
    step("B.restart", `新宿主（同 root，注册表空）GET /audit/events → ${goneAfterRestart.status}，body=${goneAfterRestart.body}`);

    // 重装 → 墓碑清除 → 200
    hostB.install({ source: PACK_DIR });
    const back = await hit(srvB.origin, "/audit/events");
    assert.equal(back.status, 200);
    const graves = JSON.parse(fs.readFileSync(path.join(root, "tombstones.json"), "utf8"));
    assert.equal(graves.tombstones.some((g) => g.id === "audit"), false, "重装要清墓碑");
    step("B.reinstall", `重装后 GET /audit/events → ${back.status}；tombstones=[${graves.tombstones.map((g) => g.id).join(",")}] 已无 audit`);
  } finally {
    await srvB.close();
    await hostB.close();
  }

  console.log("\nPROBE PASS（4 步：装 200 / 卸 404 / 重启仍 404 / 重装回 200；外加反证 /plaza 仍 200 SPA）");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
