#!/usr/bin/env node
// Real ACP chat park/unpark probe.
// One logical AcpChatSession + real doubao ACP:
//   1) start + turn 1, capture child pid/RSS, park -> child must be gone, checkpoint written
//   2) turn 2 on the same session -> must resume via session/load and recall turn 1's token
//   3) reload the persisted record in a fresh AcpChatSession (service restart) -> resume + recall
//
//   PATH="$HOME/.local/share/doubao-native/node_modules/.bin:$PATH" node scripts/probe-acp-chat-park.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { AcpChatSession, emptySessionRecord } from "../facet/acp-chat.js";
import { localAcpSpawnSpec } from "../server/acp-local-harnesses.js";

const token = "蓝鲸7742";
const silent = { info() {}, warn() {}, error() {} };
const root = fs.mkdtempSync(path.join(os.tmpdir(), "facet-acp-chat-park-probe-"));
const workspace = path.join(root, "workspace");
const dataRoot = path.join(root, "data");
const storeDir = path.join(dataRoot, "acp-chat");
fs.mkdirSync(workspace, { recursive: true });
const report = {
  probe: "acp-chat-park",
  workspace,
  token,
  turn1: null,
  park1: null,
  turn2: null,
  restartTurn: null,
  ok: false,
};

function psRssKb(pid) {
  try {
    const out = execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).trim();
    return out ? Number(out) : null;
  } catch {
    return null;
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function textOf(turn) {
  return (turn?.blocks ?? [])
    .filter((block) => block.kind === "text")
    .map((block) => block.text)
    .join("");
}

function spawnSpecFor(harness, opts) {
  const spec = localAcpSpawnSpec(harness, { ...opts, dataRoot });
  if (!spec) return spec;
  return spec;
}

const record = emptySessionRecord({
  id: `acp-park-probe-${Date.now().toString(36)}`,
  harness: "doubao",
  cwd: workspace,
});
let session;
let restarted;
try {
  session = new AcpChatSession({
    record,
    storeDir,
    log: silent,
    spawnSpecFor,
    autoParkAfterTurn: false,
  });
  await session.ensureStarted();
  const pid1 = session.proc?.pid ?? null;
  const rss1 = pid1 ? psRssKb(pid1) : null;
  const t1Started = Date.now();
  const first = await session.runTurn(`请记住一个词：${token}。只回复“已记住”。`, () => {});
  report.turn1 = {
    status: first.status,
    text: textOf(first).slice(0, 200),
    error: first.error ?? null,
    durationMs: Date.now() - t1Started,
    pid: pid1,
    rssKb: rss1,
    acpSessionId: session.record.acpSessionId,
    residentBeforePark: session.resident,
  };
  const park1Started = Date.now();
  const parked = await session.park("probe-turn-end");
  report.park1 = {
    ...parked,
    tookMs: Date.now() - park1Started,
    aliveAfterPark: pid1 ? alive(pid1) : null,
    lifecycle: session.record.lifecycle,
    checkpointWritten: Boolean(session.record.sessionCheckpoint?.parkedAt),
    checkpoint: session.record.sessionCheckpoint,
  };

  session.autoParkAfterTurn = true;
  const t2Started = Date.now();
  const second = await session.runTurn("我刚才让你记住的词是什么？只回复那个词。", () => {});
  report.turn2 = {
    status: second.status,
    text: textOf(second).slice(0, 200),
    error: second.error ?? null,
    containsToken: textOf(second).includes(token),
    durationMs: Date.now() - t2Started,
    resumeState: session.record.resumeState,
    parkedAfterTurn: session.parked,
    residentAfterTurn: session.resident,
    pidAfterPark: session.record.lifecycle?.pid ?? null,
    aliveAfterAutoPark: session.record.lifecycle?.pid ? alive(session.record.lifecycle.pid) : null,
    lastStderr: session.lastStderr ?? null,
  };

  const reloaded = JSON.parse(fs.readFileSync(path.join(storeDir, `${record.id}.json`), "utf8"));
  restarted = new AcpChatSession({
    record: reloaded,
    storeDir,
    log: silent,
    spawnSpecFor,
    autoParkAfterTurn: true,
  });
  const t3Started = Date.now();
  const third = await restarted.runTurn("再重复一次刚才那个词，只回复那个词。", () => {});
  report.restartTurn = {
    status: third.status,
    text: textOf(third).slice(0, 200),
    error: third.error ?? null,
    containsToken: textOf(third).includes(token),
    durationMs: Date.now() - t3Started,
    resumeState: restarted.record.resumeState,
    parkedAfterTurn: restarted.parked,
    residentAfterTurn: restarted.resident,
  };

  report.ok =
    report.turn1.status === "done" &&
    report.park1.parked === true &&
    report.park1.aliveAfterPark === false &&
    report.turn2.containsToken === true &&
    report.turn2.resumeState?.state === "resumed" &&
    report.turn2.residentAfterTurn === false &&
    report.turn2.aliveAfterAutoPark === false &&
    report.restartTurn.containsToken === true &&
    report.restartTurn.resumeState?.state === "resumed" &&
    report.restartTurn.residentAfterTurn === false;
} catch (err) {
  report.error = String(err?.stack || err?.message || err);
} finally {
  try {
    await session?.stop();
  } catch {}
  try {
    await restarted?.stop();
  } catch {}
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {}
}
fs.writeFileSync("/tmp/probe-acp-chat-park.json", JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
process.exit(report.ok ? 0 : 1);
