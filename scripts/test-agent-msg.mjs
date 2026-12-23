// ── facet msg CLI contract (openspec: facet-agent-comm 1.3) ─────────────────
// Temp sqlite fixture via --store; no real ledger touched.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const CLI = path.join(REPO, "scripts", "agent-msg.mjs");
const FACET = path.join(REPO, "facet", "cli", "facet.js");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "agent-msg-cli-"));
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

let n = 0;
function storePath() {
  n += 1;
  return path.join(TMP, `store-${n}.db`);
}

function run(args, { bin = CLI, env = {} } = {}) {
  const r = spawnSync(process.execPath, [bin, ...args], {
    encoding: "utf8",
    timeout: 30_000,
    env: { ...process.env, FACET_LANG: "zh-CN", ...env },
  });
  let json = null;
  try {
    json = JSON.parse((r.stdout || "").trim().split("\n").pop());
  } catch {
    json = null;
  }
  let err = null;
  try {
    err = JSON.parse((r.stderr || "").trim().split("\n").pop());
  } catch {
    err = null;
  }
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, json, err };
}

const T0 = 1_700_000_000_000;

test("send request → {ok:true, created:true, message{id,form,state:open}} lands in steward inbox", () => {
  const store = storePath();
  const sent = run([
    "send", "--store", store, "--now", String(T0),
    "--from", "role:tide-worker", "--to", "role:tide-steward",
    "--form", "request", "--title", "旧 sqlite 影子台账 vs PG 真台账",
    "--body", "按卡给的 --db ~/.facet/tide.db 跑 ok:false；导出 TIDE_PG_* 后 ok:true",
    "--refs", "task:bl-tide-dashboard-story-evidence-batch1--merge,change:foo",
    "--dedupe-key", "tide-blocker:ledger:fp_abc",
  ]);
  assert.equal(sent.code, 0, sent.stderr);
  assert.equal(sent.json.ok, true);
  assert.equal(sent.json.created, true);
  assert.equal(sent.json.merged, false);
  assert.equal(sent.json.message.form, "request");
  assert.equal(sent.json.message.state, "open");
  assert.match(sent.json.message.id, /^amsg_/);
  assert.equal(sent.json.message.dueAt, T0 + 24 * 3600_000);
  assert.deepEqual(sent.json.message.refs, ["task:bl-tide-dashboard-story-evidence-batch1--merge", "change:foo"]);

  const inbox = run(["inbox", "--store", store, "--to", "role:tide-steward", "--now", String(T0)]);
  assert.equal(inbox.code, 0, inbox.stderr);
  assert.equal(inbox.json.count, 1);
  assert.equal(inbox.json.open, 1);
  assert.equal(inbox.json.overdue, 0);
  assert.equal(inbox.json.messages[0].id, sent.json.message.id);

  // same dedupeKey again → merged, occurrences=2
  const again = run([
    "send", "--store", store, "--now", String(T0 + 1000),
    "--from", "role:tide-worker", "--to", "role:tide-steward",
    "--form", "request", "--title", "旧 sqlite 影子台账 vs PG 真台账",
    "--dedupe-key", "tide-blocker:ledger:fp_abc",
  ]);
  assert.equal(again.code, 0, again.stderr);
  assert.equal(again.json.created, false);
  assert.equal(again.json.merged, true);
  assert.equal(again.json.message.occurrences, 2);
});

test("ack → acked; resolve --note → resolved with resolvedBy; list --overdue sees stale open items", () => {
  const store = storePath();
  const sent = run(["send", "--store", store, "--now", String(T0), "--from", "role:tide-worker", "--to", "role:tide-steward", "--form", "request", "--title", "卡点A"]);
  const id = sent.json.message.id;

  // still open past dueAt → owed ack is overdue
  const overdueOpen = run(["list", "--overdue", "--store", store, "--now", String(T0 + 25 * 3600_000)]);
  assert.equal(overdueOpen.code, 0, overdueOpen.stderr);
  assert.equal(overdueOpen.json.count, 1);
  assert.equal(overdueOpen.json.messages[0].id, id);

  const acked = run(["ack", id, "--store", store, "--now", String(T0 + 5), "--by", "role:tide-steward"]);
  assert.equal(acked.code, 0, acked.stderr);
  assert.equal(acked.json.message.state, "acked");
  assert.equal(acked.json.message.ackedBy, "role:tide-steward");

  // acked meets the ack obligation → no longer in the overdue list
  const overdueAcked = run(["list", "--overdue", "--store", store, "--now", String(T0 + 25 * 3600_000)]);
  assert.equal(overdueAcked.json.count, 0);

  const done = run(["resolve", id, "--store", store, "--now", String(T0 + 30 * 3600_000), "--by", "role:tide-steward", "--note", "已修：走 PG 台账"]);
  assert.equal(done.code, 0, done.stderr);
  assert.equal(done.json.message.state, "resolved");
  assert.equal(done.json.message.resolvedBy, "role:tide-steward");
  assert.equal(done.json.message.resolution, "已修：走 PG 台账");

  const overdueAfter = run(["list", "--overdue", "--store", store, "--now", String(T0 + 31 * 3600_000)]);
  assert.equal(overdueAfter.json.count, 0, "resolved items leave the overdue list");
});

