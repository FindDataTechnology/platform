// lib/video-creation-asset-ledger —— 剧创产物批次回查与重下载
// （product-blueprints/video-creation.yaml us-jc-asset-list acc-jc-al-1 / acc-jc-al-2）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AssetCatalogError,
  VideoCreationAssetCatalog,
  normalizeFilePath,
  normalizeGeneratedAt,
} from "./video-creation-asset-ledger.js";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makeTempRoot(prefix = "vc-asset-ledger-") {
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

function expectError(fn, code, messagePart) {
  let caught = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  assert.ok(caught instanceof AssetCatalogError, `应抛 AssetCatalogError(${code})，实际：${caught}`);
  assert.equal(caught.code, code);
  if (messagePart) assert.ok(caught.message.includes(messagePart), `message 应含「${messagePart}」：${caught.message}`);
  return caught;
}

test("按批次记录并回查：每条带 asset_id/file_path/generated_at，按 file_path 重下载真实字节", () => {
  const { dir, root } = makeTempRoot();
  try {
    const pngBytes = Buffer.concat([PNG_MAGIC, Buffer.from([1, 2, 3, 4, 5])]);
    const shot1Bytes = Buffer.concat([PNG_MAGIC, Buffer.from([9, 8, 7])]);
    const mp4Bytes = Buffer.from("000000206674797069736f6d", "hex");
    const shot0 = "/domain-demo/video-creation/shot0.png";
    const shot1 = "/domain-demo/video-creation/shot1.png";
    const clip = "/domain-demo/video-creation/clip-i2v.mp4";
    writeAsset(root, shot0, pngBytes);
    writeAsset(root, shot1, shot1Bytes);
    writeAsset(root, clip, mp4Bytes);

    const catalog = new VideoCreationAssetCatalog({ root, catalogPath: path.join(dir, "catalog.json") });
    const first = catalog.recordBatch({
      batch_id: "gen-a",
      generated_at: "2026-12-01T08:00:00Z",
      assets: [
        { asset_id: "fda63304", file_path: shot0, generated_at: "2026-12-01T08:00:12Z", kind: "image", width: 1024, height: 1024 },
        { asset_id: "a6eabf44", file_path: shot1, generated_at: "2026-12-01T08:00:15Z", kind: "image" },
      ],
    });
    const second = catalog.recordBatch({
      batch_id: "gen-b",
      generated_at: "2026-12-01T08:05:00Z",
      assets: [
        { asset_id: "c4c3c226-62c0-4232-8b8b-eb48716fcb6e", file_path: clip, kind: "video", duration_sec: 4.04 },
      ],
    });

    assert.equal(first.batch_id, "gen-a");
    assert.equal(first.asset_count, 2);
    assert.equal(first.available_count, 2);
    assert.equal(first.assets[0].asset_id, "fda63304");
    assert.equal(first.assets[0].file_path, shot0);
    assert.equal(first.assets[0].generated_at, "2026-12-01T08:00:12.000Z");
    assert.equal(first.assets[0].status, "available");
    assert.equal(first.assets[0].status_label, "可取回");
    assert.equal(first.assets[0].retrievable, true);
    assert.equal(first.assets[0].size_bytes, pngBytes.length);
    assert.match(first.assets[0].download_path, /^\/api\/video-creation\/assets\/download\?file_path=/);
    assert.equal(second.assets[0].asset_id, "c4c3c226-62c0-4232-8b8b-eb48716fcb6e");
    assert.equal(second.assets[0].file_path, clip);
    // 未给单条 generated_at 时回落到批次生成时点。
    assert.equal(second.assets[0].generated_at, "2026-12-01T08:05:00.000Z");
    assert.equal(second.assets[0].duration_sec, 4.04);

    const batches = catalog.listBatches();
    assert.deepEqual(batches.map((b) => b.batch_id), ["gen-b", "gen-a"]);
    assert.deepEqual(batches.map((b) => b.asset_count), [1, 2]);
    assert.ok(batches.every((b) => b.unavailable_count === 0));

    const viewed = catalog.assetFor("fda63304");
    assert.equal(viewed.file_path, shot0);
    assert.equal(viewed.retrievable, true);

    const png = catalog.downloadAsset(shot0);
    assert.equal(png.asset_id, "fda63304");
    assert.equal(png.batch_id, "gen-a");
    assert.equal(png.file_path, shot0);
    assert.equal(png.generated_at, "2026-12-01T08:00:12.000Z");
    assert.equal(png.content_type, "image/png");
    assert.equal(png.size_bytes, pngBytes.length);
    assert.ok(png.body.equals(pngBytes), "重下载字节必须与存储原文件一致");

    const mp4 = catalog.downloadAsset(clip);
    assert.equal(mp4.asset_id, "c4c3c226-62c0-4232-8b8b-eb48716fcb6e");
    assert.equal(mp4.content_type, "video/mp4");
    assert.ok(mp4.body.equals(mp4Bytes));

    expectError(() => catalog.downloadAsset("/domain-demo/video-creation/never-recorded.png"), "ASSET_NOT_FOUND");
    expectError(() => catalog.assetFor("ghost-asset"), "ASSET_NOT_FOUND");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("存储侧清理后：列表明确标注产物不可取回，下载报 ASSET_UNAVAILABLE 而非 404 空响应", () => {
  const { dir, root } = makeTempRoot();
  try {
    const keepPath = "/domain-demo/video-creation/keep.png";
    const gonePath = "/domain-demo/video-creation/cleaned.png";
    const keepBytes = Buffer.concat([PNG_MAGIC, Buffer.from([1, 1])]);
    const goneBytes = Buffer.concat([PNG_MAGIC, Buffer.from([2, 2])]);
    const goneTarget = writeAsset(root, gonePath, goneBytes);
    writeAsset(root, keepPath, keepBytes);

    const catalog = new VideoCreationAssetCatalog({ root, catalogPath: path.join(dir, "catalog.json") });
    catalog.recordBatch({
      batch_id: "gen-cleaned",
      generated_at: "2026-12-01T09:00:00Z",
      assets: [
        { asset_id: "asset-keep", file_path: keepPath, generated_at: "2026-12-01T09:00:01Z" },
        { asset_id: "asset-gone", file_path: gonePath, generated_at: "2026-12-01T09:00:02Z" },
      ],
    });

    // 存储侧清理：文件从盘上消失。
    fs.rmSync(goneTarget);

    const batch = catalog.listBatch("gen-cleaned");
    assert.equal(batch.asset_count, 2);
    assert.equal(batch.available_count, 1);
    assert.equal(batch.unavailable_count, 1);

    const gone = batch.assets.find((a) => a.asset_id === "asset-gone");
    assert.ok(gone, "失效条目仍须出现在回查列表里，不得静默省略");
    assert.equal(gone.file_path, gonePath);
    assert.equal(gone.generated_at, "2026-12-01T09:00:02.000Z");
    assert.equal(gone.retrievable, false);
    assert.equal(gone.status, "unavailable");
    assert.equal(gone.status_label, "产物不可取回");
    assert.equal(gone.unavailable_reason, "file_missing");
    assert.equal(gone.download_path, null);
    assert.ok(gone.message.includes("产物不可取回"), `失效条目必须明确标注产物不可取回：${gone.message}`);
    assert.equal(gone.size_bytes, undefined, "失效条目不得谎报可下载大小");

    const keep = batch.assets.find((a) => a.asset_id === "asset-keep");
    assert.equal(keep.retrievable, true);
    assert.equal(keep.status_label, "可取回");

    const batches = catalog.listBatches();
    assert.equal(batches[0].batch_id, "gen-cleaned");
    assert.equal(batches[0].unavailable_count, 1);
    assert.equal(batches[0].available_count, 1);

    const goneDownload = expectError(() => catalog.downloadAsset(gonePath), "ASSET_UNAVAILABLE", "产物不可取回");
    assert.equal(goneDownload.unavailable_reason, "file_missing");
    assert.equal(goneDownload.asset_id, "asset-gone");
    assert.equal(goneDownload.file_path, gonePath);
    assert.ok(goneDownload.message.includes("cleaned.png"));

    const keepDownload = catalog.downloadAsset(keepPath);
    assert.equal(keepDownload.asset_id, "asset-keep");
    assert.ok(keepDownload.body.equals(keepBytes));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("file_path 指向目录（非普通文件）同样标注不可取回并拒绝下载", () => {
  const { dir, root } = makeTempRoot();
  try {
    const dirPath = "/domain-demo/video-creation/not-a-file.png";
    fs.mkdirSync(path.join(root, ...dirPath.split("/").filter(Boolean)));
    const catalog = new VideoCreationAssetCatalog({ root });
    catalog.recordBatch({
      batch_id: "gen-dir",
      generated_at: "2026-12-01T10:00:00Z",
      assets: [{ asset_id: "asset-dir", file_path: dirPath }],
    });
    const batch = catalog.listBatch("gen-dir");
    assert.equal(batch.assets[0].retrievable, false);
    assert.equal(batch.assets[0].status_label, "产物不可取回");
    assert.equal(batch.assets[0].unavailable_reason, "not_a_file");
    expectError(() => catalog.downloadAsset(dirPath), "ASSET_UNAVAILABLE", "产物不可取回");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("路径规范化与越界防护：拒绝 ..、反斜杠、空路径；file_path 符号链接不得逃出存储根目录", () => {
  assert.equal(normalizeFilePath("domain-demo//video-creation/shot0.png"), "/domain-demo/video-creation/shot0.png");
  assert.equal(normalizeFilePath("/domain-demo/video-creation/shot0.png"), "/domain-demo/video-creation/shot0.png");
  expectError(() => normalizeFilePath(""), "MISSING_FILE_PATH");
  expectError(() => normalizeFilePath("/"), "INVALID_FILE_PATH");
  expectError(() => normalizeFilePath("/domain-demo/./shot0.png"), "INVALID_FILE_PATH");
  expectError(() => normalizeFilePath("/domain-demo/../secret.png"), "INVALID_FILE_PATH", "..");
  expectError(() => normalizeFilePath("/domain-demo\\video-creation\\shot0.png"), "INVALID_FILE_PATH");
  expectError(() => normalizeFilePath("/domain-demo/video-creation/shot0.png?x=1"), "INVALID_FILE_PATH");
  assert.equal(normalizeGeneratedAt("2026-12-01T08:00:12Z"), "2026-12-01T08:00:12.000Z");
  expectError(() => normalizeGeneratedAt("not-a-time"), "INVALID_GENERATED_AT");
  expectError(() => normalizeGeneratedAt(undefined), "MISSING_GENERATED_AT");

  const { dir, root } = makeTempRoot();
  try {
    const catalog = new VideoCreationAssetCatalog({ root });
    expectError(() => catalog.recordBatch({
      batch_id: "gen-bad-path",
      generated_at: "2026-12-01T10:00:00Z",
      assets: [{ asset_id: "asset-bad", file_path: "/../outside.png" }],
    }), "INVALID_FILE_PATH");
    assert.deepEqual(catalog.listBatches(), [], "被拒批次不得进入账本");
    expectError(() => catalog.downloadAsset("/../outside.png"), "INVALID_FILE_PATH");

    const outsideFile = path.join(dir, "outside-secret.png");
    fs.writeFileSync(outsideFile, Buffer.from("secret"));
    const linkPath = path.join(root, "domain-demo", "video-creation", "escape.png");
    fs.symlinkSync(outsideFile, linkPath);
    catalog.recordBatch({
      batch_id: "gen-link",
      generated_at: "2026-12-01T10:05:00Z",
      assets: [{ asset_id: "asset-link", file_path: "/domain-demo/video-creation/escape.png" }],
    });
    expectError(() => catalog.downloadAsset("/domain-demo/video-creation/escape.png"), "INVALID_FILE_PATH", "符号链接");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("账本持久化：新实例读回历史批次与实时可用性；损坏账本具名报 CATALOG_CORRUPTED", () => {
  const { dir, root } = makeTempRoot();
  try {
    const filePath = "/domain-demo/video-creation/persisted.png";
    const target = writeAsset(root, filePath, Buffer.concat([PNG_MAGIC, Buffer.from([7])]));
    const catalogPath = path.join(dir, "state", "catalog.json");
    const catalog = new VideoCreationAssetCatalog({ root, catalogPath });
    catalog.recordBatch({
      batch_id: "gen-persist",
      generated_at: "2026-12-01T11:00:00Z",
      assets: [{ asset_id: "asset-persist", file_path: filePath, generated_at: "2026-12-01T11:00:01Z" }],
    });
    assert.ok(fs.existsSync(catalogPath), "账本必须真实落盘");

    const reopened = new VideoCreationAssetCatalog({ root, catalogPath });
    assert.deepEqual(reopened.listBatches().map((b) => b.batch_id), ["gen-persist"]);
    assert.equal(reopened.listBatch("gen-persist").assets[0].asset_id, "asset-persist");
    assert.equal(reopened.listBatch("gen-persist").assets[0].retrievable, true);
    assert.equal(reopened.downloadAsset(filePath).body.length, PNG_MAGIC.length + 1);

    fs.rmSync(target);
    const afterCleanup = new VideoCreationAssetCatalog({ root, catalogPath });
    const view = afterCleanup.listBatch("gen-persist").assets[0];
    assert.equal(view.retrievable, false);
    assert.equal(view.status_label, "产物不可取回");
    assert.equal(view.unavailable_reason, "file_missing");

    const corruptPath = path.join(dir, "corrupt.json");
    fs.writeFileSync(corruptPath, "{ not json");
    expectError(() => new VideoCreationAssetCatalog({ root, catalogPath: corruptPath }), "CATALOG_CORRUPTED");
    const wrongSchemaPath = path.join(dir, "wrong-schema.json");
    fs.writeFileSync(wrongSchemaPath, JSON.stringify({ schema: "other/1", batches: [] }));
    expectError(() => new VideoCreationAssetCatalog({ root, catalogPath: wrongSchemaPath }), "CATALOG_CORRUPTED");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("参数校验具名拒绝且不改账；落盘失败不留下半截批次", () => {
  const { dir, root } = makeTempRoot();
  try {
    const filePath = "/domain-demo/video-creation/ok.png";
    writeAsset(root, filePath, Buffer.concat([PNG_MAGIC]));
    const catalog = new VideoCreationAssetCatalog({ root });
    const base = {
      batch_id: "gen-1",
      generated_at: "2026-12-01T12:00:00Z",
      assets: [{ asset_id: "asset-1", file_path: filePath }],
    };
    expectError(() => catalog.recordBatch({ ...base, batch_id: "" }), "MISSING_BATCH_ID");
    expectError(() => catalog.recordBatch({ ...base, assets: [] }), "MISSING_ASSETS");
    expectError(() => catalog.recordBatch({ ...base, assets: [{ file_path: filePath }] }), "MISSING_ASSET_ID");
    expectError(() => catalog.recordBatch({ ...base, assets: [{ asset_id: "asset-1" }] }), "MISSING_FILE_PATH");
    expectError(() => catalog.recordBatch({
      batch_id: "gen-no-ts",
      assets: [{ asset_id: "asset-no-ts", file_path: filePath }],
    }), "MISSING_GENERATED_AT");
    expectError(() => catalog.recordBatch({
      ...base,
      generated_at: "2026-12-01T12:00:00Z",
      assets: [{ asset_id: "asset-bad-ts", file_path: filePath, generated_at: "yesterday" }],
    }), "INVALID_GENERATED_AT");
    expectError(() => catalog.recordBatch({
      ...base,
      assets: [
        { asset_id: "dup", file_path: filePath },
        { asset_id: "dup", file_path: "/domain-demo/video-creation/other.png" },
      ],
    }), "DUPLICATE_ASSET_ID");
    assert.deepEqual(catalog.listBatches(), [], "校验失败不得留下批次");

    catalog.recordBatch(base);
    expectError(() => catalog.recordBatch(base), "DUPLICATE_BATCH_ID");
    expectError(() => catalog.recordBatch({
      batch_id: "gen-2",
      generated_at: "2026-12-01T12:05:00Z",
      assets: [{ asset_id: "asset-1", file_path: filePath }],
    }), "DUPLICATE_ASSET_ID");
    assert.deepEqual(catalog.listBatches().map((b) => b.batch_id), ["gen-1"]);

    // 落盘失败（catalogPath 的父路径是一个普通文件）→ CATALOG_WRITE_FAILED 且内存不变。
    const blocker = path.join(dir, "blocker");
    fs.writeFileSync(blocker, "x");
    const broken = new VideoCreationAssetCatalog({ root, catalogPath: path.join(blocker, "catalog.json") });
    expectError(() => broken.recordBatch(base), "CATALOG_WRITE_FAILED");
    assert.deepEqual(broken.listBatches(), [], "写入失败的批次不得进入内存索引");
    expectError(() => broken.downloadAsset(filePath), "ASSET_NOT_FOUND");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});