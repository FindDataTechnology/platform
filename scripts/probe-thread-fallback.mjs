#!/usr/bin/env node
// ── Probe: task-conversation-surface hosted-fallback turn (4.1) ──────────────
//
// Real judge for the "运行目录不可达时走 hosted 回退" scenario. Against a broker
// running the change's code (facet server, local posture, port 3156 per the
// change's acceptance), this probe:
//   1. POSTs a `reply` message to a task thread (the task must be one whose
//      recorded runCwd does NOT exist on the broker machine);
//   2. polls the thread until the turn settles (turnRunning → false);
//   3. asserts the honest outcome pair from tasks.md 4.1:
//        - a `kind:ai` row appeared (provider configured → hosted turn), OR
//        - a `kind:system` row with meta.code `no_provider` appeared
//          (no provider → structured degradation);
//        - AND no `kind:system` row with meta.code `work_missing` appeared
//          (the old "agent can never answer" row must be gone).
//
// Exit: 0 = pass (assertion held), 1 = fail (named assertion), 2 = unknown
// (broker unreachable / auth / no settle in time — the judge cannot run here).
//
// Usage:
//   node scripts/probe-thread-fallback.mjs --base http://127.0.0.1:3156 --task <id>

const BASE = arg("base") ?? "http://127.0.0.1:3156";
const TASK = arg("task");
const TEXT = arg("text") ?? "hosted-fallback 探针：请用一句话说明当前状态。";
const TIMEOUT_MS = Number(arg("timeout") ?? 210_000) || 210_000;
const POLL_MS = 2_000;

if (!TASK) {
  console.error("usage: node scripts/probe-thread-fallback.mjs --base <url> --task <taskId>");
  process.exit(2);
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : null;
}

async function json(res) {
  try {
    return await res.json();
  } catch {
    return { ok: false, code: "bad_json", error: { reason: `HTTP ${res.status}` } };
  }
}

async function main() {
  const threadUrl = `${BASE}/api/tide/tasks/${encodeURIComponent(TASK)}/thread`;

  // 1. Send the reply message. Local posture accepts anonymous writes; a hosted
  //    posture answers 401/403 → the judge cannot run → unknown.
  let post;
  try {
    post = await fetch(threadUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: TEXT, reply: true }),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    console.error(`[probe] broker unreachable at ${BASE}: ${err?.cause?.code ?? err?.message}`);
    process.exit(2);
  }
  if (post.status === 401 || post.status === 403) {
    console.error(`[probe] broker refuses writes (HTTP ${post.status}) — hosted posture; judge cannot run here`);
    process.exit(2);
  }
  const posted = await json(post);
  if (!posted.ok) {
    console.error(`[probe] POST failed: ${JSON.stringify(posted)}`);
    process.exit(2);
  }
  const replyState = posted.reply?.state ?? "none";
  console.log(`[probe] posted reply: state=${replyState} (HTTP ${post.status})`);

  // 2. Poll until the turn settles.
  const deadline = Date.now() + TIMEOUT_MS;
  let thread = null;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, POLL_MS));
    const res = await fetch(`${threadUrl}?limit=500`, { signal: AbortSignal.timeout(10_000) });
    if (!res.ok) {
      console.error(`[probe] GET thread HTTP ${res.status}`);
      process.exit(2);
    }
    thread = await res.json();
    if (thread?.turnRunning === false) break;
  }
  if (!thread || thread?.turnRunning !== false) {
    console.error(`[probe] turn did not settle within ${TIMEOUT_MS / 1000}s — judge cannot conclude`);
    process.exit(2);
  }

  // 3. Assert on rows after our human message (clientMsgId null + body match).
  const messages = Array.isArray(thread?.messages) ? thread.messages : [];
  const mineIdx = messages.map((m) => m?.body).lastIndexOf(TEXT);
  const after = mineIdx >= 0 ? messages.slice(mineIdx + 1) : messages;
  const kinds = after.map((m) => `  [${m?.kind}] ${m?.meta?.code ?? ""} ${String(m?.body ?? "").slice(0, 80)}`);
  console.log(`[probe] rows after probe message (${after.length}):\n${kinds.join("\n") || "  (none)"}`);

  const sawAi = after.some((m) => m?.kind === "ai");
  const sawNoProvider = after.some((m) => m?.kind === "system" && m?.meta?.code === "no_provider");
  const sawWorkMissing = after.some((m) => m?.kind === "system" && m?.meta?.code === "work_missing");
  const sawOtherFailure = after.some(
    (m) => m?.kind === "system" && !["no_provider"].includes(m?.meta?.code) && m?.meta?.code,
  );

  console.log(`[probe] sawAi=${sawAi} sawNoProvider=${sawNoProvider} sawWorkMissing=${sawWorkMissing}`);
  if (!sawAi && !sawNoProvider) {
    if (sawOtherFailure) {
      console.error(`[probe] FAIL: no ai row and no no_provider row — got ${JSON.stringify(after.map((m) => m?.meta?.code ?? m?.kind))}`);
      process.exit(1);
    }
    console.error("[probe] FAIL: no ai row and no no_provider row (nothing conclusive after the message)");
    process.exit(1);
  }
  if (sawWorkMissing) {
    console.error("[probe] FAIL: work_missing row appeared — hosted fallback did not take over");
    process.exit(1);
  }
  console.log("[probe] PASS: ai row (hosted turn) or no_provider row appeared; work_missing absent");
  process.exit(0);
}

main().catch((err) => {
  console.error(`[probe] crashed: ${err?.message ?? err}`);
  process.exit(3);
});