test("ask + reply: reply carries replyTo/threadId of the parent; parent becomes answered; sender inbox sees it", () => {
  const store = storePath();
  const asked = run([
    "send", "--store", store, "--now", String(T0),
    "--from", "role:tide-worker", "--to", "role:tide-steward",
    "--form", "ask", "--title", "这个 change 的验收命令该走哪个库？",
    "--refs", "change:foo",
  ]);
  assert.equal(asked.code, 0, asked.stderr);
  const parent = asked.json.message;

  const replied = run([
    "reply", parent.id, "--store", store, "--now", String(T0 + 60_000),
    "--from", "role:tide-steward", "--body", "走 PG 台账（TIDE_PG_*），别用 --db 影子 sqlite",
  ]);
  assert.equal(replied.code, 0, replied.stderr);
  assert.equal(replied.json.reply.replyTo, parent.id);
  assert.equal(replied.json.reply.threadId, parent.threadId);
  assert.equal(replied.json.reply.from.kind, "role");
  assert.equal(replied.json.reply.from.id, "tide-steward");
  assert.equal(replied.json.reply.to.id, "tide-worker");
  assert.equal(replied.json.reply.form, "notice");
  assert.equal(replied.json.parent.state, "answered");
  assert.equal(replied.json.parent.answeredBy, "role:tide-steward");

  const workerInbox = run(["inbox", "--store", store, "--to", "role:tide-worker", "--now", String(T0 + 120_000)]);
  assert.equal(workerInbox.json.count, 1);
  assert.equal(workerInbox.json.messages[0].id, replied.json.reply.id);

  // replying again to an answered parent is an illegal transition → exit 1
  const dup = run(["reply", parent.id, "--store", store, "--from", "role:tide-steward", "--body", "again"]);
  assert.equal(dup.code, 1);
  assert.equal(dup.err.ok, false);
  assert.equal(dup.err.error.code, "illegal_transition");
});

test("invalid address / unknown subcommand / missing flag → exit 2 with JSON error on stderr", () => {
  const store = storePath();
  const badAddr = run(["send", "--store", store, "--from", "session:abc", "--to", "role:tide-steward", "--form", "request", "--title", "x"]);
  assert.equal(badAddr.code, 2);
  assert.equal(badAddr.stdout.trim(), "");
  assert.equal(badAddr.err.ok, false);
  assert.equal(badAddr.err.error.code, "invalid_address_kind");

  const badSub = run(["frobnicate", "--store", store]);
  assert.equal(badSub.code, 2);
  assert.equal(badSub.err.error.code, "unknown_subcommand");

  const missing = run(["send", "--store", store, "--from", "role:a", "--to", "role:b", "--form", "request"]);
  assert.equal(missing.code, 2);
  assert.equal(missing.err.error.code, "missing_title");

  const badForm = run(["send", "--store", store, "--from", "role:a", "--to", "role:b", "--form", "warp", "--title", "x"]);
  assert.equal(badForm.code, 2);
  assert.equal(badForm.err.error.code, "unknown_form");
});

test("operations on a missing id → exit 1 with JSON error", () => {
  const store = storePath();
  for (const args of [["ack", "amsg_nope"], ["resolve", "amsg_nope"], ["reply", "amsg_nope", "--from", "role:tide-steward"]]) {
    const r = run([...args, "--store", store]);
    assert.equal(r.code, 1, `${args[0]} missing id must exit 1`);
    assert.equal(r.err.ok, false);
    assert.equal(r.err.error.code, "not_found");
  }
});

test("list filters by state and to", () => {
  const store = storePath();
  run(["send", "--store", store, "--from", "role:tide-worker", "--to", "role:tide-steward", "--form", "notice", "--title", "A"]);
  const b = run(["send", "--store", store, "--from", "role:tide-worker", "--to", "role:tide-implementer", "--form", "request", "--title", "B"]);
  run(["resolve", b.json.message.id, "--store", store, "--by", "role:tide-implementer"]);

  const resolved = run(["list", "--store", store, "--state", "resolved"]);
  assert.equal(resolved.json.count, 1);
  assert.equal(resolved.json.messages[0].title, "B");

  const toSteward = run(["list", "--store", store, "--to", "role:tide-steward"]);
  assert.equal(toSteward.json.count, 1);
  assert.equal(toSteward.json.messages[0].title, "A");
});

test("facet msg interception exists and facet/cli/facet.js catalogues msg", () => {
  const src = fs.readFileSync(FACET, "utf8");
  assert.match(src, /if \(rawArgs\[0\] === "msg"\) \{/);
  assert.match(src, /name: "msg"/);

  const store = storePath();
  const viaFacet = spawnSync(process.execPath, [FACET, "msg", "inbox", "--to", "role:tide-steward", "--store", store], {
    encoding: "utf8",
    timeout: 30_000,
    env: { ...process.env, FACET_LANG: "zh-CN" },
  });
  assert.equal(viaFacet.status, 0, viaFacet.stderr);
  const doc = JSON.parse(viaFacet.stdout.trim().split("\n").pop());
  assert.equal(doc.ok, true);
  assert.equal(doc.to, "role:tide-steward");
});

test("facet msg send via facet CLI writes through the same store", () => {
  const store = storePath();
  const r = spawnSync(
    process.execPath,
    [FACET, "msg", "send", "--from", "role:tide-worker", "--to", "role:tide-steward", "--form", "request", "--title", "via facet", "--store", store, "--now", String(T0)],
    { encoding: "utf8", timeout: 30_000, env: { ...process.env, FACET_LANG: "zh-CN" } },
  );
  assert.equal(r.status, 0, r.stderr);
  const doc = JSON.parse(r.stdout.trim().split("\n").pop());
  assert.equal(doc.created, true);
  assert.equal(doc.message.title, "via facet");
  assert.equal(doc.message.dueAt, T0 + 24 * 3600_000);
});