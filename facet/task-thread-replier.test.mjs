// ── task-thread-replier tests (openspec: facet-task-conversations 3.2) ────
//
// The pure half of the turn path, against injected exec seams:
//   · no session / no runCwd → honest no_worker_session refusal, zero spawns;
//   · missing worktree → work_missing, zero spawns;
//   · a good JSON line → text + meta (harness/sessionId/durationMs);
//   · timeout → turn_timeout; garbage output → bad_output; error doc → turn_failed.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseTurnOutput, runThreadTurn } from "./task-thread-replier.js";

function taskWith({ runCwd = null } = {}) {
  return { taskId: "t1", card: { source: { tide: runCwd ? { runCwd } : {} } } };
}
const sessionEvents = [{ kind: "task.session", detail: { facetSessionId: "sid-9" } }];

function fakeExec({ stdout = "", stderr = "", err = null } = {}) {
  const calls = [];
  const impl = (cmd, args, opts, cb) => {
    calls.push({ cmd, args, opts });
    setImmediate(() => cb(err, stdout, stderr));
  };
  return { impl, calls };
}

test("parseTurnOutput tolerates noise lines and picks the last JSON object", () => {
  const out = "warming up\n{not json}\n{\"ok\":true,\"text\":\"hey\",\"sessionId\":\"s\"}\n";
  assert.deepEqual(parseTurnOutput(out), { ok: true, text: "hey", sessionId: "s" });
  assert.equal(parseTurnOutput("no json here"), null);
});

test("no session → no_worker_session, zero spawns", async () => {
  const { impl, calls } = fakeExec();
  const r = await runThreadTurn({ task: taskWith({ runCwd: os.tmpdir() }), events: [], text: "x", execFileImpl: impl });
  assert.equal(r.ok, false);
  assert.equal(r.code, "no_worker_session");
  assert.equal(calls.length, 0);
});

test("no runCwd → no_worker_session, zero spawns", async () => {
  const { impl, calls } = fakeExec();
  const r = await runThreadTurn({ task: taskWith({}), events: sessionEvents, text: "x", execFileImpl: impl });
  assert.equal(r.ok, false);
  assert.equal(r.code, "no_worker_session");
  assert.equal(calls.length, 0);
});

test("missing worktree → work_missing, zero spawns", async () => {
  const { impl, calls } = fakeExec();
  const r = await runThreadTurn({
    task: taskWith({ runCwd: "/nonexistent/definitely/not/here" }),
    events: sessionEvents,
    text: "x",
    execFileImpl: impl,
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, "work_missing");
  assert.equal(calls.length, 0);
});

test("good turn → ok with text and meta", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "replier-"));
  const { impl, calls } = fakeExec({ stdout: '{"ok":true,"text":"done it","harness":"doux","sessionId":"sid-9","stopReason":"end"}\n' });
  const r = await runThreadTurn({
    task: taskWith({ runCwd: dir }),
    events: sessionEvents,
    text: "please",
    execFileImpl: impl,
    env: { FACET_HARNESS: "doux", FACET_BIN: "/fake/facet" },
  });
  assert.equal(r.ok, true);
  assert.equal(r.text, "done it");
  assert.equal(r.meta.sessionId, "sid-9");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, "/fake/facet");
  assert.deepEqual(calls[0].args.slice(0, 3), ["chat", "--harness", "doux"]);
  assert.ok(calls[0].args.includes("--resume") && calls[0].args.includes("sid-9"));
});

test("timeout → turn_timeout", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "replier-"));
  const timeoutErr = Object.assign(new Error("Command failed: timed out"), { killed: true, signal: "SIGTERM" });
  const { impl } = fakeExec({ err: timeoutErr });
  const r = await runThreadTurn({ task: taskWith({ runCwd: dir }), events: sessionEvents, text: "x", execFileImpl: impl, env: {} });
  assert.equal(r.ok, false);
  assert.equal(r.code, "turn_timeout");
});

test("garbage stdout → bad_output", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "replier-"));
  const { impl } = fakeExec({ stdout: "totally not json" });
  const r = await runThreadTurn({ task: taskWith({ runCwd: dir }), events: sessionEvents, text: "x", execFileImpl: impl, env: {} });
  assert.equal(r.ok, false);
  assert.equal(r.code, "bad_output");
});

test("error doc → turn_failed", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "replier-"));
  const { impl } = fakeExec({ stdout: '{"ok":false,"error":"provider down"}\n' });
  const r = await runThreadTurn({ task: taskWith({ runCwd: dir }), events: sessionEvents, text: "x", execFileImpl: impl, env: {} });
  assert.equal(r.ok, false);
  assert.equal(r.code, "turn_failed");
});
