#!/usr/bin/env node
// ── Harness matrix verification rig (unify-harness-capability-domain, D6) ───
//
// One reproducible path for CI and local: a throwaway HOME, facet install
// (skills + native MCP config, using the wgk caller key), facet key provision
// (writes the sk- model key into the harness's LLM config), then a real
// headless turn that must call a facet MCP tool. The returned value is compared
// against an independent direct MCP read (双读数).
//
//   --probe                       binary availability per harness (no creds)
//   --run --pack <ref>            real turn per runnable harness
//   --gui --pack <ref>            GUI-only clients (cursor/zcode/workbuddy) through
//                                 the host's logged-in ego-browser: a session
//                                 preflight reads the real account the page shows
//                                 (no whoami), then the client's CLI entry runs the
//                                 same real turn. Host-local only — needs
//                                 `ego-browser` plus a logged-in GUI session.
//   --only <id,id>                restrict ids
//   env: FACET_CALLER_KEY (wgk-), FACET_MODEL_KEY (sk-), FACET_VERIFY_BASE
//
// A harness that cannot run is written with a named blocker; tiers are never
// raised by the probe and a blocked entry never pins the catalog (see
// scripts/test-harness-verification-pin.mjs).

import { spawn, spawnSync } from "node:child_process";
import { isEntrypoint } from "./lib/entrypoint.mjs";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { getHarness, installHarnessIds } from "../lib/harness-catalog.js";
import { startWireBridge, startChatProxy } from "../facet/cli/wire-bridge.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CLI = path.join(REPO_ROOT, "facet/cli/facet.js");
const REPORT = path.join(REPO_ROOT, "evidence", "harness-verification.json");

export const HEADLESS = {
  "claude-code": "claude",
  codex: "codex",
  "gemini-cli": "gemini",
  qwen: "qwen",
  opencode: "opencode",
  pi: "pi",
  openclaw: "openclaw",
  hermes: "hermes",
  qoder: "qodercli",
  cursor: "cursor-agent",
  trae: "trae",
  // GUI-only client with a CLI entry: @wormw/zcode-cli (official ZCode CLI mirror).
  zcode: "zcode",
};

// GUI-only clients run through the host's logged-in ego-browser session: the
// browser proves the real account is signed in, and the client's CLI entry (when
// present) runs the same real turn. A client with no installable entry records a
// named blocker instead of a config-only claim.
export const GUI_CLIENTS = {
  cursor: { url: "https://cursor.com/agents", pkg: "cursor-agent CLI (login via `cursor-agent login` or CURSOR_API_KEY)" },
  zcode: { url: "https://chat.z.ai/", pkg: "@wormw/zcode-cli (npm i -g @wormw/zcode-cli)" },
  workbuddy: { url: "https://www.codebuddy.ai/home", pkg: "@tencent-ai/codebuddy-code (GUI app no longer installed on this host)" },
};

// Server-scope allowlist so a headless turn may call the facet MCP tools.
const ALLOW = "mcp__fd-open-data-mcp";

export function turnArgs(id, prompt) {
  const model = process.env.FACET_KEY_MODEL || "deepseek-v4.1-flash";
  switch (id) {
    case "claude-code": return ["-p", `--allowedTools=${ALLOW}`, "--", prompt, "--output-format", "text"];
    case "codex": return ["exec", "--skip-git-repo-check", "--dangerously-bypass-approvals-and-sandbox", prompt];
    case "gemini-cli": return ["-p", prompt, "--approval-mode", "yolo"];
    case "qwen": return ["-p", prompt, "-y"];
    case "opencode": return ["run", "--dangerously-skip-permissions", prompt];
    case "pi": return ["--print", "--model", `facet/${model}`, prompt];
    case "openclaw": return ["agent", "--local", "--session-key", "harness-verify", "--message", prompt, "--model", `facet/${model}`];
    case "hermes": return ["-z", prompt, "--yolo"];
    case "qoder": return ["-p", prompt, "--permission-mode", "bypass_permissions", "--no-session-persistence"];
    case "cursor": return ["-p", "--force", "--approve-mcps", "--output-format", "text", "--model", process.env.FACET_CURSOR_MODEL || "auto", prompt];
    case "zcode": return ["-p", prompt, "--mode", "yolo", "--no-color"];
    case "trae": return [prompt];
    default: return null;
  }
}

