#!/usr/bin/env node
// acpx-upgrade-check.mjs — the two-file pin gate (openspec:
// flotilla-multi-device-session-layer, task 8.2).
//
//   npm run acpx:upgrade-check
//   node scripts/acpx-upgrade-check.mjs --json
//   node scripts/acpx-upgrade-check.mjs --contracts-cmd "node /tmp/fake.mjs"
//
// What this gate DOES check, and refuses to fake:
//   1. the exact pin in agent-runner/flotilla/flotilla-manifest.json agrees with
//      the change's .openspec.yaml (contract ㉒ asserts the same equality; this
//      script makes it a standalone entry);
//   2. the recorded conformance verdict is FOR that pinned version and is green
//      (pass / 0 failed / exit 0 / named provenance), and the change's
//      x-acpx_conformance_* declaration agrees with the manifest record. The
//      record is transcribed from a real run (tasks.md 4.3); this gate never
//      re-runs conformance — `run: false` in the report, always;
//   3. the contracts suite (scripts/dsh-contracts.mjs, the existing entry)
//      exits 0 — via spawn, so the fake-runner test can prove either red side
//      makes this process non-zero.
//
// What it does NOT do: run acpx conformance. Conformance needs acpx@<pin>
// installed and a real agent host; pretending to run it here would turn "not
// verified" into a green line. A pin bump without a matching recorded verdict
// is exactly what leg 2 refuses.
//
// Exit codes: 0 green; 2 pin/manifest problem; 3 contracts red; 4 conformance
// record missing/stale/red/disagreeing.

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { loadFlotillaManifest, validateConformanceRecord } from "../agent-runner/flotilla/manifest.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_MANIFEST = join(REPO_ROOT, "agent-runner", "flotilla", "flotilla-manifest.json");
const CHANGE_NAME = "flotilla-multi-device-session-layer";
const DEFAULT_CONTRACTS_CMD = "node scripts/dsh-contracts.mjs";

function usage() {
  console.log(`usage: node scripts/acpx-upgrade-check.mjs [options]

  --manifest <file>      flotilla manifest (default: agent-runner/flotilla/flotilla-manifest.json)
  --openspec <file>      .openspec.yaml carrying x-acpx_version (default: the live change, then archive)
  --contracts-cmd <cmd>  command that runs the contracts suite (default: ${DEFAULT_CONTRACTS_CMD})
  --timeout-ms <ms>      contracts timeout (default: 900000)
  --json                 print ONLY the structured report
  -h, --help             this text`);
}

