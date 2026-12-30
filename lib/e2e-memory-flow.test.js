// workspace-only: imports the sibling fd-memory repo's dist/ (../../fd-memory),
// which a single-repo checkout (public CI) does not carry — unit-shard skips it
// by name there, and the orphan-import scanner skips it for the same reason.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { StoreRoot } from "../../fd-memory/dist/store.js";
import { newPage } from "../../fd-memory/dist/okf.js";
import { AutoTieredDistillationPlugin } from "../../fd-memory/dist/plugins/distillation.js";
import { createAgentEventBus } from "./agent-event-bus/index.js";
import { createWorkReportSink } from "./work-report-sink.js";
import { handleNotify } from "./notify-mcp-tool.js";

// fd-memory became Postgres-only on 2026-12-19: StoreRoot resolves no URL when
// FD_MEMORY_PG_URL is unset and refuses instead of falling back to SQLite.
// An explicit FD_MEMORY_PG_URL always wins. Without one, discover the local
// test database the same way scripts/test-yongyi-memory-stories.mjs does
// (probe with CREATE/DROP SCHEMA) — but only ever a *_test database, never
// fd_memory itself. No reachable test DB (CI) → loud skip naming the reason.
function safeUser() {
  try { return userInfo().username; } catch { return "postgres"; }
}

async function probeWritable(url) {
  let Client;
  try {
    ({ Client } = createRequire(new URL("../../fd-memory/package.json", import.meta.url))("pg"));
  } catch {
    return false;
  }
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 2000 });
  const schema = `e2e_mf_probe_${process.pid}_${Date.now().toString(36)}`;
  try {
    await client.connect();
    await client.query(`CREATE SCHEMA "${schema}"`);
    await client.query(`DROP SCHEMA "${schema}" CASCADE`);
    return true;
  } catch {
    return false;
  } finally {
    try { await client.end(); } catch { /* ignore */ }
  }
}

async function resolveMemoryPgUrl() {
  const explicit = String(process.env.FD_MEMORY_PG_URL ?? "").trim();
  if (explicit) return explicit;
  const user = encodeURIComponent(process.env.PGUSER || safeUser());
  const host = process.env.PGHOST || "127.0.0.1";
  const port = process.env.PGPORT || "5432";
  const db = process.env.FD_MEMORY_PG_TEST_DATABASE || "fd_memory_test";
  const url = `postgresql://${user}@${host}:${port}/${db}`;
  return (await probeWritable(url)) ? url : null;
}

const FD_MEMORY_PG = await resolveMemoryPgUrl();
if (FD_MEMORY_PG) process.env.FD_MEMORY_PG_URL = FD_MEMORY_PG;
const NO_PG = FD_MEMORY_PG
  ? false
  : "no writable fd-memory test database found (set FD_MEMORY_PG_URL, or run a local PG with a *_test database such as fd_memory_test)";

test("E2E: memory write -> distill -> handoff -> notify -> work report", { skip: NO_PG }, async () => {
  const data = mkdtempSync(join(tmpdir(), "fdm-e2e-flow-"));
  try {
    const root = new StoreRoot(data, "u-e2e");
    const pageRel = root.writePage("default", "notes", "e2e", newPage("note", "E2E", "flow body"));
    const handoff = root.beginHandoff("default", "agent", {summary: "E2E handoff"});

    const distill = new AutoTieredDistillationPlugin({
      presetId: "agent-work", pluginId: "distillation:auto-tiered", options: {}, dataDir: data,
      rootKey: "u-e2e", token: {kind: "person", namespace: "u/e2e"},
    });
    await distill.initialize({presetId: "agent-work", pluginId: "distillation:auto-tiered", options: {}, dataDir: data, rootKey: "u-e2e", token: {kind: "person", namespace: "u/e2e"}});
    const batch = await distill.distill({count: 1});
    assert.equal(batch.scheduled, true);
    assert.equal((await distill.promote({id: "e2e"}, {modelConfidence: 0.9, retrievalHits: 10})).action, "promote");

    const bus = createAgentEventBus();
    const sink = createWorkReportSink();
    const events = [];
    bus.subscribe("task.execution.*", (event) => events.push(event));
    const notified = await handleNotify({
      event: "task.completed",
      payload: {
        taskId: "e2e-task", summary: "E2E flow", memoryPagesCreated: [pageRel], handoffsCreated: [handoff.id],
      },
      priority: "normal",
    }, {bus, sink, channels: ["inbox", "websocket"], source: {kind: "agent", id: "e2e"}});

    assert.equal(notified.accepted, true);
    assert.equal(events.length, 1);
    const reports = await sink.query({scopeId: "e2e-task"});
    assert.equal(reports.length, 1);
    assert.deepEqual(reports[0].memoryPagesCreated, [pageRel]);
    assert.deepEqual(reports[0].handoffsCreated, [handoff.id]);
    const agg = await sink.aggregate({byReporter: true, byScope: true});
    assert.equal(agg[0].memoryPages, 1);
  } finally {
    rmSync(data, {recursive: true, force: true});
  }
});
