// fix-documents-rag-chunk-and-vector：三处「与承诺不符」的回归用例。
//
//   1. 单个超长段落必须硬切，不能整段成一块（PDF 抽取文本常见）
//   2. 缺向量的 ready 文档必须能被周期 pass 补齐（瞬时失败可重试）
//   3. loc 与 read_document 的读取游标用同一字符体系（码点），emoji 不偏移

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fd-lib-chunk-fix-"));
process.env.DB_PATH = path.join(dir, "library.sqlite");
process.env.LIBRARY_BACKFILL_INTERVAL_MS = "60000";
// 冷却压到 1ms：本用例要证明「瞬时失败下一趟能重试成功」，不是冷却行为。
process.env.LIBRARY_EMBED_RETRY_COOLDOWN_MS = "1";

const db = await import(path.join(ROOT, "db.js"));
const search = await import(path.join(ROOT, "documents-search.js"));
const documents = await import(path.join(ROOT, "documents.js"));
await db.initDb();

const CHUNK_TARGET = 1200;

// ── 1. 超长单段硬切 ────────────────────────────────────────────────────────
{
  const one = search.chunkText("A".repeat(40000));
  assert.ok(one.length > 1, `40k 单段必须硬切成多块，实际 ${one.length}`);
  assert.ok(one.every((c) => c.text.length <= CHUNK_TARGET), "每个 chunk 不得超过目标长度");

  const words = search.chunkText("word ".repeat(1000));
  assert.ok(words.length > 1, "5000 字符单段必须硬切");
  assert.ok(words.every((c) => c.text.length <= CHUNK_TARGET), "硬切后每块不得超过目标长度");
}

// ── 2. loc 是码点偏移，且能被 read_document 正确读取（emoji 不偏移）──────
{
  // 10 个 emoji（各 2 个 UTF-16 单元）在前，多段正文在后：旧实现用 UTF-16
  // 计算 loc，第二块起会整体偏移 10 个码点。
  const src = "😀".repeat(10) + "\n\n" + Array.from({ length: 4 }, () => "A".repeat(600)).join("\n\n");
  const chunks = search.chunkText(src);
  const cps = Array.from(src);

  // 每一块的 loc 用码点切原文，必须与块正文一致（块正文可能被 trim）。
  for (const c of chunks) {
    const len = Array.from(c.text).length;
    const slice = cps.slice(c.loc, c.loc + len).join("");
    assert.equal(slice, c.text, `loc=${c.loc} 处码点切片应与块正文一致`);
  }

  const docId = "emoji-doc";
  db.upsertDocument({
    id: docId, name: "emoji.md", type: "md", status: "ready",
    added_at: new Date().toISOString(), source_text: src,
  });
  db.replaceDocumentChunks(docId, "emoji.md", chunks);

  const aChunk = chunks.find((c) => c.text.startsWith("AAAA") && c.loc > 0);
  assert.ok(aChunk, "emoji 之后的 A 段必须存在且 loc > 0");
  const page = search.readDocumentPage(docId, aChunk.loc);
  assert.ok(!page.error, `read_document 不应报错：${page.error}`);
  assert.ok(
    page.text.startsWith(aChunk.text.slice(0, 100)),
    `read_document 在 loc=${aChunk.loc} 处应命中块正文，实际开头：${JSON.stringify(page.text.slice(0, 40))}`,
  );
}

// ── 3. 周期 pass 补齐缺向量的文档 ─────────────────────────────────────────
{
  process.env.LIBRARY_SEMANTIC_RUNG = "on";
  process.env.LIBRARY_EMBED_BASE_URL = "https://lane.example/v1";
  process.env.LIBRARY_EMBED_MODEL = "test-model";
  process.env.LIBRARY_EMBED_DIMENSIONS = "8";
  process.env.LIBRARY_EMBED_BATCH = "4";
  assert.equal(search.setSemanticOptIn(true, { acknowledged: true }).ok, true);

  const id = "needs-vector";
  db.upsertDocument({
    id, name: "needs-vector.md", type: "md", status: "ready",
    added_at: new Date().toISOString(), source_text: "缺向量文档，内容若干。",
  });
  db.replaceDocumentChunks(id, "needs-vector.md", search.chunkText("缺向量文档，内容若干。"));
  assert.ok(
    db.listDocIdsMissingVectors({ model: "test-model", dim: 8 }).includes(id),
    "前置条件：该文档此刻缺向量",
  );

  const fakeEmbedder = {
    embedBatch: async (texts) => ({
      model: "test-model", dim: 8,
      vectors: texts.map(() => Array.from({ length: 8 }, () => 0.5)),
    }),
  };
  // 周期 pass 调用的就是 runBackfillPass；注入替身通道验证补齐。
  const out = await documents.runBackfillPass({ embedder: fakeEmbedder });
  assert.ok(out && out.done >= 1, "周期 pass 应至少补齐一篇");
  assert.ok(
    !db.listDocIdsMissingVectors({ model: "test-model", dim: 8 }).includes(id),
    "周期 pass 后该文档不得再缺向量",
  );

  // 瞬时失败：下一趟应能重试成功（同一 pass 函数的可重复性）。
  const id2 = "flaky-vector";
  db.upsertDocument({
    id: id2, name: "flaky.md", type: "md", status: "ready",
    added_at: new Date().toISOString(), source_text: "瞬时失败文档。",
  });
  db.replaceDocumentChunks(id2, "flaky.md", search.chunkText("瞬时失败文档。"));
  const failing = { embedBatch: async () => { const e = new Error("timeout"); e.retryable = true; throw e; } };
  await documents.runBackfillPass({ embedder: failing });
  assert.ok(
    db.listDocIdsMissingVectors({ model: "test-model", dim: 8 }).includes(id2),
    "瞬时失败后文档仍在待办队列里",
  );
  await new Promise((r) => setTimeout(r, 5)); // 让 1ms 冷却过期
  await documents.runBackfillPass({ embedder: fakeEmbedder });
  assert.ok(
    !db.listDocIdsMissingVectors({ model: "test-model", dim: 8 }).includes(id2),
    "瞬时失败后下一趟必须重试成功，而不是永久缺失",
  );
  assert.ok(search.embedStats().lastError?.retryable === true, "失败分类应可观测");
}

fs.rmSync(dir, { recursive: true, force: true });
console.log("test-library-chunk-vector-fix: ok");