function parseArgs(argv) {
  const opts = {
    manifest: DEFAULT_MANIFEST,
    openspec: null,
    contractsCmd: process.env.FLOTILLA_CONTRACTS_CMD ?? DEFAULT_CONTRACTS_CMD,
    timeoutMs: 900_000,
    json: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--manifest") opts.manifest = argv[++i] ?? opts.manifest;
    else if (a === "--openspec") opts.openspec = argv[++i] ?? opts.openspec;
    else if (a === "--contracts-cmd") opts.contractsCmd = argv[++i] ?? opts.contractsCmd;
    else if (a === "--timeout-ms") opts.timeoutMs = Number(argv[++i] ?? opts.timeoutMs);
    else if (a === "--json") opts.json = true;
    else if (a === "-h" || a === "--help") opts.help = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  return opts;
}

/** The live change first, then an archived copy with the date prefix. */
function defaultOpenspecFile() {
  const candidates = [
    join(REPO_ROOT, "openspec", "changes", CHANGE_NAME, ".openspec.yaml"),
    join(REPO_ROOT, "openspec", "changes", "archive", CHANGE_NAME, ".openspec.yaml"),
  ];
  const archiveDir = join(REPO_ROOT, "openspec", "changes", "archive");
  if (existsSync(archiveDir)) {
    for (const name of readdirSync(archiveDir)) {
      if (name.endsWith(`-${CHANGE_NAME}`)) candidates.push(join(archiveDir, name, ".openspec.yaml"));
    }
  }
  return candidates.find((p) => existsSync(p)) ?? candidates[0];
}

/**
 * Read one scalar without pulling in a YAML parser: the gate must run on a
 * machine where the repo's node_modules are absent (that is exactly the
 * machine this check is needed on). `x-acpx_version` is the sanctioned
 * spelling; the bare one is read for older declarations.
 */
function readDeclaredPin(file) {
  const text = readFileSync(file, "utf8");
  const match = text.match(/^\s*(?:x-)?acpx_version\s*:\s*(.+?)\s*(?:#.*)?$/m);
  if (!match) return null;
  return match[1].trim().replace(/^["']|["']$/g, "");
}

function tail(text, max = 4_000) {
  const body = String(text ?? "");
  return body.length > max ? `…${body.slice(-max)}` : body;
}

/**
 * Read the change-side conformance declaration. Regex, not a YAML parser: this
 * gate must run on the machine that has no node_modules — that is the machine
 * that needs the guard most. Returns null when no x-acpx_conformance_* key is
 * present (the caller decides whether that is the pruned-snapshot carve-out or
 * a red `conformance_change_missing`).
 */
function readConformanceDeclarations(file) {
  const text = readFileSync(file, "utf8");
  const values = {};
  let seen = 0;
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*x-acpx_conformance_([a-z_]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    seen += 1;
    let value = m[2].trim();
    if (/^".*"$/.test(value) || /^'.*'$/.test(value)) value = value.slice(1, -1);
    else value = value.replace(/\s+#.*$/, "").trim();
    const key = m[1] === "exit_code" ? "exitCode" : m[1] === "ran_at" ? "ranAt" : m[1];
    values[key] = value;
  }
  if (!seen) return null;
  for (const numeric of ["passed", "failed", "total", "exitCode"]) {
    if (values[numeric] === undefined) continue;
    const n = Number(values[numeric]);
    values[numeric] = Number.isFinite(n) ? n : values[numeric];
  }
  return values;
}

function conformanceLine(state) {
  const record = state.conformance?.record;
  if (!record) return `conformance: ${state.conformance?.status ?? "?"} — no recorded verdict (run=false)`;
  const where = record.ranAt ? ` @ ${record.ranAt}` : "";
  return `conformance: ${state.conformance.status} — recorded ${record.passed}/${record.total} ${record.result}${where} for acpx ${record.version} (run=false; evidence ${record.source ?? "?"})`;
}

function report(opts, state, code = 0) {
  if (!opts.json) {
    console.log(`[acpx-upgrade-check] pin ${state.acpx?.pinned ?? "?"} | change ${state.acpx?.changePin ?? "?"} | match=${state.acpx?.match === true}`);
    console.log(`[acpx-upgrade-check] ${conformanceLine(state)}`);
    const contractsVerdict = state.contracts?.exitCode === null ? "not run" : state.contracts?.ok ? "green" : "red";
    console.log(`[acpx-upgrade-check] contracts: ${contractsVerdict} (exit ${state.contracts?.exitCode ?? "n/a"})`);
    if (!state.ok) console.log(`[acpx-upgrade-check] FAILED: ${state.code}${state.error ? ` — ${state.error}` : ""}`);
  }
  console.log(JSON.stringify(state, null, 2));
  process.exit(code);
}

let opts;
try {
  opts = parseArgs(process.argv.slice(2));
} catch (e) {
  console.error(`[acpx-upgrade-check] ${e.message}`);
  usage();
  process.exit(2);
}
if (opts.help) {
  usage();
  process.exit(0);
}

const state = {
  ok: false,
  code: "unknown",
  acpx: {
    package: "acpx",
    pinned: null,
    manifest: opts.manifest,
    changeFile: null,
    changePin: null,
    match: false,
  },
  contracts: {
    command: opts.contractsCmd,
    exitCode: null,
    signal: null,
    ok: false,
    stdoutTail: "",
    stderrTail: "",
  },
  conformance: {
    status: "unknown",
    run: false, // never true: this gate validates a recorded verdict, it does not run conformance
    command: null,
    record: null,
    changeRecord: null,
    changeSide: null,
    note: "validated from the recorded verdict (tasks.md 4.3); conformance itself needs acpx@<pin> + a real agent host and is never re-run here",
  },
  next: [
    "run conformance on a real machine: pnpm --filter acpx run conformance:run",
    "record the verdict in flotilla-manifest.json acpx.conformance AND the change's x-acpx_conformance_* keys, then bump both pins in one commit — only when conformance + contracts are both green",
  ],
};

let manifest;
try {
  manifest = loadFlotillaManifest(opts.manifest);
} catch (e) {
  state.code = "manifest_invalid";
  state.error = e?.message || String(e);
  report(opts, state, 2);
}
state.acpx.pinned = manifest.acpx.version;
state.conformance.command = manifest.acpx.conformanceCommand ?? "pnpm --filter acpx run conformance:run";
state.conformance.record = manifest.acpx.conformance ?? null;

const openspecFile = opts.openspec ?? defaultOpenspecFile();
const changeFileExists = existsSync(openspecFile);
state.acpx.changeFile = openspecFile;
if (!changeFileExists) {
  // The public snapshot prunes openspec/changes/ BY DESIGN, so on CI the change
  // pin does not exist. Skip the change-side equality there (contract ㉒ carries
  // the same carve-out) instead of failing a gate whose subject is absent —
  // but say so in the output; an explicitly passed --openspec still hard-fails.
  if (opts.openspec) {
    state.code = "acpx_pin_missing";
    state.error = `no .openspec.yaml at ${openspecFile}`;
    report(opts, state, 2);
  }
  state.acpx.changePin = null;
  state.acpx.match = null;
  state.acpx.changePinNote = "openspec/changes/ pruned (snapshot); change-side equality not checked";
} else {
  state.acpx.changePin = readDeclaredPin(openspecFile);
  if (!state.acpx.changePin) {
    state.code = "acpx_pin_missing";
    state.error = `acpx_version is not declared in ${openspecFile}`;
    report(opts, state, 2);
  }
  state.acpx.match = String(state.acpx.changePin) === String(manifest.acpx.version);
}

// Pin drift stops here: when the two files disagree, "which acpx ran" is
// already unanswerable and a 15-minute contracts run adds no information.
// (match === null means the change side was pruned — nothing to compare.)
if (state.acpx.match === false) {
  state.ok = false;
  state.code = "acpx_pin_drift";
  state.error = `manifest says ${manifest.acpx.version}, ${openspecFile} says ${state.acpx.changePin}`;
  report(opts, state, 2);
}

// ── conformance leg (task 8.2's second green) ───────────────────────────────
// Conformance is never RUN here — it needs acpx@<pin> + a real agent host.
// What the gate can do on any machine (including CI, including a laptop with
// no node_modules) is refuse a pin whose *recorded* verdict is missing, for
// another version, red, or contradicted by the change-side declaration.
state.conformance.changeSide = changeFileExists ? "present" : "pruned (snapshot)";
state.conformance.changeRecord = changeFileExists ? readConformanceDeclarations(openspecFile) : null;

if (changeFileExists && state.conformance.changeRecord === null) {
  state.ok = false;
  state.code = "conformance_change_missing";
  state.error = `${openspecFile} declares no x-acpx_conformance_* record; the pin block must carry the recorded conformance verdict (task 8.2)`;
  state.conformance.status = "red";
  report(opts, state, 4);
}

const conformanceVerdict = validateConformanceRecord(manifest, {
  changeRecord: changeFileExists ? state.conformance.changeRecord : null,
});
if (!conformanceVerdict.ok) {
  state.ok = false;
  state.code = conformanceVerdict.code;
  state.error = conformanceVerdict.errors.join("; ");
  state.conformance.status = "red";
  report(opts, state, 4);
}
state.conformance.status = "recorded-pass";

const contracts = spawnSync(opts.contractsCmd, {
  cwd: REPO_ROOT,
  shell: true,
  encoding: "utf8",
  timeout: Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 900_000,
  maxBuffer: 16 * 1024 * 1024,
});
state.contracts.exitCode = contracts.status;
state.contracts.signal = contracts.signal ?? null;
state.contracts.ok = contracts.status === 0;
state.contracts.stdoutTail = tail(contracts.stdout);
state.contracts.stderrTail = tail(contracts.stderr);
if (contracts.error) {
  state.contracts.error = contracts.error.message;
  state.contracts.ok = false;
}

if (!state.contracts.ok) {
  state.ok = false;
  state.code = "contracts_failed";
  state.error = `contracts suite exited ${state.contracts.exitCode ?? "null"}${state.contracts.signal ? ` (signal ${state.contracts.signal})` : ""}`;
  report(opts, state, 3);
}

state.ok = true;
state.code = "ok";
delete state.error;
report(opts, state, 0);
