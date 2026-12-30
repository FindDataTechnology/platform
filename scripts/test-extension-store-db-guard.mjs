// A store read against a closed database must never look like "no such row".
// (2026-12-03: every chart refresh reported `MCP server "fd-open-data-mcp" is
// not installed` while the row was present — the reading process simply had not
// opened the DB, and getExtensionConfig returned null for both states.)
//
// The process must import extension-store BEFORE initDb, so this file cannot
// share the usual "init at module top" shape.

import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmpRoot = await mkdtemp(path.join(tmpdir(), "extension-store-guard-"));
process.env.DB_PATH = path.join(tmpRoot, "app.db");

const db = await import("../db.js");
const extensionStore = await import("../extension-store.js");

test("a read before initDb fails loudly instead of returning null", () => {
  assert.equal(db.isDbReady(), false);
  assert.throws(
    () => extensionStore.getMcpServer("fd-open-data-mcp"),
    /not open|not been opened|initDb/i,
    "an unopened DB must not masquerade as 'server not installed'",
  );
});

test("after initDb, an absent row is still null (the contract stays meaningful)", async () => {
  await db.initDb();
  assert.equal(db.isDbReady(), true);
  assert.equal(extensionStore.getMcpServer("fd-open-data-mcp"), null);
  extensionStore.addMcpServer({ name: "fd-open-data-mcp", config: { url: "http://example/mcp" } });
  assert.equal(extensionStore.getMcpServer("fd-open-data-mcp")?.name, "fd-open-data-mcp");
});
