#!/usr/bin/env node
// probe-flotilla-runtime.mjs — Flotilla 运行时健康链探针
//
// 四态退出码（chain-electrification 规范）：
//   0 = ok       所有判据通过
//   1 = red      某判据失败（功能性故障）
//   2 = unknown  判不出（依赖缺失、网络不可达、配置不全）
//   3 = skipped  未启用（FLOTILLA_ENABLED=0 或依赖包未安装）
//
// 检查 4 项：
//   1. store 可读写（createMemoryStore 或 FLOTILLA_DB 存在时可开）
//   2. stale-owner fence 生效（同 key 高版本接管被接受、低版本拒绝）
//   3. NDJSON 事件日志可读（lease-events 的 sample 事件可解析）
//   4. acpx 安装态（req("acpx/package.json").version 是否等于 manifest pin——不等 exit 2 判不出，不 exit 1）
//
// 用法：
//   node scripts/probe-flotilla-runtime.mjs --json
//   node scripts/probe-flotilla-runtime.mjs           # 仅打印摘要，退出码即判词

import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { existsSync, readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const FLOTILLA_MANIFEST = join(REPO_ROOT, "agent-runner", "flotilla", "flotilla-manifest.json");
const FLOTILLA_DB_ENV = process.env.FLOTILLA_DB;
const FLOTILLA_ENABLED = process.env.FLOTILLA_ENABLED === "1";

const EVIDENCE = {
  store: null,
  fence: null,
  ndjson: null,
  acpxPin: null,
  gc: null,
};

async function runProbe(opts = {}) {
  const { json = false } = opts;
  if (!json) { /* suppress unused warning when json not used */ }

  // 3 = skipped：未启用
  if (!FLOTILLA_ENABLED) {
    return { code: 3, reason: "FLOTILLA_ENABLED!=1", evidence: EVIDENCE };
  }

  // 1. store 可读写
  try {
    const { createMemoryStore, createSqliteStore } = await import("../agent-runner/flotilla/store.mjs");
    const { sessionKey } = await import("../agent-runner/flotilla/store.mjs");

    // 优先用内存 store（无依赖）
    let store;
    if (FLOTILLA_DB_ENV && existsSync(FLOTILLA_DB_ENV)) {
      store = createSqliteStore({ file: FLOTILLA_DB_ENV });
    } else {
      store = createMemoryStore();
    }

    const key = sessionKey({ tenantId: "probe-tenant", cellId: "probe-cell", taskAddress: "driver|source|run-1|turn-1" });
    const rec = await store.upsertSession(key, { status: "active", acpSessionId: "probe-acp" }, 1);
    if (!rec.ok) throw new Error(`store upsert failed: ${rec.error}`);
    const got = await store.getSession(key);
    if (!got || got.status !== "active") throw new Error("store read back mismatch");
    await store.deleteSession(key);
    EVIDENCE.store = { ok: true, backend: store.kind };
  } catch (e) {
    EVIDENCE.store = { ok: false, error: String(e?.message ?? e) };
    return { code: 1, reason: "store_read_write_failed", evidence: EVIDENCE };
  }

  // 2. stale-owner fence 生效
  try {
    const { createMemoryStore, sessionKey } = await import("../agent-runner/flotilla/store.mjs");
    const store = createMemoryStore();
    const key = sessionKey({ tenantId: "probe-tenant", cellId: "probe-cell", taskAddress: "driver|source|run-2|turn-1" });

    // v1 写入成功
    const v1 = await store.upsertSession(key, { status: "active" }, 1);
    if (!v1.ok) throw new Error(`v1 write failed: ${v1.error}`);

    // v2（更高版本）写入成功
    const v2 = await store.upsertSession(key, { status: "active" }, 2);
    if (!v2.ok) throw new Error(`v2 write failed: ${v2.error}`);

    // v2 再写（同版本）allowEqual=true 通过
    const v2eq = await store.upsertSession(key, { status: "interrupted" }, 2, { allowEqual: true });
    if (!v2eq.ok) throw new Error(`v2eq write failed: ${v2eq.error}`);

    // v1（旧版本）写入被拒
    const v1stale = await store.upsertSession(key, { status: "active" }, 1);
    if (v1stale.ok) throw new Error("stale v1 write should have been rejected");
    if (v1stale.code !== "stale_owner") throw new Error(`expected stale_owner, got ${v1stale.code}`);

    EVIDENCE.fence = { ok: true, highVersionAccepted: true, lowVersionRejected: true };
  } catch (e) {
    EVIDENCE.fence = { ok: false, error: String(e?.message ?? e) };
    return { code: 1, reason: "stale_owner_fence_failed", evidence: EVIDENCE };
  }

  // 3. NDJSON 事件日志可读（appendSessionEvent / readSessionEvents 的 sample 事件可解析）
  try {
    const { appendSessionEvent, readSessionEvents, eventLogPointerFor, FLOTILLA_EVENT_DIR } = await import("../agent-runner/flotilla/index.mjs");

    // 用临时目录建一个 event log，写一条 sample 事件再读回来
    const dir = mkdtempSync(join(tmpdir(), "flotilla-probe-"));
    try {
      const sessionId = "fl-probe-session-123";
      // pointer derived but appendSessionEvent uses sessionId directly
      eventLogPointerFor(sessionId, { dir: join(dir, FLOTILLA_EVENT_DIR) });

      // 写一条样本事件
      await appendSessionEvent(sessionId, { type: "session.bound", payload: { leaseId: "lease-1", leaseVersion: 1 } }, { root: dir, dir: FLOTILLA_EVENT_DIR });

      // 读取并解析
      const events = await readSessionEvents(sessionId, { root: dir, dir: FLOTILLA_EVENT_DIR, limit: 10 });
      if (!events.ok) throw new Error(`readSessionEvents failed: ${events.code}`);
      if (!Array.isArray(events.events) || events.events.length === 0) throw new Error("no events returned");
      const first = events.events[0];
      if (!first.event || !first.event.type || typeof first.event.at !== "number") throw new Error("event shape invalid");

      EVIDENCE.ndjson = { ok: true, sampleEventType: first.event.type, eventCount: events.events.length };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    EVIDENCE.ndjson = { ok: false, error: String(e?.message ?? e), note: "may be unimplemented or missing deps" };
    return { code: 2, reason: "ndjson_log_unavailable", evidence: EVIDENCE };
  }

  // 5. GC reader surface (15.2): prune is reachable from the CLI and runs —
  // a GC function with zero callers is a tool, not a closed loop (constraint
  // closed-loop-must-have-probe-and-reader).
  try {
    const { pruneEvents } = await import("../agent-runner/flotilla/store.mjs");
    const dir = mkdtempSync(join(tmpdir(), "flotilla-gc-probe-"));
    try {
      const res = pruneEvents({ olderThan: Date.now() - 86_400_000, root: dir });
      if (!res?.ok) throw new Error(`pruneEvents not ok: ${JSON.stringify(res)}`);
      EVIDENCE.gc = { ok: true, kept: res.kept, dropped: res.dropped };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    EVIDENCE.gc = { ok: false, error: String(e?.message ?? e) };
    return { code: 1, reason: "gc_reader_unavailable", evidence: EVIDENCE };
  }

  // 4. acpx 安装态（version 与 manifest pin 一致）
  try {
    let manifestPin = null;
    if (existsSync(FLOTILLA_MANIFEST)) {
      const manifest = JSON.parse(readFileSync(FLOTILLA_MANIFEST, "utf8"));
      manifestPin = manifest?.acpx?.version ?? null;
    }

    // 尝试读取 acpx 包版本。`import("acpx/package.json")` needs an import
    // attribute on Node >=22 and throws ERR_IMPORT_ATTRIBUTE_MISSING — which a
    // bare catch turns into "not installed" on a machine that HAS acpx. Read it
    // through require, which has no such rule.
    let acpxVersion = null;
    try {
      acpxVersion = createRequire(import.meta.url)("acpx/package.json").version ?? null;
    } catch {
      // acpx genuinely not installed
      acpxVersion = null;
    }

    if (!manifestPin) {
      EVIDENCE.acpxPin = { ok: false, manifestPin: null, installedVersion: acpxVersion, note: "manifest pin not found" };
      return { code: 2, reason: "acpx_manifest_pin_missing", evidence: EVIDENCE };
    }

    if (!acpxVersion) {
      EVIDENCE.acpxPin = { ok: false, manifestPin, installedVersion: null, note: "acpx not installed or not importable" };
      return { code: 2, reason: "acpx_not_installed", evidence: EVIDENCE };
    }

    if (acpxVersion !== manifestPin) {
      EVIDENCE.acpxPin = { ok: false, manifestPin, installedVersion: acpxVersion, note: "version mismatch" };
      return { code: 2, reason: "acpx_pin_mismatch", evidence: EVIDENCE };
    }

    EVIDENCE.acpxPin = { ok: true, manifestPin, installedVersion: acpxVersion };
  } catch (e) {
    EVIDENCE.acpxPin = { ok: false, error: String(e?.message ?? e) };
    return { code: 2, reason: "acpx_check_failed", evidence: EVIDENCE };
  }

  // 全部通过
  return { code: 0, reason: "all_checks_passed", evidence: EVIDENCE };
}

function main() {
  const args = process.argv.slice(2);
  const json = args.includes("--json");

  runProbe({ json }).then((result) => {
    if (json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      const status = result.code === 0 ? "OK" : result.code === 1 ? "RED" : result.code === 2 ? "UNKNOWN" : "SKIPPED";
      console.log(`flotilla-runtime: ${status} (${result.reason})`);
    }
    process.exit(result.code);
  }).catch((e) => {
    if (json) {
      console.log(JSON.stringify({ code: 1, reason: "probe_exception", evidence: EVIDENCE, error: String(e) }, null, 2));
    } else {
      console.log(`flotilla-runtime: RED (probe_exception: ${e.message})`);
    }
    process.exit(1);
  });
}

main();