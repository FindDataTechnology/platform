// ── Facet Core tool face: harness-agnostic verbs over the same core ──────────
//
// The dashboard is a projection; harnesses (Claude, Codex, Doubao via ACP,
// plain shells) must be able to read AND write the core without it. This module
// owns ONE registry shared by both transports:
//   · CLI:  facet core call <tool> --args '<json>'   (Bash fallback)
//   · MCP:  facet core mcp (stdio, registered in the harness config)
//
// Every tool returns the same envelope:
//   { schema: "facet-core-tool-result/1", ok: true,  tool, data }
//   { schema: "facet-core-tool-result/1", ok: false, tool, error: {code,message,details?} }
//
// Implementation is deliberately thin: existing CLI families (work / msg / goal /
// narrative / attention / collab-memory / packs / tide) stay the single source
// of truth and are invoked through the same bundled CLI entry. Steward overview
// is called in-process because it is a pure read function shared with the board.

import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildStewardDutyOverview, dutyReportDir } from "../../lib/steward-duty-overview.js";
import { agentMessagePgUrl } from "../../lib/agent-message-store.js";
import { defaultPacksDir } from "./capability-commands.mjs";

export const CORE_RESULT_SCHEMA = "facet-core-tool-result/1";
export const CORE_TIMEOUT_ENV = "FACET_CORE_TOOL_TIMEOUT_MS";
export const DEFAULT_CORE_TIMEOUT_MS = 120_000;

const S = (description, extra = {}) => ({ type: "string", description, ...extra });
const I = (description, extra = {}) => ({ type: "integer", description, ...extra });
const B = (description) => ({ type: "boolean", description });

function obj(properties = {}, required = []) {
  return { type: "object", properties, required, additionalProperties: false };
}

function argError(message, details = null) {
  const err = new Error(message);
  err.code = "INVALID_ARGUMENTS";
  if (details) err.details = details;
  return err;
}

function checkObject(args) {
  if (args === undefined || args === null) return {};
  if (typeof args !== "object" || Array.isArray(args)) throw argError("arguments must be a JSON object");
  return args;
}

function trimmedString(value) {
  return typeof value === "string" ? value.trim() : "";
}

function rejectUnknown(args, allowed) {
  const unknown = Object.keys(args).filter((k) => !allowed.includes(k));
  if (unknown.length) throw argError(`unknown argument(s): ${unknown.join(", ")}`, { unknown });
}

function strArg(args, key, { required = false, max = 4000, pattern = null, empty = false } = {}) {
  const raw = args[key];
  if (raw === undefined || raw === null) {
    if (required) throw argError(`${key} is required`);
    return null;
  }
  if (typeof raw !== "string") throw argError(`${key} must be a string`);
  const value = empty ? raw : raw.trim();
  if (!empty && !value) {
    if (required) throw argError(`${key} must not be empty`);
    return null;
  }
  if (value.includes("\0")) throw argError(`${key} must not contain NUL`);
  if (value.length > max) throw argError(`${key} is too long (max ${max})`);
  if (pattern && !pattern.test(value)) throw argError(`${key} is invalid`);
  return value;
}

function idArg(args, key) {
  const value = strArg(args, key, { required: true, max: 240 });
  if (value.startsWith("-")) throw argError(`${key} must not start with '-'`);
  return value;
}

function intArg(args, key, { min = 0, max = 1_000_000_000, required = false } = {}) {
  const raw = args[key];
  if (raw === undefined || raw === null) {
    if (required) throw argError(`${key} is required`);
    return null;
  }
  if (typeof raw !== "number" || !Number.isInteger(raw)) throw argError(`${key} must be an integer`);
  if (raw < min || raw > max) throw argError(`${key} must be between ${min} and ${max}`);
  return raw;
}

function boolArg(args, key) {
  const raw = args[key];
  if (raw === undefined || raw === null) return false;
  if (typeof raw !== "boolean") throw argError(`${key} must be a boolean`);
  return raw;
}

function enumArg(args, key, values, { required = false } = {}) {
  const value = strArg(args, key, { required, max: 80 });
  if (value === null) return null;
  if (!values.includes(value)) throw argError(`${key} must be one of: ${values.join(", ")}`);
  return value;
}

function pushFlag(argv, flag, value) {
  if (value !== null && value !== undefined && value !== false) argv.push(flag, String(value));
}

function pushBool(argv, flag, value) {
  if (value === true) argv.push(flag);
}

const WORK_COMMON_PROPS = {
  space: S("Work space name (defaults to FACET_WORK_SPACE or local)."),
  store: S("Shared work store URL / database (defaults to FACET_WORK_STORE_URL)."),
  root: S("Facet root directory (defaults to FACET_ROOT or ~/.facet)."),
  holder: S("Holder identity recorded in the work ledger."),
  node: S("Fleet node id to act as."),
  cwd: S("Working directory for resolving project paths."),
  capabilities: { type: "array", items: { type: "string" }, description: "Capabilities this node advertises." },
  now: S("Clock override (ISO string or epoch ms)."),
};

function workCommonArgs(args, argv) {
  pushFlag(argv, "--space", strArg(args, "space", { max: 120 }));
  pushFlag(argv, "--store", strArg(args, "store", { max: 2000 }));
  pushFlag(argv, "--root", strArg(args, "root", { max: 1000 }));
  pushFlag(argv, "--holder", strArg(args, "holder", { max: 240 }));
  pushFlag(argv, "--node", strArg(args, "node", { max: 240 }));
  pushFlag(argv, "--cwd", strArg(args, "cwd", { max: 1000 }));
  pushFlag(argv, "--now", strArg(args, "now", { max: 80 }));
  if (args.capabilities !== undefined) {
    if (!Array.isArray(args.capabilities) || args.capabilities.some((c) => typeof c !== "string" || !c.trim())) {
      throw argError("capabilities must be an array of non-empty strings");
    }
    if (args.capabilities.length) argv.push("--capabilities", args.capabilities.join(","));
  }
}