const PROBE = { concept: "CPI_YOY", entityType: "country", entityId: 1, start: "2024-01-01", end: "2024-03-31", date: "2024-02-01" };
const PROMPT =
  `Call the fd-open-data-mcp tool read_series with concept_id="${PROBE.concept}", entity_type="${PROBE.entityType}", ` +
  `entity_id=${PROBE.entityId}, start="${PROBE.start}", end="${PROBE.end}". ` +
  `Print exactly one line: FACET_VERIFY_VALUE=<the value at date ${PROBE.date} with its unit> and nothing else.`;

const now = () => new Date().toISOString();
// Real-turn attempts per harness (ruling: two turns, each with a direct-read comparison).
const RUNS = Number(process.env.FACET_VERIFY_RUNS || 2);
const PROVIDER_ENV = ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "ANTHROPIC_MODEL",
  "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL",
  "ANTHROPIC_DEFAULT_FABLE_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL_NAME", "ANTHROPIC_DEFAULT_OPUS_MODEL_NAME",
  "ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME", "ANTHROPIC_DEFAULT_FABLE_MODEL_NAME",
  "OPENAI_API_KEY", "OPENAI_BASE_URL", "GEMINI_API_KEY", "GOOGLE_GEMINI_BASE_URL", "FACET_LLM_KEY"];

function onPath(bin) {
  const r = spawnSync(process.platform === "win32" ? "where" : "which", [bin], { encoding: "utf8" });
  return r.status === 0 && Boolean(String(r.stdout || "").trim());
}

export function storedCreds() {
  try {
    const doc = JSON.parse(readFileSync(path.join(homedir(), ".facet/credentials.json"), "utf8"));
    return { key: doc.key ?? null, registry: doc.registry ?? "https://mcp.finddatatech.cloud" };
  } catch {
    return { key: null, registry: "https://mcp.finddatatech.cloud" };
  }
}

