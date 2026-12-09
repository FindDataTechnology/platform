#!/usr/bin/env node
// ── verify-facet-cli-pack-offline.mjs (pack-headless D8) ────────────────────
//
// Acceptance for "pack capability without the dashboard": a machine with only
// node + the facet CLI, NO 壹座 service, NO platform credential, NO external
// network, and NO dashboard/IDE open:
//
//   `facet chat --pack <tide-coding-roles manifest> --agent tide-reviewer
//    --prompt "…"`  → ONE turn returns text
//   and the pack's persona + skills were materialized into the session
//   workspace AND injected into the model request's system prompt.
//
//   `facet run --pack … --role tide-dispatch --task "…"` → local dispatch
//   `facet run --pack … --role tide-implementer --task "…" --endpoint <a2a>`
//     → the declared a2a path, honestly reported
//
// The only model endpoint is a local Messages stub; all external HTTPS dies on
// a dead proxy; platform env vars are removed before the CLI spawns.
//
//   node scripts/verify-facet-cli-pack-offline.mjs
//   TIDE_PACK_MANIFEST=/path/to/tide-coding-roles/manifest.json node …
//
// Exit 0 = green; 1 = a named assertion failed.

import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { startMessagesStub } from "../packages/facet-kernel/scripts/messages-stub.mjs";

const REPO = resolve(import.meta.dirname, "..");
const CLI = join(REPO, "facet", "cli", "facet.js");
const TIDE = process.env.TIDE_PACK_MANIFEST
  || "/Users/chengsishi/finddata/fleet-packs/tide/tide-coding-roles/manifest.json";
const STUB_TEXT = "Hello from the local offline stub (pack turn).";
const A2A_TEXT = "A2A stub: task accepted by the remote role.";
const BYOK_KEY = "dummy-pack-byok-key";
const PERSONA_NEEDLE = "你是潮汐开发舰队的审核岗";
const SKILL_NEEDLE = "潮汐 OpenSpec 操作手册";

const LOG = (line) => console.log(`[facet-cli-pack-offline] ${line}`);
const PLATFORM_ENV = /^(CIYUAN|DOUBAO|PLATFORM|AGENT_RUNNER|REGISTRY|SEARCH_RELAY|FEISHU|LARK|TCR_|COZE|SUB2API|TOKEN_|FACET_A2A)/i;

function sanitizedEnv(home, stubUrl) {
  const env = { ...process.env, HOME: home, FACET_HOME: home };
  const removed = [];
  for (const key of Object.keys(env)) {
    if (PLATFORM_ENV.test(key)) {
      delete env[key];
      removed.push(key);
    }
    if (/^FACET_(PROVIDER|LLM_KEY|CREDENTIALS|API_KEY)/.test(key)) {
      delete env[key];
      removed.push(key);
    }
  }
  // Dead proxy: every external HTTPS fails; the local stubs are NO_PROXY'd.
  Object.assign(env, {
    HTTP_PROXY: "http://127.0.0.1:1",
    HTTPS_PROXY: "http://127.0.0.1:1",
    ALL_PROXY: "http://127.0.0.1:1",
    NO_PROXY: "127.0.0.1,localhost",
    no_proxy: "127.0.0.1,localhost",
    FACET_BASE: stubUrl, // even the market URL points at the local stub (404s)
    FACET_REGISTRY: stubUrl,
  });
  return { env, removed };
}

function runCli(args, env) {
  return new Promise((resolvePromise) => {
    const child = execFile(process.execPath, [CLI, ...args], { env, timeout: 180_000 }, (err, stdout, stderr) => {
      resolvePromise({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout, stderr });
    });
    child.stdin?.end();
  });
}

