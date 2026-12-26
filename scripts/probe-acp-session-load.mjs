#!/usr/bin/env node
// Real ACP session continuity probe: two independent processes, same sessionId.
// Proves a restarted harness resumes the agent-side transcript via session/load
// (or legacy session/resume), rather than falling back to a blank session/new.
//
//   node scripts/probe-acp-session-load.mjs
//   FACET_ACP_BIN=/path/to/doubao node scripts/probe-acp-session-load.mjs
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AcpHarnessAdapter } from "../agent-runner/harness/acp.js";

const bin = process.env.FACET_ACP_BIN || path.join(os.homedir(), ".local/share/doubao-native/node_modules/.bin/doubao");
const args = (process.env.FACET_ACP_ARGS || "acp serve -y").split(" ").filter(Boolean);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-acp-load-probe-"));
const sessionId = `facet-probe-load-${Date.now().toString(36)}${Math.floor(Math.random() * 1e4).toString(36)}`;
const token = "蓝鲸7742";
const silent = { info() {}, warn() {}, error() {} };
const report = { probe: "acp-session-load", sessionId, cwd: dir, binary: bin, first: null, second: null, ok: false };
function makeAdapter() {
  return new AcpHarnessAdapter({
    key: "acp-load-probe",
    spawnSpec: { command: bin, args, cwd: dir, env: { ...process.env } },
    log: silent,
    env: process.env,
  });
}
try {
  const a = makeAdapter();
  await a.start();
  const t1 = await a.turn(sessionId, `请记住一个词：${token}。只回复“已记住”。`, { cwd: dir, maxMs: 120000, hardCapMs: 180000 });
  report.first = { resumed: t1.resumed, text: String(t1.text || "").slice(0, 200) };
  await a.stop();
  const b = makeAdapter();
  await b.start();
  const t2 = await b.turn(sessionId, "我刚才让你记住的词是什么？只回复那个词。", { cwd: dir, maxMs: 120000, hardCapMs: 180000 });
  report.second = { resumed: t2.resumed, text: String(t2.text || "").slice(0, 200) };
  await b.stop();
  report.ok = report.second.resumed === "resume" && String(t2.text || "").includes(token);
} catch (err) {
  report.error = String(err?.message || err);
}
try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
console.log(JSON.stringify(report, null, 2));
process.exit(report.ok ? 0 : 1);
