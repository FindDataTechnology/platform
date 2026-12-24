// ── tide-blocker-scan contract (openspec: facet-agent-comm 2.1 A3–A5) ──────
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { openAgentMessageDb, createAgentMessageStore, resetAgentMessageDbCache } from "../lib/agent-message-store.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCAN = path.join(HERE, "tide-blocker-scan.mjs");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "tide-blocker-scan-"));
test.after(() => {
  resetAgentMessageDbCache();
  fs.rmSync(TMP, { recursive: true, force: true });
});

const T0 = 1_700_000_000_000;

const FIXTURE = path.join(TMP, "closings.json");
fs.writeFileSync(
  FIXTURE,
  JSON.stringify([
    {
      task_id: "bl-tide-dashboard-story-evidence-batch1--merge",
      change_id: "tide-dashboard-story-evidence",
      settled_at: T0,
      text: "结论：打回。关键坑：必须走 PG 台账，按卡给的 --db ~/.facet/tide.db 跑 ok:false，导出 TIDE_PG_* 后 ok:true。",
    },
    {
      task_id: "bl-fix-judge-fix-package-test-faces--1.1",
      change_id: "fix-judge-fix-package-test-faces",
      settled_at: T0 + 1000,
      text: "本轮实现完成，补了 3 个测试。三条探针永远不会红，判据恒绿、没有区分力。",
    },
    {
      task_id: "bl-clean--1.1",
      change_id: "clean",
      settled_at: T0 + 2000,
      text: "三条验收全部通过，已提交并推送，改动只落在白名单两个文件里。",
    },
  ]),
);

function run(args) {
  const r = spawnSync(process.execPath, [SCAN, ...args], { encoding: "utf8", timeout: 30_000, env: { ...process.env } });
  let json = null;
  let err = null;
  try {
    json = JSON.parse((r.stdout || "").trim().split("\n").pop());
  } catch {
    json = null;
  }
  try {
    err = JSON.parse((r.stderr || "").trim().split("\n").pop());
  } catch {
    err = null;
  }
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, json, err };
}

test("scan from fixture → created>0; messages are request → role:tide-steward from role:tide-worker with task:/change: refs + tide-blocker dedupeKey", () => {
  const store = path.join(TMP, "store-a.db");
  const r = run(["--from-json", FIXTURE, "--store", store, "--now", String(T0 + 5000), "--since", "0"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.ok, true);
  assert.equal(r.json.scanned, 3);
  assert.equal(r.json.created, r.json.extracted);
  assert.ok(r.json.created >= 2, `expected >=2 blockers, got ${JSON.stringify(r.json)}`);
  assert.equal(r.json.merged, 0);
  assert.equal(r.json.backend, "sqlite");
  assert.ok(r.json.byCategory.ledger >= 1);
  assert.ok(r.json.byCategory.verification >= 1);

  const { db } = openAgentMessageDb({ sqlitePath: store });
  const s = createAgentMessageStore(db);
  const msgs = s.listAll({});
  assert.equal(msgs.length, r.json.created);
  for (const m of msgs) {
    assert.equal(m.form, "request");
    assert.equal(m.to.kind, "role");
    assert.equal(m.to.id, "tide-steward");
    assert.equal(m.from.kind, "role");
    assert.equal(m.from.id, "tide-worker");
    assert.ok(m.dedupeKey.startsWith("tide-blocker:"), `dedupeKey: ${m.dedupeKey}`);
    assert.ok(m.refs.some((x) => x.startsWith("task:")), "has task: ref");
    assert.ok(m.refs.some((x) => x.startsWith("change:")), "has change: ref");
    assert.equal(m.state, "open");
  }
  const ledger = msgs.find((m) => m.dedupeKey.startsWith("tide-blocker:ledger:"));
  assert.ok(ledger, "ledger blocker stored");
  assert.ok(ledger.refs.includes("task:bl-tide-dashboard-story-evidence-batch1--merge"));
  assert.ok(ledger.refs.includes("change:tide-dashboard-story-evidence"));
});

test("second scan of the same fixture → created=0, merged=first.created, occurrences=2", () => {
  const store = path.join(TMP, "store-b.db");
  const first = run(["--from-json", FIXTURE, "--store", store, "--now", String(T0 + 5000), "--since", "0"]);
  assert.equal(first.code, 0, first.stderr);
  const second = run(["--from-json", FIXTURE, "--store", store, "--now", String(T0 + 9000), "--since", "0"]);
  assert.equal(second.code, 0, second.stderr);
  assert.equal(second.json.created, 0);
  assert.equal(second.json.merged, first.json.created);
  assert.equal(second.json.extracted, first.json.extracted);

  const { db } = openAgentMessageDb({ sqlitePath: store });
  const s = createAgentMessageStore(db);
  const msgs = s.listAll({});
  assert.equal(msgs.length, first.json.created, "no new rows on the second pass");
  for (const m of msgs) assert.equal(m.occurrences, 2);
});

test("--dry-run never writes the store (file not created; nothing inserted)", () => {
  const store = path.join(TMP, "store-dry.db");
  const r = run(["--from-json", FIXTURE, "--store", store, "--dry-run", "--now", String(T0 + 5000), "--since", "0"]);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.json.dryRun, true);
  assert.equal(r.json.created, 0);
  assert.equal(r.json.merged, 0);
  assert.equal(r.json.wouldCreate, r.json.extracted);
  assert.ok(r.json.extracted >= 2);
  assert.equal(fs.existsSync(store), false, "dry-run must not create the sqlite file");
});

test("--since filters rows by settled_at (fixture rows older than window are skipped)", () => {
  const store = path.join(TMP, "store-since.db");
  const r = run(["--from-json", FIXTURE, "--store", store, "--now", String(T0 + 10 * 3600_000), "--since", String(T0 + 500)]);
  assert.equal(r.code, 0, r.stderr);
  // fixture rows kept at settled_at >= since → the two later rows; the clean one has no signal
  assert.equal(r.json.scanned, 2);
  assert.equal(r.json.created, 1);
});

test("invalid address → exit 2 JSON error; missing PG target without fixture → exit 1", () => {
  const bad = run(["--from-json", FIXTURE, "--to", "session:abc", "--store", path.join(TMP, "x.db")]);
  assert.equal(bad.code, 2);
  assert.equal(bad.err.ok, false);
  assert.equal(bad.err.error.code, "invalid_address_kind");

  // Hermetic child env: without TIDE_PG_ENV_FILE the real-process fallback
  // reads ~/.facet/tide-pg.env and finds the live PG on any machine that runs
  // Tide, turning this "no target" case into exit 0 and failing the assertion
  // (2026-12-24 review blocked facet-agent-comm on exactly this).
  const noPg = spawnSync(process.execPath, [SCAN, "--store", path.join(TMP, "y.db")], {
    encoding: "utf8",
    timeout: 30_000,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      FACET_LANG: "zh-CN",
      TIDE_PG_ENV_FILE: path.join(TMP, "no-such-tide-pg.env"),
    },
  });
  assert.equal(noPg.status, 1, noPg.stderr);
  const doc = JSON.parse((noPg.stderr || "").trim().split("\n").pop());
  assert.equal(doc.ok, false);
  assert.ok(["no_pg_target", "internal_error"].includes(doc.error.code), `code: ${doc.error.code}`);
});