function tryParseJson(text) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) return null;
  try { return JSON.parse(trimmed); } catch { /* try lines below */ }
  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i];
    if (!(line.startsWith("{") || line.startsWith("["))) continue;
    try { return JSON.parse(line); } catch { /* keep scanning */ }
  }
  // Pretty-printed object followed by trailing prose: take the largest
  // brace-span from the first '{' to the last '}' and try once.
  const first = trimmed.indexOf("{");
  const last = trimmed.lastIndexOf("}");
  if (first >= 0 && last > first) {
    try { return JSON.parse(trimmed.slice(first, last + 1)); } catch { /* ignore */ }
  }
  return null;
}

function cliErrorFrom({ code, stdout, stderr, timedOut, timeoutMs, argv }) {
  const parsed = tryParseJson(stderr) ?? tryParseJson(stdout);
  let errObj = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed.error : null;
  if (errObj && typeof errObj === "string") errObj = { message: errObj };
  if (errObj && typeof errObj === "object") {
    return {
      code: String(errObj.code || "CLI_FAILED"),
      message: String(errObj.message || "CLI command failed"),
      details: {
        exitCode: code,
        command: ["facet", ...argv].slice(0, 6).join(" "),
        ...(errObj.details ? { errorDetails: errObj.details } : {}),
        ...(timedOut ? { timedOut: true, timeoutMs } : {}),
      },
    };
  }
  if (timedOut) {
    return {
      code: "TIMEOUT",
      message: `facet CLI command timed out after ${timeoutMs}ms`,
      details: { timeoutMs, command: ["facet", ...argv].slice(0, 6).join(" ") },
    };
  }
  const raw = String(stderr || stdout || "").trim();
  const message = raw.split(/\r?\n/).filter(Boolean).slice(-3).join(" | ").slice(0, 500);
  return {
    code: "CLI_FAILED",
    message: message || `facet CLI exited with code ${code}`,
    details: { exitCode: code, command: ["facet", ...argv].slice(0, 6).join(" ") },
  };
}

/** Run the current facet CLI entry with argv (never a shell). */
export function runFacetCli(argv, ctx = {}) {
  const cliPath = ctx.cliPath;
  if (!cliPath) return Promise.resolve({ ok: false, error: { code: "CORE_CLI_MISSING", message: "facet CLI entry path is not configured" } });
  const env = { ...process.env, ...(ctx.env ?? {}) };
  for (const key of Array.isArray(ctx.unsetEnv) ? ctx.unsetEnv : []) delete env[key];
  const timeoutMs = Number(ctx.timeoutMs ?? env[CORE_TIMEOUT_ENV] ?? DEFAULT_CORE_TIMEOUT_MS);
  const effectiveTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.floor(timeoutMs) : DEFAULT_CORE_TIMEOUT_MS;
  return new Promise((resolve) => {
    execFile(process.execPath, [cliPath, ...argv], {
      cwd: ctx.cwd || process.cwd(),
      env,
      encoding: "utf8",
      timeout: effectiveTimeout,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
    }, (err, stdout, stderr) => {
      const timedOut = Boolean(err && (err.killed || err.signal === "SIGTERM") && /ETIMEDOUT|SIGTERM/.test(String(err.code ?? "") + String(err.signal ?? "")));
      const exitCode = err ? (Number.isInteger(err.code) ? err.code : 1) : 0;
      if (err) {
        resolve({
          ok: false,
          error: cliErrorFrom({ code: exitCode, stdout, stderr, timedOut, timeoutMs: effectiveTimeout, argv }),
        });
        return;
      }
      const parsed = tryParseJson(stdout);
      if (parsed === null) {
        resolve({
          ok: false,
          error: {
            code: "UNPARSEABLE_OUTPUT",
            message: "facet CLI returned non-JSON output",
            details: {
              command: ["facet", ...argv].slice(0, 6).join(" "),
              stdout: String(stdout || "").slice(0, 1200),
              stderr: String(stderr || "").slice(0, 600),
            },
          },
        });
        return;
      }
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed.ok === false) {
        const e = parsed.error;
        resolve({
          ok: false,
          error: typeof e === "string"
            ? { code: "CLI_FAILED", message: e }
            : { code: String(e?.code || "CLI_FAILED"), message: String(e?.message || "facet CLI reported failure"), ...(e?.details ? { details: e.details } : {}) },
        });
        return;
      }
      resolve({ ok: true, data: parsed });
    });
  });
}

function cliTool({ name, title, description, inputSchema, readOnly = true, argv }) {
  return {
    name,
    title,
    description,
    inputSchema,
    annotations: {
      readOnlyHint: readOnly,
      destructiveHint: false,
      idempotentHint: readOnly,
      openWorldHint: false,
    },
    async run(args, ctx = {}) {
      const clean = checkObject(args);
      rejectUnknown(clean, Object.keys(inputSchema.properties || {}));
      const callArgs = argv(clean);
      const invoke = ctx.cliRunner ?? runFacetCli;
      return invoke(callArgs, ctx);
    },
  };
}

// ── Write tools: confirm + idempotency + audit receipt ─────────────────────────
// State-changing Core tools share one wrapper:
//   · confirm:true is mandatory (dryRun:true gives a no-write preview instead);
//   · every executed write appends a local audit line (0600) and returns a receipt;
//   · the same idempotencyKey with the same args replays the cached result without
//     calling the CLI again; a different payload under the same key is refused;
//   · without an explicit key, an automatic 10-minute retry key keeps rapid
//     duplicate calls idempotent while still allowing the same action later.
// The derived CLI families remain the single source of truth for semantics.
const WRITE_COMMON_PROPS = {
  confirm: B("Must be true to execute this state-changing write. Ask the user to confirm the target/action first; dryRun:true previews without writing."),
  dryRun: B("Preview validation and the CLI argv without writing or recording a receipt."),
  idempotencyKey: S("Optional retry key (max 200 chars). Replaying the same key + args returns the cached receipt; reusing a key with different args is refused."),
};
const WRITE_AUTO_IDEMPOTENCY_MS = 10 * 60 * 1000;
const WRITE_RECEIPT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value === undefined ? null : value);
}