function parseArgs(argv) {
  const out = { mode: "probe", only: null, pack: process.env.FACET_VERIFY_PACK || null, callerKey: process.env.FACET_CALLER_KEY || null, modelKey: process.env.FACET_MODEL_KEY || null, base: process.env.FACET_VERIFY_BASE || null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--run") out.mode = "run";
    else if (a === "--probe") out.mode = "probe";
    else if (a === "--gui") out.mode = "gui";
    else if (a === "--only") out.only = (argv[++i] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    else if (a === "--pack") out.pack = argv[++i];
    else if (a === "--caller-key") out.callerKey = argv[++i];
    else if (a === "--model-key") out.modelKey = argv[++i];
    else if (a === "--base") out.base = argv[++i];
  }
  return out;
}

function selectedIds(opts) {
  if (opts.mode === "gui" && !opts.only?.length) return Object.keys(GUI_CLIENTS);
  const ids = installHarnessIds();
  return opts.only?.length ? ids.filter((id) => opts.only.includes(id)) : ids;
}

export function probeEntry(id) {
  const rec = getHarness(id);
  const prev = rec?.verified ?? {};
  const bin = HEADLESS[id];
  if (!bin) {
    return { id, mode: "probe", install: prev.install ?? null, execute: prev.execute ?? null, available: false, blocker: prev.blocker || "GUI-only client: run through the logged-in ego-browser", checkedAt: now() };
  }
  const ok = onPath(bin);
  return { id, mode: "probe", install: prev.install ?? null, execute: prev.execute ?? null, available: ok, blocker: ok ? prev.blocker ?? null : `missing binary '${bin}'`, checkedAt: now() };
}

async function directRead({ key, registry }) {
  const url = `${registry.replace(/\/$/, "")}/fd-open-data-mcp/mcp`;
  const headers = { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${key}` };
  const parse = (text) => {
    for (const block of text.split("\n\n")) {
      for (const line of block.split("\n")) {
        if (line.startsWith("data: ")) { try { return JSON.parse(line.slice(6)); } catch { /* scan */ } }
      }
    }
    return null;
  };
  const call = async (payload, sid) => {
    const res = await fetch(url, { method: "POST", headers: { ...headers, ...(sid ? { "mcp-session-id": sid } : {}) }, body: JSON.stringify(payload) });
    return { res, msg: parse(await res.text()) };
  };
  const init = await call({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "harness-verify", version: "0" } } });
  const sid = init.res.headers.get("mcp-session-id");
  await call({ jsonrpc: "2.0", method: "notifications/initialized" }, sid);
  const read = await call({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "read_series", arguments: { concept_id: PROBE.concept, entity_type: PROBE.entityType, entity_id: PROBE.entityId, start: PROBE.start, end: PROBE.end } } }, sid);
  const text = read.msg?.result?.content?.[0]?.text;
  if (!text) return null;
  return JSON.parse(text).points?.find((p) => p.date === PROBE.date)?.value ?? null;
}

function blocked(id, rec, reason) {
  return { id, mode: "run", install: "none", execute: rec?.execute ? null : null, blocker: reason, checkedAt: now() };
}

async function runOne(id, opts) {
  const rec = getHarness(id);
  const bin = HEADLESS[id];
  const args = turnArgs(id, PROMPT);
  if (!bin || !args) return { id, mode: "run", install: "none", execute: null, blocker: "GUI-only client: no headless entry", checkedAt: now() };
  if (!onPath(bin)) return blocked(id, rec, `missing binary '${bin}'`);
  if (!opts.pack) return blocked(id, rec, "--pack is required for --run");

  const stored = storedCreds();
  const key = opts.callerKey || stored.key;
  const registry = stored.registry;
  if (!key) return blocked(id, rec, "no caller key (pass --caller-key or set FACET_CALLER_KEY)");

  // Cursor auth lives in the macOS keychain, so a temp HOME cannot see it;
  // run cursor against the real HOME and never delete it.
  const isolated = id !== "cursor";
  const home = isolated ? mkdtempSync(path.join(tmpdir(), `facet-verify-${id}-`)) : homedir();
  const runDir = home;
  if (isolated) {
    mkdirSync(path.join(home, ".facet"), { recursive: true });
    writeFileSync(path.join(home, ".facet/credentials.json"), JSON.stringify({ key, registry, verifiedAt: now() }), { mode: 0o600 });
  }
  if (id === "qoder") {
    // qodercli's login state is machine-bound in ~/.qoder/.auth/user; copy it
    // into the isolated root so the turn runs without a fresh browser login.
    try {
      const { mkdirSync, copyFileSync, chmodSync } = await import("node:fs");
      const src = path.join(homedir(), ".qoder", ".auth", "user");
      const dst = path.join(home, ".qoder", ".auth", "user");
      mkdirSync(path.dirname(dst), { recursive: true });
      copyFileSync(src, dst);
      chmodSync(dst, 0o600);
    } catch { /* no local qoder login; the turn will report the auth blocker */ }
  }
  const env = { ...process.env, HOME: home };
  // Per-harness config roots that do not derive from HOME.
  mkdirSync(path.join(home, ".qoder"), { recursive: true });
  env.FACET_QODER_SCOPE = "user";
  env.QODER_CONFIG_DIR = path.join(home, ".qoder");
  env.QODER_CLI_HOME = home;
  env.PI_CODING_AGENT_DIR = path.join(home, ".pi", "agent");
  env.OPENCLAW_CONFIG_PATH = path.join(home, ".openclaw", "openclaw.json");
  env.OPENCLAW_STATE_DIR = path.join(home, ".openclaw");
  let bridge = null;
  let proxy = null;
  for (const k of PROVIDER_ENV) delete env[k];
  try {
    const install = spawnSync(process.execPath, [CLI, "install", opts.pack, "--target", id, "--write-mcp", ...(opts.base ? ["--base", opts.base] : [])], { encoding: "utf8", env, cwd: home });
    if (install.status !== 0) return blocked(id, rec, `install failed: ${(install.stderr || install.stdout || "").slice(0, 240)}`);

    if (id === "cursor") {
      const ck = process.env.CURSOR_API_KEY || process.env.GROK_BUILD_API_KEY;
      if (ck) env.CURSOR_API_KEY = ck;
      else {
        const st = spawnSync("cursor-agent", ["status"], { encoding: "utf8", env });
        if (st.status !== 0 || !/Logged in/i.test(`${st.stdout}${st.stderr}`)) {
          return blocked(id, rec, "Cursor agent CLI is not logged in (run `cursor-agent login` or set CURSOR_API_KEY / GROK_BUILD_API_KEY)");
        }
      }
    }

    if (opts.modelKey) {
      // Provision writes the LLM config BEFORE its own verification round.
      // Its round can fail for reasons unrelated to the config (e.g. a wire
      // dialect the provider does not speak); the rig's own MCP turn below is
      // the authoritative check, so a non-zero exit is noted, not fatal.
      spawnSync(process.execPath, [CLI, "key", "provision", "--target", id, "--key", opts.modelKey], { encoding: "utf8", env, timeout: 120_000 });
    } else {
      return blocked(id, rec, "no model key (pass --model-key or set FACET_MODEL_KEY)");
    }

    // Each harness's REAL read locations (provision's design D3): some read the
    // key from env, not only the written file. Mirror what verifyHarnessRound
    // supplies so the rig tests the same consumption path.
    let router = "https://router.finddatatech.cloud";
    try { router = JSON.parse(readFileSync(path.join(home, ".facet/llm-key.json"), "utf8")).router || router; } catch { /* default */ }
    const model = process.env.FACET_KEY_MODEL || "deepseek-v4.1-flash";
    // Provision writes the per-target LLM config from FACET_KEY_MODEL; export it
    // into the provision process so the pinned model matches this rig run.
    env.FACET_KEY_MODEL = model;
    if (id === "pi" || id === "openclaw" || id === "qoder") {
      // These speak OpenAI chat; the router edge rejects shell-tool wording, so
      // route them through the sanitizing pass-through.
      proxy = await startChatProxy({ apiKey: opts.modelKey, router });
      try {
        const { readFileSync, writeFileSync } = await import("node:fs");
        if (id === "pi") {
          const f = path.join(home, ".pi", "agent", "models.json");
          const d = JSON.parse(readFileSync(f, "utf8"));
          d.providers = { ...(d.providers ?? {}), facet: { ...(d.providers?.facet ?? {}), baseUrl: `${proxy.url}/v1` } };
          writeFileSync(f, JSON.stringify(d, null, 2));
        } else if (id === "qoder") {
          const f = path.join(home, ".qoder", "settings.json");
          const d = JSON.parse(readFileSync(f, "utf8"));
          d.providers = d.providers ?? {};
          d.providers.facet = { ...(d.providers.facet ?? {}), baseUrl: `${proxy.url}/v1` };
          writeFileSync(f, JSON.stringify(d, null, 2));
        } else {
          const f = path.join(home, ".openclaw", "openclaw.json");
          const d = JSON.parse(readFileSync(f, "utf8"));
          d.models = d.models ?? {}; d.models.providers = d.models.providers ?? {};
          d.models.providers.facet = { ...(d.models.providers.facet ?? {}), baseUrl: `${proxy.url}/v1` };
          d.agents = d.agents ?? {};
          d.agents.defaults = { ...(d.agents.defaults ?? {}), model: `facet/${model}` };
          // Newer openclaw runs a memory-search plugin that defaults to OpenAI
          // embeddings and demands OPENAI_API_KEY; disable it for the probe.
          d.agents.defaults.memorySearch = { ...(d.agents.defaults.memorySearch ?? {}), enabled: false };
          writeFileSync(f, JSON.stringify(d, null, 2));
        }
      } catch { /* config absent; env still applies */ }
    }

    if (id === "zcode") {
      // zcode's OpenAI-chat default reaches the router through /v1/responses,
      // whose SSE stream stalls; its Anthropic-messages dialect works directly.
      // install wrote mcp.servers but not features.mcp, so enable it here.
      try {
        const f = path.join(home, ".zcode", "cli", "config.json");
        const d = JSON.parse(readFileSync(f, "utf8"));
        d.features = { ...(d.features ?? {}), mcp: true };
        writeFileSync(f, JSON.stringify(d, null, 2) + "\n");
      } catch { /* install wrote no config; the turn will report it */ }
      const cfgPath = path.join(home, ".zcode", "v2", "provider_config.json");
      mkdirSync(path.dirname(cfgPath), { recursive: true });
      writeFileSync(cfgPath, JSON.stringify({
        schemaVersion: 1,
        config: {
          providerConfigRules: { providerRules: [{ providerId: "facet", providerName: "Facet", config: {
            group: "standard-personal",
            access: { type: "api-key", apiKey: opts.modelKey },
            api: { type: "anthropic-messages", baseUrl: router },
            personalModelIds: [model],
          } }] },
          modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] },
          defaultModelSelection: { providerId: "facet", modelId: model },
        },
      }, null, 2) + "\n", { mode: 0o600 });
      env.ZCODE_DATA_BASE_DIR = home;
      env.ZCODE_AUTO_UPDATE_ENABLED = "0";
      env.ZCODE_PERSONAL_PROVIDER_CONFIG_FILE = cfgPath;
    }

    if (id === "gemini-cli") {
      // facet built-in wire bridge: expose the working OpenAI router in Gemini
      // generateContent form, so one sk- key drives Gemini CLI with no login.
      bridge = await startWireBridge({ apiKey: opts.modelKey, router, model });
      // gemini-cli prefers its settings.json baseUrl over the env var once the
      // settings are valid, so point the file itself at the bridge.
      try {
        const { readFileSync, writeFileSync, mkdirSync } = await import("node:fs");
        const cfgPath = path.join(home, ".gemini", "settings.json");
        const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
        cfg.baseUrl = bridge.url;
        cfg.apiKey = opts.modelKey;
        cfg.model = { ...(cfg.model && typeof cfg.model === "object" ? cfg.model : {}), name: model };
        cfg.security = { ...(cfg.security ?? {}), auth: { ...(cfg.security?.auth ?? {}), selectedType: "gemini-api-key" } };
        mkdirSync(path.dirname(cfgPath), { recursive: true });
        writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
      } catch { /* install wrote no settings; env still applies */ }
      env.GEMINI_API_KEY = opts.modelKey;
      env.GOOGLE_GEMINI_BASE_URL = bridge.url;
      env.GEMINI_MODEL = model;
      env.GEMINI_CLI_TRUST_WORKSPACE = "true";
    } else if (id === "codex") {
      env.OPENAI_API_KEY = opts.modelKey;
    }

    // The wire bridge listens in THIS process for dialect adapters (gemini);
    // spawnSync would freeze the event loop and the bridge could never answer.
    // Two attempts per harness (FACET_VERIFY_RUNS, default 2): each turn is
    // compared against an independent direct MCP read (双读数). The model and
    // router endpoint actually used ride the entry; an upstream 5xx is tagged
    // BLOCKED_UPSTREAM with timestamp / HTTP status / attempt count instead of
    // being mistaken for an adapter defect.
    const attempts = [];
    let upstreamAll = true;
    let markerSeen = false;
    for (let n = 1; n <= RUNS; n++) {
      const t0 = Date.now();
      const startedAt = now();
      const turn = await new Promise((resolve) => {
        const child = spawn(bin, args, { cwd: runDir, env, stdio: ["ignore", "pipe", "pipe"] });
        let stdout = "", stderr = "";
        child.stdout.on("data", (d) => { stdout += d; });
        child.stderr.on("data", (d) => { stderr += d; });
        const timer = setTimeout(() => child.kill("SIGKILL"), 240_000);
        child.on("error", (error) => { clearTimeout(timer); resolve({ status: null, stdout, stderr, error }); });
        child.on("close", (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
      });
      const text = `${turn.stdout ?? ""}\n${turn.stderr ?? ""}`;
      if (process.env.VERIFY_DEBUG) { const { writeFileSync } = await import("node:fs"); writeFileSync(`/tmp/verify-turn-${id}-${n}.log`, `${text}\n---EXIT ${turn.status}---\n`); }
      const m = text.match(/FACET_VERIFY_VALUE=(?!<)(\S+)/);
      const httpStatus = Number(/status:\s*(\d{3})/.exec(text)?.[1])
        || Number(/API Error:\s*(\d{3})/.exec(text)?.[1])
        || (/502/.test(text) ? 502 : null);
      const upstream = /502|503|504|upstream_error|Upstream service temporarily unavailable|Bad Gateway/i.test(text);
      let direct = null, match = false;
      if (m) {
        markerSeen = true;
        direct = await directRead({ key, registry });
        match = direct != null && m[1].replace(/%$/, "") === String(direct);
      }
      if (!upstream) upstreamAll = false;
      attempts.push({ run: n, startedAt, durationMs: Date.now() - t0, exit: turn.status, marker: m?.[1] ?? null, direct, match, httpStatus, upstream, tail: text.trim().slice(-300) });
      if (match) break; // a passing run settles the tier; earlier attempts stay recorded
    }
    const passed = attempts.some((a) => a.match);
    const summary = attempts.map((a) => `run${a.run}: marker=${a.marker ?? "-"} direct=${a.direct ?? "-"} match=${a.match} http=${a.httpStatus ?? "-"} upstream=${a.upstream}`).join("; ");
    const statuses = [...new Set(attempts.map((a) => a.httpStatus).filter(Boolean))].join(",") || "-";
    if (!passed) {
      const kind = upstreamAll ? "BLOCKED_UPSTREAM" : "BLOCKED_TURN";
      return {
        id, mode: "run",
        install: markerSeen ? "config-only" : "none",
        execute: null,
        blocker: `${kind}: ${summary} (model=${model} endpoint=${router} attempts=${RUNS} http=${statuses} at=${now()})`,
        attempts, model, endpoint: router, checkedAt: now(),
      };
    }
    return {
      id, mode: "run",
      install: "full",
      execute: rec?.execute ? "full" : null,
      blocker: null,
      evidence: `${summary} (${PROBE.concept} @ ${PROBE.date}; model=${model} endpoint=${router})`,
      attempts, model, endpoint: router, checkedAt: now(),
    };
  } finally {
    if (bridge) await bridge.close();
    if (proxy) await proxy.close();
    if (isolated) rmSync(home, { recursive: true, force: true });
  }
}

// Read the real, logged-in ego-browser session for a GUI client's web surface.
// This is the "real identity" preflight: it prints what the page shows, no whoami.
function egoSession(url) {
  const code = `const t=await taskSpace("harness gui session");const p=t.page("p1");` +
    `await p.goto(${JSON.stringify(url)},{waitUntil:"domcontentloaded",timeout:25000});` +
    `await p.waitForTimeout(3000);` +
    `const info=await p.evaluate(()=>({url:location.href,title:document.title,text:(document.body?.innerText||"").replace(/\\s+/g," ").slice(0,300)}));` +
    `console.log("EGO_JSON="+JSON.stringify(info));await t.finish({keep:[]});`;
  const r = spawnSync("ego-browser", ["nodejs", "-e", code], { encoding: "utf8", timeout: 90_000 });
  const text = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
  if (r.error || r.status !== 0 || !/EGO_JSON=/.test(text)) {
    return { url, blocker: `ego-browser session unavailable: ${text.trim().slice(-200) || r.error?.message || "not installed"}` };
  }
  const line = text.split("\n").find((l) => l.startsWith("EGO_JSON="));
  try { return JSON.parse(line.slice("EGO_JSON=".length)); } catch { return { url, blocker: "ego-browser returned unparsable session JSON" }; }
}

async function guiRun(id, opts) {
  const gui = GUI_CLIENTS[id];
  if (!gui) return probeEntry(id);
  const ego = egoSession(gui.url);
  const entry = await runOne(id, opts);
  entry.mode = "gui";
  entry.ego = ego.blocker ? { url: ego.url, blocker: ego.blocker } : { url: ego.url, title: ego.title, text: ego.text };
  if (!entry.blocker) {
    entry.evidence = `${entry.evidence ?? ""}; ego-session ${ego.title ?? ego.url}${ego.text ? ` ("${ego.text.slice(0, 48)}…")` : ""}`;
  } else if (!ego.blocker) {
    entry.evidence = `${entry.evidence ? `${entry.evidence}; ` : ""}ego-session ${ego.title ?? ego.url}`;
  }
  if (entry.blocker && id === "workbuddy") {
    entry.blocker = `WorkBuddy GUI app not installed on this host; the CodeBuddy CLI entry (@tencent-ai/codebuddy-code) is rejected by the router edge WAF (SafeLine 403). ego session: ${ego.title ?? gui.url} — verify in the installed GUI after signing in`;
  }
  return entry;
}

function writeReport(entries) {
  mkdirSync(path.dirname(REPORT), { recursive: true });
  writeFileSync(REPORT, JSON.stringify({ schema: "harness-verification/v1", generatedAt: now(), entries }, null, 2) + "\n", "utf8");
  return REPORT;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const entries = [];
  for (const id of selectedIds(opts)) {
    const entry = opts.mode === "run" ? await runOne(id, opts)
      : opts.mode === "gui" ? await guiRun(id, opts)
      : probeEntry(id);
    entries.push(entry);
    console.log(`[harness-verify] ${id.padEnd(14)} install=${entry.install ?? "-"} execute=${entry.execute ?? "-"}${entry.blocker ? `  blocker: ${entry.blocker}` : ""}`);
  }
  console.log(`[harness-verify] wrote ${writeReport(entries)}`);
}

if (isEntrypoint(import.meta.url)) {
  main().catch((err) => { console.error("[harness-verify]", err); process.exit(1); });
}
