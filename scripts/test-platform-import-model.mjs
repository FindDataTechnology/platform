// 导入计划分类器：FTS 可导表行进 PG 平表，shadow 表排除；
// deployment_config 是普通配置表，不得被 `_config` 后缀误伤。

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildPlan } from "../pg/import/lib/model.js";

const TABLE = (name, sql, extra = {}) => ({
  name,
  sql,
  columns: [{ name: "id", type: "TEXT", pk: 1, notnull: 0 }],
  col_types: { id: ["text"] },
  nrows: 3,
  ...extra,
});

function runPlan(records) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pg-import-model-"));
  const file = path.join(dir, "inventory.json");
  fs.writeFileSync(file, JSON.stringify(records));
  const out = buildPlan(file);
  fs.rmSync(dir, { recursive: true, force: true });
  return out;
}

test("4 张 FTS 可导表进入计划，shadow 表被排除", () => {
  const records = [
    {
      decision: "import",
      schema: "cell_abc",
      path: "/x/app.db",
      tables: [
        TABLE("document_chunks", "CREATE VIRTUAL TABLE document_chunks USING fts5(text, doc_id, name, loc)"),
        TABLE("document_chunks_v2", "CREATE VIRTUAL TABLE document_chunks_v2 USING fts5(text, doc_id, name, loc)"),
        TABLE("knowledge_fts", "CREATE VIRTUAL TABLE knowledge_fts USING fts5(text, id, title)"),
        TABLE("knowledge_fts_v2", "CREATE VIRTUAL TABLE knowledge_fts_v2 USING fts5(text, id, title)"),
        TABLE("document_chunks_data", "CREATE TABLE document_chunks_data(x)"),
        TABLE("document_chunks_idx", "CREATE TABLE document_chunks_idx(x)"),
        TABLE("document_chunks_docsize", "CREATE TABLE document_chunks_docsize(x)"),
        TABLE("document_chunks_content", "CREATE TABLE document_chunks_content(x)"),
        TABLE("deployment_config", "CREATE TABLE deployment_config (key TEXT PRIMARY KEY, value TEXT)"),
      ],
    },
  ];
  const { plan, excluded } = runPlan(records);
  const names = plan[0].tables.map((t) => t.table);
  for (const fts of ["document_chunks", "document_chunks_v2", "knowledge_fts", "knowledge_fts_v2"]) {
    assert.ok(names.includes(fts), `${fts} should be imported`);
  }
  assert.ok(names.includes("deployment_config"), "deployment_config should not be skipped");
  for (const shadow of ["document_chunks_data", "document_chunks_idx", "document_chunks_docsize", "document_chunks_content"]) {
    assert.ok(excluded.some((e) => e.table === shadow), `${shadow} should be excluded`);
  }
});

test("非 FTS 可导的其他虚表（archive_message_fts）被排除", () => {
  const records = [
    {
      decision: "import",
      schema: "main",
      path: "/x/app.db",
      tables: [
        TABLE("archive_message_fts", "CREATE VIRTUAL TABLE archive_message_fts USING fts5(body)"),
        TABLE("extension_configs", "CREATE TABLE extension_configs (id TEXT PRIMARY KEY)"),
      ],
    },
  ];
  const { plan, excluded } = runPlan(records);
  assert.ok(plan[0].tables.some((t) => t.table === "extension_configs"));
  assert.ok(excluded.some((e) => e.table === "archive_message_fts"));
});
