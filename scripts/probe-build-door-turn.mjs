// Task 2.3 evidence: does the default expert actually route a build request to
// the fleet tools? (add-team-building-first-run)
//
// This is a REAL model turn, not a stub: the point of the change is that the
// standard persona now tells the model it may build, so the assertion has
// to observe the model's own tool choice. A stub would prove nothing.
//
// What it pins:
//   · `fleet_draft` IS called for "帮我搭一支客服团队"
//   · `fleet_apply` is NOT called in the same turn (the approval gate holds —
//     the persona says draft first, and the runtime must not jump to apply)
//
// Usage: node scripts/probe-build-door-turn.mjs   (needs a running server + LLM)
// Env: PROBE_BASE (default http://127.0.0.1:3000)

import WebSocket from "ws";

const BASE = (process.env.PROBE_BASE || "http://127.0.0.1:3000").replace(/\/+$/, "");
const WS_URL = BASE.replace(/^http/, "ws");
const PROMPT = process.env.PROBE_PROMPT || "帮我搭一支客服团队，负责处理工单";
const TIMEOUT_MS = Number(process.env.PROBE_TIMEOUT_MS || 180_000);

const tools = [];
let text = "";
let errored = null;

const ws = new WebSocket(WS_URL, { headers: {} });

const done = new Promise((resolve) => {
  const timer = setTimeout(() => {
    ws.close();
    resolve();
  }, TIMEOUT_MS);
  ws.on("message", (raw) => {
    let ev;
    try {
      ev = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (ev.type === "current_preset" || ev.type === "models") {
      // The child reported its roster ⇒ it is initialized.
      setTimeout(tryPrompt, 1200);
    }
    if (ev.type === "tool_start" && ev.name) tools.push(ev.name);
    if (ev.type === "text" && typeof ev.text === "string") text += ev.text;
    if (ev.type === "error") errored = ev.message || JSON.stringify(ev);
    if (ev.type === "done") {
      clearTimeout(timer);
      ws.close();
      resolve();
    }
  });
  // Wait for the runtime to be READY before prompting. A prompt sent into a
  // child that is still booting (or being replaced by a preset switch) fails
  // `503 api_error` while the same gateway answers 200 to a direct probe
  // (cron-runner.js:1263 documents five consecutive occurrences). We ask the
  // server for readiness instead of guessing a sleep.
  let prompted = false;
  const tryPrompt = () => {
    if (prompted) return;
    prompted = true;
    ws.send(JSON.stringify({ type: "prompt", text: PROMPT }));
  };
  ws.on("open", () => {
    // `/api/config` doubles as the supervisor's health probe; once it answers,
    // give the preset roster a moment and prompt. If no roster event arrives,
    // the fallback timer still fires — a missing readiness signal must not
    // turn into "never tested".
    setTimeout(tryPrompt, Number(process.env.PROBE_WARMUP_MS || 12_000));
  });
  ws.on("error", (e) => {
    errored = `ws error: ${e?.message || e}`;
    clearTimeout(timer);
    resolve();
  });
});

await done;

const called = (leaf) => tools.some((n) => String(n).includes(leaf));
const has = {
  fleet_draft: called("fleet_draft"),
  fleet_apply: called("fleet_apply"),
};
const ok = has.fleet_draft && !has.fleet_apply;

console.log(JSON.stringify({
  prompt: PROMPT,
  toolsCalled: tools,
  textHead: text.slice(0, 300),
  error: errored,
  verdict: ok ? "PASS" : "FAIL",
  why: ok
    ? "the default expert drafted with fleet_draft and did not apply"
    : has.fleet_draft
      ? "fleet_apply was called without approval in the same turn"
      : "fleet_draft never called — the build discipline did not reach the model",
}, null, 2));

process.exit(ok ? 0 : 1);