// A minimal A2A JSON-RPC endpoint: one message/send, one text part back.
function startA2AStub({ text }) {
  const requests = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      requests.push({ method: req.method, url: req.url, body });
      const parsed = (() => {
        try { return JSON.parse(body); } catch { return null; }
      })();
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        jsonrpc: "2.0",
        id: parsed?.id ?? null,
        result: {
          kind: "message",
          role: "assistant",
          message_id: "m-a2a-stub",
          parts: [{ kind: "text", text }],
        },
      }));
    });
  });
  return new Promise((resolvePromise) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolvePromise({
        url: `http://127.0.0.1:${port}`,
        requests,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

const home = mkdtempSync(join(tmpdir(), "facet-pack-offline-home-"));
const modelBodies = [];
const stub = await startMessagesStub({
  text: STUB_TEXT,
  model: "deepseek-flash",
  onRequest: (_entry, body) => modelBodies.push(body),
});
const { env, removed } = sanitizedEnv(home, stub.url);
const a2a = await startA2AStub({ text: A2A_TEXT });

try {
  LOG("D8 — pack capability without the dashboard: no platform, no external net, no IDE");
  LOG(`node ${process.versions.node} · cli ${CLI}`);
  LOG(`pack under test: ${TIDE}${existsSync(TIDE) ? "" : " (MISSING)"}`);
  LOG(`platform env removed before spawn: ${removed.length ? removed.join(", ") : "(none present)"}`);
  LOG(`external network: dead proxy 127.0.0.1:1; model stub ${stub.url}; a2a stub ${a2a.url}`);
  if (!existsSync(TIDE)) throw new Error(`the tide pack manifest is not on this machine: ${TIDE}（TIDE_PACK_MANIFEST 可覆盖）`);

  // Step 1 — BYOK file (the same three-field seam chat uses).
  const provider = await runCli(["provider", "--base-url", stub.url, "--api-key", BYOK_KEY, "--model", "deepseek-flash"], env);
  LOG(`step 1: facet provider (exit ${provider.code})`);
  if (provider.code !== 0) throw new Error(`facet provider failed: ${provider.stderr}`);

  // Step 2 — the acceptance turn: chat --pack --agent.
  const prompt = "用审核岗的判据说一句：这次 pack 会话跑起来了吗？";
  const chat = await runCli(["chat", "--pack", TIDE, "--agent", "tide-reviewer", "--prompt", prompt], env);
  LOG(`step 2: facet chat --pack <tide> --agent tide-reviewer (exit ${chat.code})`);
  process.stdout.write(chat.stdout);
  if (chat.stderr) process.stdout.write(`stderr: ${chat.stderr}`);
  if (chat.code !== 0) throw new Error(`facet chat --pack failed: ${chat.stderr}`);

  if (!chat.stdout.includes(STUB_TEXT)) throw new Error("the pack turn did not return the stub's text");
  if (!chat.stdout.includes("潮汐开发六岗岗位包")) throw new Error("the pack banner did not name the pack");
  if (!chat.stdout.includes("tide-reviewer")) throw new Error("the chosen agent is not named in the output");
  if (!/\[turn ok · harness dsh .*pack tide-coding-roles\/tide-reviewer/.test(chat.stdout)) {
    throw new Error("the turn did not report the pack/agent it ran");
  }

  // Evidence 1 — materialization in the session workspace.
  const packRoot = join(home, ".facet", "chat", "workspace", ".facet", "pack", "tide-coding-roles", "tide-reviewer");
  const personaFile = join(packRoot, "persona.md");
  const skillFile = join(packRoot, "skills", "tide-openspec-workflow", "SKILL.md");
  const promptFile = join(packRoot, "system-prompt.md");
  if (!existsSync(personaFile)) throw new Error(`persona.md was not materialized at ${personaFile}`);
  if (!existsSync(skillFile)) throw new Error(`skill SKILL.md was not materialized at ${skillFile}`);
  if (!existsSync(promptFile)) throw new Error(`system-prompt.md was not materialized at ${promptFile}`);
  const personaText = readFileSync(personaFile, "utf8");
  const skillText = readFileSync(skillFile, "utf8");
  if (!personaText.includes(PERSONA_NEEDLE)) throw new Error("persona.md does not carry the pack persona");
  if (!skillText.includes(SKILL_NEEDLE)) throw new Error("SKILL.md does not carry the pack skill body");
  LOG(`workspace: ${packRoot}`);
  LOG(`  persona.md ${personaText.length}B · contains 「${PERSONA_NEEDLE}」`);
  LOG(`  skills/tide-openspec-workflow/SKILL.md ${skillText.length}B · contains 「${SKILL_NEEDLE}」`);

  // Evidence 2 — the model actually received it (the request body).
  const modelReqs = stub.requests.filter((r) => /\/v1\/messages(\?|$)/.test(r.url ?? ""));
  if (modelReqs.length < 1) throw new Error(`no model request reached the stub (requests: ${JSON.stringify(stub.requests)})`);
  const packBody = modelBodies.find((b) => b.includes(PERSONA_NEEDLE) && b.includes(SKILL_NEEDLE));
  if (!packBody) throw new Error("the model request body carried neither the pack persona nor the skill body");
  LOG(`model request: ${modelReqs.length} → ${modelReqs[0].method} ${modelReqs[0].url} (auth=${modelReqs[0].auth}, ${modelReqs[0].bodyBytes}B)`);
  LOG("  system prompt carried the pack persona + skill body (asserted on the wire body)");

  // MCP declarations are named, never implied to be connected.
  if (!chat.stdout.includes("fd-memory")) throw new Error("the pack's declared MCP reference was not reported");
  if (!chat.stdout.includes("本次本地会话未接入")) throw new Error("the MCP declaration was not honestly marked as unconnected");

  // Step 3 — local role dispatch.
  const task = "审这条变更：headless 入口是否真能跑通一个回合？";
  const localRun = await runCli(["run", "--pack", TIDE, "--role", "tide-dispatch", "--task", task], env);
  LOG(`step 3: facet run --pack <tide> --role tide-dispatch --task … (exit ${localRun.code})`);
  process.stdout.write(localRun.stdout);
  if (localRun.stderr) process.stdout.write(`stderr: ${localRun.stderr}`);
  if (localRun.code !== 0) throw new Error(`facet run (local) failed: ${localRun.stderr}`);
  if (!localRun.stdout.includes("路径  local")) throw new Error("the local dispatch path was not reported");
  if (!/\[run ok · path=local/.test(localRun.stdout)) throw new Error("the local dispatch did not settle as local");
  if (!localRun.stdout.includes(STUB_TEXT)) throw new Error("the local dispatch returned no model text");
  if (!localRun.stdout.includes(`${task}`)) throw new Error("the task text is missing from the local dispatch output");

  // Step 4 — declared a2a + endpoint → A2A, honestly reported.
  const a2aRun = await runCli(["run", "--pack", TIDE, "--role", "tide-implementer", "--task", task, "--endpoint", a2a.url], env);
  LOG(`step 4: facet run … --role tide-implementer --endpoint <a2a> (exit ${a2aRun.code})`);
  process.stdout.write(a2aRun.stdout);
  if (a2aRun.stderr) process.stdout.write(`stderr: ${a2aRun.stderr}`);
  if (a2aRun.code !== 0) throw new Error(`facet run (a2a) failed: ${a2aRun.stderr}`);
  if (!a2aRun.stdout.includes("路径  a2a")) throw new Error("the a2a path was not reported");
  if (!/\[run ok · path=a2a/.test(a2aRun.stdout)) throw new Error("the a2a dispatch did not settle as a2a");
  if (!a2aRun.stdout.includes(A2A_TEXT)) throw new Error("the a2a response text is missing");
  if (a2a.requests.length < 1) throw new Error("no message/send reached the A2A stub");
  const a2aBody = JSON.parse(a2a.requests[0].body);
  if (a2aBody.method !== "message/send") throw new Error(`the A2A call was not message/send (${a2aBody.method})`);
  if (!a2aBody.params?.message?.parts?.[0]?.text?.includes(task)) throw new Error("the A2A message did not carry the task text");
  LOG(`  A2A stub ← ${a2a.requests.length} message/send (task text carried verbatim)`);

  // Step 5 — endpoint WITHOUT a2a protocol stays local (no protocol shortcut).
  const mixed = await runCli(["run", "--pack", TIDE, "--role", "tide-dispatch", "--task", task, "--endpoint", a2a.url], env);
  LOG(`step 5: same endpoint, non-a2a role (exit ${mixed.code})`);
  if (mixed.code !== 0) throw new Error(`step 5 failed: ${mixed.stderr}`);
  if (!mixed.stdout.includes("路径  local")) throw new Error("a non-a2a role wrongly took the endpoint");
  if (a2a.requests.length !== 1) throw new Error("a non-a2a role reached the A2A stub");

  LOG("PASS — D8: chat --pack (persona+skills materialized & injected) and run --pack (local + a2a) work offline, no dashboard");
} catch (err) {
  LOG(`FAIL: ${err?.message || err}`);
  process.exitCode = 1;
} finally {
  await stub.close();
  await a2a.close();
  rmSync(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
}
