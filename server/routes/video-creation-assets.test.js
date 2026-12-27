// server/routes/video-creation-assets —— 剧创产物批次回查与重下载 REST 面
// （product-blueprints/video-creation.yaml us-jc-asset-list）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { VideoCreationAssetCatalog } from "../../lib/video-creation-asset-ledger.js";
import { registerVideoCreationAssetRoutes } from "./video-creation-assets.js";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function compilePattern(pattern) {
  const names = [];
  const source = pattern.split("/").map((seg) => {
    if (seg.startsWith(":")) {
      names.push(seg.slice(1));
      return "([^/]+)";
    }
    return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }).join("/");
  return { regex: new RegExp(`^${source}$`), names };
}

function harness(catalog) {
  const routes = { get: [], post: [] };
  const app = {
    get: (pattern, handler) => { routes.get.push({ ...compilePattern(pattern), handler }); },
    post: (pattern, handler) => { routes.post.push({ ...compilePattern(pattern), handler }); },
  };
  registerVideoCreationAssetRoutes({ app, videoCreationAssetCatalog: catalog });
  const match = (method, pathname) => {
    for (const r of routes[method] ?? []) {
      const m = r.regex.exec(pathname);
      if (!m) continue;
      const params = Object.fromEntries(r.names.map((name, i) => [name, decodeURIComponent(m[i + 1])]));
      return { handler: r.handler, params };
    }
    return null;
  };
  const call = (method, pathname, body = {}) => {
    const url = new URL(pathname, "http://127.0.0.1");
    const hit = match(method, url.pathname);
    if (!hit) {
      return { statusCode: 404, body: { ok: false, error: { code: "ROUTE_NOT_FOUND" } }, headers: {}, buffer: null };
    }
    let statusCode = 200;
    let json;
    let buffer = null;
    const headers = {};
    const res = {
      setHeader(key, value) { headers[String(key).toLowerCase()] = value; return this; },
      status(code) { statusCode = code; return this; },
      json(payload) { json = payload; return this; },
      end(payload) {
        if (payload !== undefined) buffer = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload));
        return this;
      },
    };
    hit.handler({ params: hit.params, query: Object.fromEntries(url.searchParams.entries()), body }, res);
    return { statusCode, body: json, headers, buffer };
  };
  return { routes, match, call, catalog };
}

function makeTempRoot(prefix = "vc-asset-route-") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const root = path.join(dir, "storage");
  fs.mkdirSync(path.join(root, "domain-demo", "video-creation"), { recursive: true });
  return { dir, root };
}

function writeAsset(root, filePath, bytes) {
  const target = path.join(root, ...filePath.split("/").filter(Boolean));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, bytes);
  return target;
}