function sha256(text) {
  return createHash("sha256").update(String(text)).digest("hex");
}

function coreReceiptPaths(home) {
  const dir = path.join(home || os.homedir(), ".facet", "core");
  return { dir, auditPath: path.join(dir, "audit.jsonl"), receiptsPath: path.join(dir, "receipts.json") };
}

function readReceiptIndex(file) {
  try {
    const doc = JSON.parse(fs.readFileSync(file, "utf8"));
    const receipts = doc?.receipts && typeof doc.receipts === "object" && !Array.isArray(doc.receipts) ? doc.receipts : {};
    const out = {};
    const now = Date.now();
    for (const [key, row] of Object.entries(receipts)) {
      if (!row || typeof row !== "object") continue;
      const at = Date.parse(row.at ?? "");
      if (Number.isFinite(at) && now - at > WRITE_RECEIPT_RETENTION_MS) continue;
      out[key] = row;
    }
    return out;
  } catch {
    return {};
  }
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", { encoding: "utf8", mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

function appendAuditLine(file, row) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(row) + "\n", { encoding: "utf8", mode: 0o600 });
    try { fs.chmodSync(file, 0o600); } catch { /* best-effort */ }
  } catch { /* audit failure must not mask the write result; receipt still returned */ }
}

function writeTool({ name, title, description, inputSchema, action, targetId, buildArgv, destructive = false }) {
  return {
    name,
    title,
    description,
    inputSchema,
    annotations: {
      readOnlyHint: false,
      destructiveHint: destructive,
      idempotentHint: true,
      openWorldHint: false,
    },
    async run(args, ctx = {}) {
      const clean = checkObject(args);
      rejectUnknown(clean, Object.keys(inputSchema.properties || {}));
      const confirm = boolArg(clean, "confirm");
      const dryRun = boolArg(clean, "dryRun");
      const idempotencyKey = strArg(clean, "idempotencyKey", { max: 200 });
      const act = action(clean);
      const tid = targetId(clean);
      const argv = buildArgv(clean, act);
      if (dryRun) {
        return {
          ok: true,
          data: {
            schema: "facet-core-write-preview/1",
            tool: name,
            action: act,
            targetId: tid,
            argvPreview: ["facet", ...argv],
            writes: true,
            confirmationRequired: true,
          },
        };
      }
      if (confirm !== true) {
        return {
          ok: false,
          error: {
            code: "CONFIRMATION_REQUIRED",
            message: `${name} changes shared state (${act} on '${tid}'). Confirm with the user first, then retry with confirm:true.`,
            details: { tool: name, action: act, targetId: tid },
          },
        };
      }
      const home = ctx.home ?? os.homedir();
      const paths = coreReceiptPaths(home);
      const mutationArgs = { ...clean };
      delete mutationArgs.confirm;
      delete mutationArgs.dryRun;
      delete mutationArgs.idempotencyKey;
      const argsDigest = sha256(stableStringify(mutationArgs));
      const explicitKey = idempotencyKey || null;
      const storeKey = explicitKey || `auto:${sha256(stableStringify({ tool: name, action: act, targetId: tid, argsDigest }))}`;
      const index = readReceiptIndex(paths.receiptsPath);
      const prior = index[storeKey];
      if (prior && prior.tool === name && prior.argsDigest === argsDigest && prior.result && prior.receipt) {
        const ageMs = Date.now() - Date.parse(prior.at ?? "");
        const fresh = explicitKey ? true : Number.isFinite(ageMs) && ageMs < WRITE_AUTO_IDEMPOTENCY_MS;
        if (fresh) {
          const replayReceipt = { ...prior.receipt, idempotent: true, originalReceiptId: prior.receipt.id };
          appendAuditLine(paths.auditPath, {
            schema: "facet-core-audit/1",
            ...replayReceipt,
            ok: true,
            idempotent: true,
            replayAt: new Date().toISOString(),
          });
          return {
            ok: true,
            data: {
              schema: "facet-core-write-result/1",
              action: act,
              targetId: tid,
              result: prior.result,
              receipt: replayReceipt,
            },
          };
        }
      }
      if (prior && explicitKey && (prior.tool !== name || prior.argsDigest !== argsDigest)) {
        return {
          ok: false,
          error: {
            code: "IDEMPOTENCY_KEY_CONFLICT",
            message: `idempotencyKey '${explicitKey}' was already used for a different Core write`,
            details: {
              tool: prior.tool,
              action: prior.receipt?.action ?? null,
              targetId: prior.receipt?.targetId ?? null,
            },
          },
        };
      }
      const invoke = ctx.cliRunner ?? runFacetCli;
      let res;
      try {
        res = await invoke(argv, ctx);
      } catch (err) {
        res = { ok: false, error: { code: "CORE_WRITE_FAILED", message: String(err?.message ?? err) } };
      }
      const at = new Date().toISOString();
      const receipt = {
        id: `fcr_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
        at,
        tool: name,
        action: act,
        targetId: tid,
        ...(explicitKey ? { idempotencyKey: explicitKey } : {}),
        argsDigest,
        confirmed: true,
      };
      if (!res || res.ok !== true) {
        const error = res?.error && typeof res.error === "object"
          ? res.error
          : { code: "CORE_WRITE_FAILED", message: "Core write CLI failed" };
        const failReceipt = { ...receipt, ok: false, errorCode: error.code ?? "CORE_WRITE_FAILED" };
        appendAuditLine(paths.auditPath, { schema: "facet-core-audit/1", ...failReceipt });
        return {
          ok: false,
          error: {
            code: error.code ?? "CORE_WRITE_FAILED",
            message: error.message ?? "Core write CLI failed",
            details: { ...(error.details && typeof error.details === "object" ? error.details : {}), receipt: failReceipt },
          },
        };
      }
      const resultData = res.data;
      index[storeKey] = { tool: name, argsDigest, at, result: resultData, receipt };
      try {
        writeJsonAtomic(paths.receiptsPath, { schema: "facet-core-receipts/1", receipts: index });
      } catch { /* idempotency cache is best-effort; the write itself succeeded */ }
      appendAuditLine(paths.auditPath, { schema: "facet-core-audit/1", ...receipt, ok: true });
      return {
        ok: true,
        data: {
          schema: "facet-core-write-result/1",
          action: act,
          targetId: tid,
          result: resultData,
          receipt: { ...receipt, ok: true },
        },
      };
    },
  };
}

// ── Tool registry ─────────────────────────────────────────────────────────────

export const CORE_TOOLS = [
  {
    name: "facet_core_status",
    title: "Facet Core status",
    description: "Check that Facet Core is reachable from this harness and report where its data/work/message stores live. Start here when you cannot see the Facet dashboard.",
    inputSchema: obj(),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async run(args, ctx = {}) {
      const clean = checkObject(args);
      rejectUnknown(clean, []);
      try {
        const data = coreStatus(clean, ctx);
        return { ok: true, data };
      } catch (err) {
        return { ok: false, error: { code: err?.code || "STATUS_FAILED", message: String(err?.message ?? err) } };
      }
    },
  },

  {
    name: "facet_core_steward_overview",
    title: "Steward duty overview",
    description: "Read the facet-steward-team duty overview (latest duty reports, open escalations, the 30-minute tide-watch work card) without opening the dashboard. Read-only.",
    inputSchema: obj({
      recentLimit: I("How many recent duty reports to include (1-50, default 12).", { minimum: 1, maximum: 50 }),
    }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async run(args, ctx = {}) {
      const clean = checkObject(args);
      rejectUnknown(clean, ["recentLimit"]);
      const recentLimit = intArg(clean, "recentLimit", { min: 1, max: 50 });
      const env = ctx.env ?? process.env;
      const home = ctx.home ?? os.homedir();
      const data = buildStewardDutyOverview({ env, home, ...(recentLimit ? { recentLimit } : {}) });
      return { ok: true, data };
    },
  },

  cliTool({
    name: "facet_core_packs_list",
    title: "List installed packs",
    description: "List Facet packs installed for a harness (reads the local applied ledger; offline).",
    inputSchema: obj({
      target: S("Harness target, e.g. claude-code, cursor, codex, doubao (optional)."),
      outdated: B("Only show packs with an available update."),
    }),
    argv(args) {
      const argv = ["packs", "--json"];
      pushFlag(argv, "--target", strArg(args, "target", { max: 80 }));
      pushBool(argv, "--outdated", boolArg(args, "outdated"));
      return argv;
    },
  }),

  // ── Capability discovery: market → install ────────────────────────────────
  // The installed ledger answers "what can I already do". These three answer
  // "what else exists, and may I have it" — the on-demand half of distribution.
  // Nothing is preinstalled for a new domain: the harness agent searches the
  // market when a request outgrows the current packs, asks the user, then
  // installs exactly one pack. Browsing is read-only network work; install is a
  // write tool (confirm + receipt + idempotency), never implicit.
  cliTool({
    name: "facet_core_market_list",
    title: "Browse the pack market",
    description: "List packs published in the FACET market (same catalog as `facet list`), optionally narrowed by market line. Read-only but needs network. Use it when the user asks what capabilities exist, or before proposing an install.",
    inputSchema: obj({
      line: S("Market line to filter, e.g. \"识律 · 法律智能\" or \"壹座 · 智能体团队\" (optional)."),
      limit: I("Max rows to return (1-100, default 20).", { minimum: 1, maximum: 100 }),
    }),
    argv(args) {
      const argv = ["list", "--json"];
      pushFlag(argv, "--line", strArg(args, "line", { max: 120 }));
      pushFlag(argv, "--limit", intArg(args, "limit", { min: 1, max: 100 }));
      return argv;
    },
  }),

  cliTool({
    name: "facet_core_market_search",
    title: "Search the pack market",
    description: "Search the FACET market catalog by keyword across all lines (same as `facet search`). Read-only but needs network. Use it when the current harness cannot do what the user asked and a pack might: search first, show the matches with their MCP/key requirements, and only then propose installing one.",
    inputSchema: obj({
      q: S("Search keywords, e.g. \"法律\" or \"训练\".", { maxLength: 200 }),
      line: S("Optional market line filter.", { maxLength: 120 }),
      limit: I("Max rows to return (1-100, default 10).", { minimum: 1, maximum: 100 }),
    }, ["q"]),
    argv(args) {
      const argv = ["search", strArg(args, "q", { required: true, max: 200 }), "--json"];
      pushFlag(argv, "--line", strArg(args, "line", { max: 120 }));
      pushFlag(argv, "--limit", intArg(args, "limit", { min: 1, max: 100 }));
      return argv;
    },
  }),

  writeTool({
    name: "facet_core_pack_install",
    title: "Install a pack from the market",
    description: "Install one market pack into a harness target (same as `facet install`): writes its skills + MCP references and records it in the local ledger. State-changing: requires confirm:true and an explicit user yes. Never install a whole catalog at once — one pack per request.",
    inputSchema: obj({
      packId: S("Market pack id, as returned by facet_core_market_list / facet_core_market_search."),
      target: S("Harness target: claude-code | cursor | zcode | codex | gemini-cli | qwen | opencode | qoder | pi | openclaw | hermes | trae | workbuddy."),
      project: S("Absolute project dir for a project-level install (optional; omit for user-level).", { maxLength: 400 }),
      writeMcp: B("Also write this pack's MCP connection config (default true)."),
      ...WRITE_COMMON_PROPS,
    }, ["packId"]),
    action() {
      return "install";
    },
    targetId(args) {
      return idArg(args, "packId");
    },
    buildArgv(args) {
      const argv = ["install", idArg(args, "packId"), "--json"];
      pushFlag(argv, "--target", strArg(args, "target", { max: 80 }));
      pushFlag(argv, "--project", strArg(args, "project", { max: 400 }));
      if (args.writeMcp === false) argv.push("--no-write-mcp");
      return argv;
    },
  }),

  cliTool({
    name: "facet_core_pack_show",
    title: "Show installed pack",
    description: "Show one installed pack's manifest and on-disk landing (skills, MCP references, version).",
    inputSchema: obj({ packId: S("Pack id (e.g. tide-guide).") }, ["packId"]),
    argv(args) {
      return ["packs", idArg(args, "packId"), "--json"];
    },
  }),

  {
    name: "facet_core_role_dispatch",
    title: "Dispatch a role session",
    description: "Dispatch one task to a concrete role in a Facet pack by starting a solo role session (chat --mode solo) on the requested harness. Used by coordinator mode instead of loading every role's abilities into the current window.",
    inputSchema: obj({
      pack: S("Pack ref (local manifest.json path, directory, or registry id). Defaults to FACET_CORE_CONTROL_PACK."),
      role: S("Role id inside the pack (agents[].id)."),
      task: S("Task text for the role session."),
      harness: S("Harness for the role session; defaults to FACET_CORE_CONTROL_HARNESS or doubao."),
      work: S("Working directory for the role session (defaults to a fresh ~/.facet/control/runs/<role>-... dir)."),
      timeoutMs: I("Optional timeout for the dispatched role turn (1000-1800000 ms).", { minimum: 1000, maximum: 1800000 }),
    }, ["role", "task"]),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    async run(args, ctx = {}) {
      const clean = checkObject(args);
      rejectUnknown(clean, ["pack", "role", "task", "harness", "work", "timeoutMs"]);
      const env = ctx.env ?? process.env;
      const role = idArg(clean, "role");
      const task = strArg(clean, "task", { required: true, max: 16000 });
      const pack = strArg(clean, "pack", { max: 1000 }) || trimmedString(env.FACET_CORE_CONTROL_PACK);
      if (!pack) throw argError("pack is required (or set FACET_CORE_CONTROL_PACK)");
      const harness = (strArg(clean, "harness", { max: 80 }) || trimmedString(env.FACET_CORE_CONTROL_HARNESS) || trimmedString(env.FACET_HARNESS) || "doubao").toLowerCase();
      if (!/^[a-z0-9._-]+$/.test(harness)) throw argError("harness is invalid");
      const work = strArg(clean, "work", { max: 1000 })
        || path.join(ctx.home ?? os.homedir(), ".facet", "control", "runs", `${role.replace(/[^a-zA-Z0-9_-]+/g, "-")}-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`);
      const timeoutMs = intArg(clean, "timeoutMs", { min: 1000, max: 1800000 });
      const argv = [
        "chat", "--pack", pack, "--agent", role, "--harness", harness,
        "--mode", "solo", "--prompt", task, "--work", work, "--json",
      ];
      const res = await runFacetCli(argv, {
        ...ctx,
        ...(timeoutMs ? { timeoutMs } : {}),
        unsetEnv: ["FACET_CORE_ALLOW_TOOLS", "FACET_CORE_CONTROL_PACK", "FACET_CORE_CONTROL_HARNESS"],
      });
      if (!res.ok) return { ok: false, error: res.error };
      const turn = res.data;
      if (turn && typeof turn === "object" && turn.ok === false) {
        return { ok: false, error: turn.error ?? { code: "DISPATCH_FAILED", message: "role session failed" } };
      }
      return {
        ok: true,
        data: {
          schema: "facet-core-role-dispatch/1",
          pack,
          role,
          harness,
          mode: "solo",
          work,
          result: turn,
        },
      };
    },
  },

  cliTool({
    name: "facet_core_work_list",
    title: "List work cards",
    description: "List work tasks / scheduled cards in a Facet work space (shared PostgreSQL ledger via FACET_WORK_STORE_URL; fails closed when unconfigured).",
    inputSchema: obj(WORK_COMMON_PROPS),
    argv(args) {
      const argv = ["work", "list", "--json"];
      workCommonArgs(args, argv);
      return argv;
    },
  }),

  cliTool({
    name: "facet_core_work_show",
    title: "Show work card",
    description: "Show one work task/card including state, cadence, next run time and last run state.",
    inputSchema: obj({ id: S("Work task id."), ...WORK_COMMON_PROPS }, ["id"]),
    argv(args) {
      const argv = ["work", "show", idArg(args, "id"), "--json"];
      workCommonArgs(args, argv);
      return argv;
    },
  }),

  cliTool({
    name: "facet_core_work_ledger",
    title: "Read work ledger",
    description: "Read execution records from the work ledger, optionally filtered to one task.",
    inputSchema: obj({ taskId: S("Optional work task id filter."), ...WORK_COMMON_PROPS }),
    argv(args) {
      const argv = ["work", "ledger", "--json"];
      const taskId = strArg(args, "taskId", { max: 240 });
      if (taskId) {
        if (taskId.startsWith("-")) throw argError("taskId must not start with '-'");
        argv.push("--task", taskId);
      }
      workCommonArgs(args, argv);
      return argv;
    },
  }),

  cliTool({
    name: "facet_core_msg_inbox",
    title: "Read agent message inbox",
    description: "Read the inbox for a Facet agent address (e.g. role:tide-steward or agent:facet-steward-team/steward).",
    inputSchema: obj({
      to: S("Recipient address to read the inbox of."),
      limit: I("Maximum messages (1-100).", { minimum: 1, maximum: 100 }),
    }, ["to"]),
    argv(args) {
      const argv = ["msg", "inbox", "--to", strArg(args, "to", { required: true, max: 240 }), "--json"];
      pushFlag(argv, "--limit", intArg(args, "limit", { min: 1, max: 100 }));
      return argv;
    },
  }),

  cliTool({
    name: "facet_core_msg_list",
    title: "List agent messages",
    description: "List Facet agent messages with optional state / recipient / overdue filters.",
    inputSchema: obj({
      state: S("Message state filter, e.g. open, acked, answered, resolved."),
      to: S("Recipient address filter."),
      overdue: B("Only overdue messages."),
      limit: I("Maximum messages (1-200).", { minimum: 1, maximum: 200 }),
    }),
    argv(args) {
      const argv = ["msg", "list", "--json"];
      pushFlag(argv, "--state", strArg(args, "state", { max: 60 }));
      pushFlag(argv, "--to", strArg(args, "to", { max: 240 }));
      pushBool(argv, "--overdue", boolArg(args, "overdue"));
      pushFlag(argv, "--limit", intArg(args, "limit", { min: 1, max: 200 }));
      return argv;
    },
  }),

  cliTool({
    name: "facet_core_msg_send",
    title: "Send agent message",
    description: "Send a Facet agent message (notice/topic/alert/request/ask/handoff/delegate) to an agent or role address. Writes to the shared message store.",
    readOnly: false,
    inputSchema: obj({
      from: S("Sender address, e.g. agent:my-agent or role:tide-worker."),
      to: S("Recipient address."),
      form: S("Message form.", { enum: ["notice", "topic", "alert", "request", "ask", "handoff", "delegate"] }),
      title: S("Short title."),
      body: S("Message body.", { maxLength: 20000 }),
      refs: { type: "array", items: { type: "string" }, description: "Reference ids (files, cards, findings)." },
      priority: S("Priority.", { enum: ["low", "normal", "high", "urgent"] }),
      dueAt: I("Due time as epoch milliseconds.", { minimum: 0 }),
      dedupeKey: S("Deduplication key for repeated alerts."),
      thread: S("Thread id."),
      replyTo: S("Message id this replies to."),
      escalateTo: S("Escalation address."),
    }, ["from", "to", "form", "title"]),
    argv(args) {
      const argv = [
        "msg", "send",
        "--from", strArg(args, "from", { required: true, max: 240 }),
        "--to", strArg(args, "to", { required: true, max: 240 }),
        "--form", enumArg(args, "form", ["notice", "topic", "alert", "request", "ask", "handoff", "delegate"], { required: true }),
        "--title", strArg(args, "title", { required: true, max: 500 }),
        "--json",
      ];
      pushFlag(argv, "--body", strArg(args, "body", { max: 20000, empty: true }));
      if (args.refs !== undefined) {
        if (!Array.isArray(args.refs) || args.refs.some((r) => typeof r !== "string" || !r.trim())) throw argError("refs must be an array of non-empty strings");
        if (args.refs.length > 100) throw argError("refs is too long (max 100)");
        argv.push("--refs", args.refs.map((r) => r.trim()).join(","));
      }
      pushFlag(argv, "--priority", enumArg(args, "priority", ["low", "normal", "high", "urgent"]));
      pushFlag(argv, "--due-at", intArg(args, "dueAt", { min: 0 }));
      pushFlag(argv, "--dedupe-key", strArg(args, "dedupeKey", { max: 240 }));
      pushFlag(argv, "--thread", strArg(args, "thread", { max: 240 }));
      pushFlag(argv, "--reply-to", strArg(args, "replyTo", { max: 240 }));
      pushFlag(argv, "--escalate-to", strArg(args, "escalateTo", { max: 240 }));
      return argv;
    },
  }),

  cliTool({
    name: "facet_core_msg_ack",
    title: "Acknowledge agent message",
    description: "Acknowledge a Facet agent message by id.",
    readOnly: false,
    inputSchema: obj({ id: S("Message id."), by: S("Actor address acknowledging the message.") }, ["id"]),
    argv(args) {
      const argv = ["msg", "ack", idArg(args, "id"), "--json"];
      pushFlag(argv, "--by", strArg(args, "by", { max: 240 }));
      return argv;
    },
  }),

  cliTool({
    name: "facet_core_msg_resolve",
    title: "Resolve agent message",
    description: "Resolve a Facet agent message by id (also attempts promotion to long-term memory).",
    readOnly: false,
    inputSchema: obj({
      id: S("Message id."),
      by: S("Actor address resolving the message."),
      note: S("Resolution note.", { maxLength: 2000 }),
    }, ["id"]),
    argv(args) {
      const argv = ["msg", "resolve", idArg(args, "id"), "--json"];
      pushFlag(argv, "--by", strArg(args, "by", { max: 240 }));
      pushFlag(argv, "--note", strArg(args, "note", { max: 2000, empty: true }));
      return argv;
    },
  }),

  cliTool({
    name: "facet_core_goal_list",
    title: "List goals",
    description: "List Goal Loop goals, optionally filtered by space or status.",
    inputSchema: obj({
      space: S("Goal space."),
      status: S("Goal status.", { enum: ["active", "paused", "completed"] }),
    }),
    argv(args) {
      const argv = ["goal", "list", "--json"];
      pushFlag(argv, "--space", strArg(args, "space", { max: 120 }));
      pushFlag(argv, "--status", enumArg(args, "status", ["active", "paused", "completed"]));
      return argv;
    },
  }),

  cliTool({
    name: "facet_core_goal_show",
    title: "Show goal",
    description: "Show a Goal Loop goal contract, rounds, statistics and next action.",
    inputSchema: obj({ goalId: S("Goal id.") }, ["goalId"]),
    argv(args) {
      return ["goal", "show", "--goal", idArg(args, "goalId"), "--json"];
    },
  }),

  cliTool({
    name: "facet_core_goal_status",
    title: "Goal status",
    description: "Compact Goal Loop status for one goal (suitable for polling and scripts).",
    inputSchema: obj({ goalId: S("Goal id.") }, ["goalId"]),
    argv(args) {
      return ["goal", "status", "--goal", idArg(args, "goalId"), "--json"];
    },
  }),

  cliTool({
    name: "facet_core_tide_status",
    title: "Tide status",
    description: "Read Tide wave/task status from the Tide ledger (same as `facet tide status --json`).",
    inputSchema: obj({ all: B("Include all waves, not just the first page.") }),
    argv(args) {
      const argv = ["tide", "status", "--json"];
      pushBool(argv, "--all", boolArg(args, "all"));
      return argv;
    },
  }),

  cliTool({
    name: "facet_core_narrative_list",
    title: "List work narratives",
    description: "List Work Narrative entries (goals, changes, work, fleet duty, standards).",
    inputSchema: obj({
      kind: S("Narrative kind filter.", { enum: ["goal", "change", "work", "fleet_duty", "standard"] }),
      status: S("Narrative status filter."),
      space: S("Narrative space filter."),
      q: S("Free-text query."),
      unread: B("Only unread narratives."),
      limit: I("Maximum entries (1-200).", { minimum: 1, maximum: 200 }),
    }),
    argv(args) {
      const argv = ["narrative", "list", "--json"];
      pushFlag(argv, "--kind", enumArg(args, "kind", ["goal", "change", "work", "fleet_duty", "standard"]));
      pushFlag(argv, "--status", strArg(args, "status", { max: 80 }));
      pushFlag(argv, "--space", strArg(args, "space", { max: 120 }));
      pushFlag(argv, "--q", strArg(args, "q", { max: 500 }));
      pushBool(argv, "--unread", boolArg(args, "unread"));
      pushFlag(argv, "--limit", intArg(args, "limit", { min: 1, max: 200 }));
      return argv;
    },
  }),

  cliTool({
    name: "facet_core_attention_list",
    title: "List attention items",
    description: "List collaboration attention/approval items waiting for a human or owner.",
    inputSchema: obj({
      status: S("Status filter (pending, approved, rejected, cancelled, all)."),
      kind: S("Attention kind filter."),
      q: S("Free-text query."),
      actor: S("Actor id used for permission projection."),
      limit: I("Maximum items (1-200).", { minimum: 1, maximum: 200 }),
    }),
    argv(args) {
      const argv = ["attention", "list", "--json"];
      pushFlag(argv, "--status", strArg(args, "status", { max: 60 }));
      pushFlag(argv, "--kind", strArg(args, "kind", { max: 80 }));
      pushFlag(argv, "--q", strArg(args, "q", { max: 500 }));
      pushFlag(argv, "--actor", strArg(args, "actor", { max: 240 }));
      pushFlag(argv, "--limit", intArg(args, "limit", { min: 1, max: 200 }));
      return argv;
    },
  }),

  writeTool({
    name: "facet_core_attention_decide",
    title: "Decide an attention item",
    description: "Approve, reject, or assign a collaboration attention/approval item (same store as `facet attention`). State-changing: requires confirm:true; returns an audit receipt and supports idempotencyKey.",
    inputSchema: obj({
      id: S("Attention item id."),
      action: S("Decision action.", { enum: ["approve", "reject", "assign"] }),
      actor: S("Actor id deciding the item."),
      assignee: S("Assignee id (required when action=assign)."),
      reason: S("Decision reason / note.", { maxLength: 2000 }),
      ...WRITE_COMMON_PROPS,
    }, ["id", "action", "actor"]),
    action(args) {
      return enumArg(args, "action", ["approve", "reject", "assign"], { required: true });
    },
    targetId(args) {
      return idArg(args, "id");
    },
    buildArgv(args, act) {
      const argv = [
        "attention", act,
        "--id", idArg(args, "id"),
        "--actor", strArg(args, "actor", { required: true, max: 240 }),
        "--json",
      ];
      pushFlag(argv, "--reason", strArg(args, "reason", { max: 2000, empty: true }));
      const assignee = strArg(args, "assignee", { max: 240 });
      if (act === "assign") {
        if (!assignee) throw argError("assignee is required when action=assign");
        argv.push("--assignee", assignee);
      } else if (assignee) {
        throw argError("assignee is only valid when action=assign");
      }
      return argv;
    },
  }),

  writeTool({
    name: "facet_core_goal_update",
    title: "Update a Goal Loop goal",
    description: "Advance a Goal Loop goal state: pause, resume, record a convergence/CI event, or tick one step (same store as `facet goal`). State-changing: requires confirm:true; returns an audit receipt and supports idempotencyKey.",
    inputSchema: obj({
      goalId: S("Goal id."),
      action: S("State advance action.", { enum: ["pause", "resume", "event", "tick"] }),
      eventType: S("Event type (required when action=event).", { enum: ["local_attempt_failed", "local_green", "ci_red", "ci_green", "abandon", "pause"] }),
      note: S("Optional note for pause/event.", { maxLength: 2000 }),
      ...WRITE_COMMON_PROPS,
    }, ["goalId", "action"]),
    action(args) {
      return enumArg(args, "action", ["pause", "resume", "event", "tick"], { required: true });
    },
    targetId(args) {
      return idArg(args, "goalId");
    },
    buildArgv(args, act) {
      const goalId = idArg(args, "goalId");
      const note = strArg(args, "note", { max: 2000, empty: true });
      const eventType = enumArg(args, "eventType", ["local_attempt_failed", "local_green", "ci_red", "ci_green", "abandon", "pause"]);
      if (act === "event") {
        if (!eventType) throw argError("eventType is required when action=event");
        const argv = ["goal", "event", "--goal", goalId, "--type", eventType, "--json"];
        pushFlag(argv, "--note", note);
        return argv;
      }
      if (eventType) throw argError("eventType is only valid when action=event");
      if (act === "pause") {
        const argv = ["goal", "pause", "--goal", goalId, "--json"];
        pushFlag(argv, "--note", note);
        return argv;
      }
      if (note) throw argError("note is only valid for pause/event");
      return ["goal", act, "--goal", goalId, "--json"];
    },
  }),

  writeTool({
    name: "facet_core_work_update",
    title: "Adjust a work card",
    description: "Pause, resume, or cancel a work scheduling card in a Facet work space (same ledger as `facet work`). State-changing: requires confirm:true; returns an audit receipt and supports idempotencyKey. `cancel` is terminal.",
    destructive: true,
    inputSchema: obj({
      id: S("Work task id."),
      action: S("Card adjustment.", { enum: ["pause", "resume", "cancel"] }),
      ...WORK_COMMON_PROPS,
      ...WRITE_COMMON_PROPS,
    }, ["id", "action"]),
    action(args) {
      return enumArg(args, "action", ["pause", "resume", "cancel"], { required: true });
    },
    targetId(args) {
      return idArg(args, "id");
    },
    buildArgv(args, act) {
      const argv = ["work", act, idArg(args, "id"), "--json"];
      workCommonArgs(args, argv);
      return argv;
    },
  }),

  cliTool({
    name: "facet_core_memory_search",
    title: "Search collaboration memory",
    description: "Search Facet collaboration memory/knowledge (the shared long-term memory projection).",
    inputSchema: obj({
      query: S("Search query."),
      narrativeId: S("Restrict to one narrative id."),
      target: S("Memory target.", { enum: ["memory", "knowledge"] }),
      limit: I("Maximum hits (1-20).", { minimum: 1, maximum: 20 }),
      includeSuperseded: B("Include superseded memory rows."),
      tenant: S("Tenant id (defaults to default)."),
    }, ["query"]),
    argv(args) {
      const argv = ["collab-memory", "search", "--q", strArg(args, "query", { required: true, max: 1000 })];
      pushFlag(argv, "--narrative-id", strArg(args, "narrativeId", { max: 240 }));
      pushFlag(argv, "--target", enumArg(args, "target", ["memory", "knowledge"]));
      pushFlag(argv, "--limit", intArg(args, "limit", { min: 1, max: 20 }));
      pushBool(argv, "--include-superseded", boolArg(args, "includeSuperseded"));
      pushFlag(argv, "--tenant", strArg(args, "tenant", { max: 120 }));
      return argv;
    },
  }),
];

export const CORE_TOOL_NAMES = CORE_TOOLS.map((t) => t.name);
const CORE_TOOL_MAP = new Map(CORE_TOOLS.map((t) => [t.name, t]));

export function listCoreTools() {
  return CORE_TOOLS.map(({ name, title, description, inputSchema, annotations }) => ({
    name, title, description, inputSchema, annotations,
  }));
}

function errEnvelope(tool, error) {
  const e = error && typeof error === "object" ? error : { message: String(error) };
  return {
    schema: CORE_RESULT_SCHEMA,
    ok: false,
    tool,
    error: {
      code: String(e.code || "CORE_TOOL_ERROR"),
      message: String(e.message || e),
      ...(e.details ? { details: e.details } : {}),
    },
  };
}

/** Execute one core tool; always resolves to the standard envelope. */
export async function executeCoreTool(name, args = {}, ctx = {}) {
  const tool = CORE_TOOL_MAP.get(String(name || ""));
  if (!tool) {
    return errEnvelope(String(name || ""), { code: "UNKNOWN_TOOL", message: `unknown Facet Core tool '${name}'`, details: { tools: CORE_TOOL_NAMES } });
  }
  try {
    const clean = checkObject(args);
    const res = await tool.run(clean, ctx);
    if (!res || res.ok !== true) return errEnvelope(tool.name, res?.error ?? { code: "CORE_TOOL_ERROR", message: "tool failed" });
    return { schema: CORE_RESULT_SCHEMA, ok: true, tool: tool.name, data: res.data };
  } catch (err) {
    return errEnvelope(tool.name, err);
  }
}

// ── Status ────────────────────────────────────────────────────────────────────

export function coreStatus(_args = {}, ctx = {}) {
  const env = ctx.env ?? process.env;
  const home = ctx.home ?? os.homedir();
  const facetHome = env.FACET_HOME?.trim() || null;
  const dataDir = path.join(facetHome || home, ".facet");
  const packsDir = defaultPacksDir({ env });
  return {
    schema: "facet-core-status/1",
    version: ctx.version ?? null,
    node: process.version,
    platform: process.platform,
    cwd: ctx.cwd || process.cwd(),
    data: {
      facetHome: facetHome || null,
      dataDir,
      packsDir: packsDir || null,
      reportsDir: dutyReportDir({ env, home }),
    },
    stores: {
      workStoreConfigured: Boolean(env.FACET_WORK_STORE_URL?.trim()),
      workSpace: env.FACET_WORK_SPACE?.trim() || "local",
      agentMessagesPgConfigured: Boolean(agentMessagePgUrl(env)),
      facetPgConfigured: Boolean(env.FACET_PG_URI || env.FACET_PG_URL),
      platformPgConfigured: Boolean(env.PLATFORM_PG_URI || env.PLATFORM_PG_URL),
      tidePgConfigured: Boolean(env.TIDE_PG_URI || env.TIDE_PG_HOST || env.TIDE_PG_DATABASE),
    },
    tools: Array.isArray(ctx.allowTools) ? [...ctx.allowTools] : CORE_TOOL_NAMES,
    ...(Array.isArray(ctx.allowTools) ? { abilityFiltered: true } : {}),
    transports: {
      cli: "facet core call <tool> --args '<json>'",
      mcp: "facet core mcp (stdio)",
    },
  };
}