test("POST 记录批次 → GET 批次列表/明细（每条 asset_id/file_path/generated_at）→ 按 file_path 重下载原字节", () => {
  const { dir, root } = makeTempRoot();
  try {
    const shot0 = "/domain-demo/video-creation/shot0.png";
    const shot1 = "/domain-demo/video-creation/shot1.png";
    const clip = "/domain-demo/video-creation/clip-i2v.mp4";
    const shot0Bytes = Buffer.concat([PNG_MAGIC, Buffer.from([1, 2, 3])]);
    const shot1Bytes = Buffer.concat([PNG_MAGIC, Buffer.from([4, 5])]);
    const clipBytes = Buffer.from("000000206674797069736f6d", "hex");
    writeAsset(root, shot0, shot0Bytes);
    writeAsset(root, shot1, shot1Bytes);
    writeAsset(root, clip, clipBytes);

    const catalog = new VideoCreationAssetCatalog({ root, catalogPath: path.join(dir, "catalog.json") });
    const { call } = harness(catalog);

    const created = call("post", "/api/video-creation/assets/batches", {
      batch_id: "gen-route-a",
      generated_at: "2026-12-01T08:00:00Z",
      assets: [
        { asset_id: "fda63304", file_path: shot0, generated_at: "2026-12-01T08:00:12Z", kind: "image" },
        { asset_id: "a6eabf44", file_path: shot1, generated_at: "2026-12-01T08:00:15Z", kind: "image" },
      ],
    });
    assert.equal(created.statusCode, 200);
    assert.equal(created.body.ok, true);
    assert.equal(created.body.schema, "video-creation-asset-catalog/1");
    assert.equal(created.body.batch.assets.length, 2);

    const created2 = call("post", "/api/video-creation/assets/batches", {
      batch_id: "gen-route-b",
      generated_at: "2026-12-01T08:05:00Z",
      assets: [{ asset_id: "c4c3c226-62c0-4232-8b8b-eb48716fcb6e", file_path: clip, kind: "video" }],
    });
    assert.equal(created2.statusCode, 200);

    const batches = call("get", "/api/video-creation/assets/batches");
    assert.equal(batches.statusCode, 200);
    assert.deepEqual(batches.body.batches.map((b) => b.batch_id), ["gen-route-b", "gen-route-a"]);
    assert.equal(batches.body.batches[1].asset_count, 2);

    const detail = call("get", "/api/video-creation/assets/batches/gen-route-a");
    assert.equal(detail.statusCode, 200);
    const item = detail.body.batch.assets.find((a) => a.asset_id === "fda63304");
    assert.equal(item.file_path, shot0);
    assert.equal(item.generated_at, "2026-12-01T08:00:12.000Z");
    assert.equal(item.retrievable, true);
    assert.equal(item.status, "available");
    assert.equal(item.status_label, "可取回");
    assert.equal(item.size_bytes, shot0Bytes.length);

    const download = call("get", `/api/video-creation/assets/download?file_path=${encodeURIComponent(shot0)}`);
    assert.equal(download.statusCode, 200);
    assert.equal(download.headers["content-type"], "image/png");
    assert.equal(download.headers["content-length"], String(shot0Bytes.length));
    assert.equal(download.headers["x-asset-id"], "fda63304");
    assert.ok(String(download.headers["content-disposition"]).includes("shot0.png"));
    assert.ok(download.buffer.equals(shot0Bytes), "下载字节必须与写入的存储文件一致");

    const clipDownload = call("get", `/api/video-creation/assets/download?file_path=${encodeURIComponent(clip)}`);
    assert.equal(clipDownload.statusCode, 200);
    assert.equal(clipDownload.headers["content-type"], "video/mp4");
    assert.ok(clipDownload.buffer.equals(clipBytes));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("存储侧清理后：列表标产物不可取回，下载 410 ASSET_UNAVAILABLE，不是 404 空响应", () => {
  const { dir, root } = makeTempRoot();
  try {
    const keepPath = "/domain-demo/video-creation/keep.png";
    const gonePath = "/domain-demo/video-creation/cleaned.png";
    const keepBytes = Buffer.concat([PNG_MAGIC, Buffer.from([1])]);
    writeAsset(root, keepPath, keepBytes);
    const goneTarget = writeAsset(root, gonePath, Buffer.concat([PNG_MAGIC, Buffer.from([2])]));

    const catalog = new VideoCreationAssetCatalog({ root, catalogPath: path.join(dir, "catalog.json") });
    const { call } = harness(catalog);
    const created = call("post", "/api/video-creation/assets/batches", {
      batch_id: "gen-route-cleaned",
      generated_at: "2026-12-01T09:00:00Z",
      assets: [
        { asset_id: "asset-keep", file_path: keepPath, generated_at: "2026-12-01T09:00:01Z" },
        { asset_id: "asset-gone", file_path: gonePath, generated_at: "2026-12-01T09:00:02Z" },
      ],
    });
    assert.equal(created.statusCode, 200);

    fs.rmSync(goneTarget);

    const detail = call("get", "/api/video-creation/assets/batches/gen-route-cleaned");
    assert.equal(detail.statusCode, 200);
    assert.equal(detail.body.batch.unavailable_count, 1);
    assert.equal(detail.body.batch.available_count, 1);
    const gone = detail.body.batch.assets.find((a) => a.asset_id === "asset-gone");
    assert.equal(gone.file_path, gonePath);
    assert.equal(gone.generated_at, "2026-12-01T09:00:02.000Z");
    assert.equal(gone.retrievable, false);
    assert.equal(gone.status, "unavailable");
    assert.equal(gone.status_label, "产物不可取回");
    assert.equal(gone.unavailable_reason, "file_missing");
    assert.equal(gone.download_path, null);
    assert.ok(gone.message.includes("产物不可取回"));

    const goneDownload = call("get", `/api/video-creation/assets/download?file_path=${encodeURIComponent(gonePath)}`);
    assert.equal(goneDownload.statusCode, 410);
    assert.notEqual(goneDownload.statusCode, 404);
    assert.equal(goneDownload.buffer, null, "失效条目不得返回可下载字节");
    assert.equal(goneDownload.body.ok, false);
    assert.equal(goneDownload.body.error.code, "ASSET_UNAVAILABLE");
    assert.ok(goneDownload.body.error.message.includes("产物不可取回"));
    assert.ok(goneDownload.body.error.message.includes("cleaned.png"));
    assert.equal(goneDownload.body.error.unavailable_reason, "file_missing");

    const keepDownload = call("get", `/api/video-creation/assets/download?file_path=${encodeURIComponent(keepPath)}`);
    assert.equal(keepDownload.statusCode, 200);
    assert.ok(keepDownload.buffer.equals(keepBytes));

    const batches = call("get", "/api/video-creation/assets/batches");
    assert.equal(batches.body.batches[0].batch_id, "gen-route-cleaned");
    assert.equal(batches.body.batches[0].unavailable_count, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("错单具名拒绝：未知批次 404，未登记 file_path 404，重复 409，越界/缺参 400", () => {
  const { dir, root } = makeTempRoot();
  try {
    const filePath = "/domain-demo/video-creation/shot0.png";
    writeAsset(root, filePath, Buffer.concat([PNG_MAGIC]));
    const catalog = new VideoCreationAssetCatalog({ root });
    const { call } = harness(catalog);

    const missingBatch = call("get", "/api/video-creation/assets/batches/ghost-batch");
    assert.equal(missingBatch.statusCode, 404);
    assert.equal(missingBatch.body.error.code, "BATCH_NOT_FOUND");
    assert.ok(missingBatch.body.error.message.includes("批次不存在"));

    const missingFile = call("get", `/api/video-creation/assets/download?file_path=${encodeURIComponent("/domain-demo/video-creation/ghost.png")}`);
    assert.equal(missingFile.statusCode, 404);
    assert.equal(missingFile.body.error.code, "ASSET_NOT_FOUND");

    const noFilePath = call("get", "/api/video-creation/assets/download");
    assert.equal(noFilePath.statusCode, 400);
    assert.equal(noFilePath.body.error.code, "MISSING_FILE_PATH");

    const traversal = call("get", `/api/video-creation/assets/download?file_path=${encodeURIComponent("/../etc/passwd")}`);
    assert.equal(traversal.statusCode, 400);
    assert.equal(traversal.body.error.code, "INVALID_FILE_PATH");

    const created = call("post", "/api/video-creation/assets/batches", {
      batch_id: "gen-route-dup",
      generated_at: "2026-12-01T10:00:00Z",
      assets: [{ asset_id: "asset-dup", file_path: filePath }],
    });
    assert.equal(created.statusCode, 200);
    const dupBatch = call("post", "/api/video-creation/assets/batches", {
      batch_id: "gen-route-dup",
      generated_at: "2026-12-01T10:01:00Z",
      assets: [{ asset_id: "asset-other", file_path: "/domain-demo/video-creation/other.png" }],
    });
    assert.equal(dupBatch.statusCode, 409);
    assert.equal(dupBatch.body.error.code, "DUPLICATE_BATCH_ID");
    const dupAsset = call("post", "/api/video-creation/assets/batches", {
      batch_id: "gen-route-dup2",
      generated_at: "2026-12-01T10:02:00Z",
      assets: [{ asset_id: "asset-dup", file_path: "/domain-demo/video-creation/other.png" }],
    });
    assert.equal(dupAsset.statusCode, 409);
    assert.equal(dupAsset.body.error.code, "DUPLICATE_ASSET_ID");
    const badAsset = call("post", "/api/video-creation/assets/batches", {
      batch_id: "gen-route-bad",
      generated_at: "2026-12-01T10:03:00Z",
      assets: [{ asset_id: "", file_path: filePath }],
    });
    assert.equal(badAsset.statusCode, 400);
    assert.equal(badAsset.body.error.code, "MISSING_ASSET_ID");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("真实 loopback HTTP：记录两批 → 批次回查 → 下载 200 原字节；删档后回查不可取回且下载 410", async () => {
  const { dir, root } = makeTempRoot("vc-asset-http-");
  const keepPath = "/domain-demo/video-creation/shot0.png";
  const gonePath = "/domain-demo/video-creation/gone.png";
  const keepBytes = Buffer.concat([PNG_MAGIC, Buffer.from([10, 20, 30])]);
  writeAsset(root, keepPath, keepBytes);
  const goneTarget = writeAsset(root, gonePath, Buffer.concat([PNG_MAGIC, Buffer.from([40])]));

  const catalog = new VideoCreationAssetCatalog({ root, catalogPath: path.join(dir, "catalog.json") });
  const { match } = harness(catalog);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const hit = match(req.method.toLowerCase(), url.pathname);
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      if (!hit) {
        res.statusCode = 404;
        res.end();
        return;
      }
      const send = {
        setHeader(key, value) { res.setHeader(key, value); return this; },
        status(code) { res.statusCode = code; return this; },
        json(payload) {
          res.setHeader("content-type", "application/json; charset=utf-8");
          res.end(JSON.stringify(payload));
          return this;
        },
        end(payload) {
          if (payload === undefined) res.end();
          else res.end(Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload)));
          return this;
        },
      };
      const body = raw ? JSON.parse(raw) : {};
      hit.handler({ params: hit.params, query: Object.fromEntries(url.searchParams.entries()), body }, send);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}/api/video-creation/assets`;
    const post = async (pathname, body) => {
      const res = await fetch(`${base}${pathname}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: res.status, json: await res.json() };
    };

    const b1 = await post("/batches", {
      batch_id: "gen-http-a",
      generated_at: "2026-12-01T12:00:00Z",
      assets: [{ asset_id: "asset-http-keep", file_path: keepPath, generated_at: "2026-12-01T12:00:01Z" }],
    });
    assert.equal(b1.status, 200);
    const b2 = await post("/batches", {
      batch_id: "gen-http-b",
      generated_at: "2026-12-01T12:05:00Z",
      assets: [{ asset_id: "asset-http-gone", file_path: gonePath, generated_at: "2026-12-01T12:05:01Z" }],
    });
    assert.equal(b2.status, 200);

    const listRes = await fetch(`${base}/batches/gen-http-a`);
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    const keepItem = listJson.batch.assets[0];
    assert.equal(keepItem.asset_id, "asset-http-keep");
    assert.equal(keepItem.file_path, keepPath);
    assert.equal(keepItem.generated_at, "2026-12-01T12:00:01.000Z");
    assert.equal(keepItem.retrievable, true);

    const dl = await fetch(`${base}/download?file_path=${encodeURIComponent(keepPath)}`);
    assert.equal(dl.status, 200);
    assert.equal(dl.headers.get("content-type"), "image/png");
    assert.equal(dl.headers.get("x-asset-id"), "asset-http-keep");
    const dlBytes = Buffer.from(await dl.arrayBuffer());
    assert.ok(dlBytes.equals(keepBytes), "真实 HTTP 下载字节必须与存储文件一致");

    // 存储侧清理 gone.png，再回查与下载。
    fs.rmSync(goneTarget);
    const afterRes = await fetch(`${base}/batches/gen-http-b`);
    const afterJson = await afterRes.json();
    const goneItem = afterJson.batch.assets[0];
    assert.equal(goneItem.retrievable, false);
    assert.equal(goneItem.status_label, "产物不可取回");
    assert.equal(goneItem.unavailable_reason, "file_missing");
    assert.equal(goneItem.download_path, null);

    const goneDl = await fetch(`${base}/download?file_path=${encodeURIComponent(gonePath)}`);
    assert.equal(goneDl.status, 410);
    assert.notEqual(goneDl.status, 404);
    const goneBody = await goneDl.json();
    assert.equal(goneBody.ok, false);
    assert.equal(goneBody.error.code, "ASSET_UNAVAILABLE");
    assert.ok(goneBody.error.message.includes("产物不可取回"));

    const batchesJson = await (await fetch(`${base}/batches`)).json();
    assert.deepEqual(batchesJson.batches.map((b) => b.batch_id), ["gen-http-b", "gen-http-a"]);
    assert.equal(batchesJson.batches[0].unavailable_count, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});