// Behavioral proof for the dsh-mcp-client "reconnect after an unconfirmed
// close" patch (patches/dsh-mcp-client-0.2.2-rc.5-connection.patch).
//
// The defect, measured on cell 3fdc (2026-12-08): a generation whose close is
// not confirmed returns from connectGeneration's catch BEFORE scheduleReconnect
// and leaves `closureFailure` set, so `isStopped()` blocks every later
// generation — the server reports "disconnected" for the child's whole life.
//
// HERMETIC BY CONSTRUCTION. Fixtures are built from whatever the installed
// package is, and `fakeTree` REFUSES to start from an already-patched tree: the
// pristine copy comes from the install, not from a hand-patched node_modules.
// Every case applies (or drifts) its own tree, so the suite gives the same
// answer on a fresh `npm ci` and on a developer machine.
//
// The harness is a real transport against a child that accepts the connection
// and never answers: initialize hits the startup deadline, and the follow-up
// close cannot be confirmed (the child ignores SIGTERM, so `closeObserved`
// never fires). That is exactly the production shape. stdio pins the close
// state deterministically; the production outage on cell 3fdc reached the SAME
// state over streamable-http (`closeConfirmed:false`, "MCP cleanup did not
// settle"), which is what the patch's branch keys on — it reads the close
// result, not the transport.
//
// Properties asserted:
//   1. patched: close unconfirmed → a retry IS scheduled, then the bounded
//      ladder gives up at maxAttempts (state "failed", reason "gave-up");
//   2. reverse proof: the same tree BEFORE the patch shows no retry at all
//      (`failed` / `unclosed-generation`), and the patch is what changes that;
//   3. drift: a file whose context no longer matches is refused (exit 2),
//      never patched blind.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const SRC = join(REPO, "node_modules", "@deepseek-ai", "dsh-mcp-client");
const SCRATCH = join(REPO, "node_modules", ".cache", "dsh-patch-test");
const APPLIER = join(HERE, "apply-dsh-patches.mjs");
const CORE = join("node_modules", "@deepseek-ai", "dsh-mcp-client", "lib", "types", "connection.js");
const MARKER = "platform-patch: reconnect-after-unclosed-close";

after(() => rmSync(SCRATCH, { recursive: true, force: true }));

// A throwaway install tree whose package is copied from the installed one.
// Every case needs the UNPATCHED starting point a clean `npm ci` provides, so a
// locally patched node_modules must not leak in: the copy is normalised with
// `--reverse` when the marker is present, and anything that cannot be
// normalised fails loudly instead of inverting the reverse proof.
function fakeTree(name) {
  const root = join(SCRATCH, name);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, "node_modules", "@deepseek-ai"), { recursive: true });
  const pkg = join(root, "node_modules", "@deepseek-ai", "dsh-mcp-client");
  cpSync(join(SRC, "package.json"), join(pkg, "package.json"));
  cpSync(join(SRC, "lib"), join(pkg, "lib"), { recursive: true });
  if (hasPatch(root)) {
    const reverted = runApplier(root, "--reverse");
    assert.equal(
      reverted.code,
      0,
      "the installed node_modules/@deepseek-ai/dsh-mcp-client is already patched and could not be "
        + `normalised (${reverted.stderr.trim()}) — revert it with \`node scripts/apply-dsh-patches.mjs --tree . --reverse\``,
    );
  }
  assert.ok(!hasPatch(root), "fixture started patched");
  return root;
}

function runApplier(tree, ...flags) {
  try {
    const stdout = execFileSync(process.execPath, [APPLIER, "--tree", tree, ...flags], { encoding: "utf8", stdio: "pipe" });
    return { code: 0, stdout, stderr: "" };
  } catch (err) {
    return { code: err.status ?? 1, stdout: String(err.stdout ?? ""), stderr: String(err.stderr ?? "") };
  }
}

function hasPatch(tree) {
  return readFileSync(join(tree, CORE), "utf8").includes(MARKER);
}

// A child that never answers `initialize` and refuses to die: the startup
// budget expires and the follow-up close cannot be confirmed.
const HANGING_CHILD = {
  command: "/bin/sh",
  args: ["-c", 'trap "" TERM INT; sleep 5'],
};

function stubContext() {
  const logs = [];
  const sink = (level) => (line) => logs.push(`${level} ${line}`);
  return {
    logs,
    ctx: {
      logger: { debug: sink("debug"), info: sink("info"), warn: sink("warn"), error: sink("error") },
      on: () => () => {},
      get: () => undefined,
      tools: { register: () => () => {} },
    },
  };
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// Run one supervisor against the hanging child and collect every published
// status until it settles (or the ceiling elapses). `run` busts the ESM cache
// so the same tree can be observed before and after the patch round-trip.
async function observe(tree, { maxAttempts, run = 0 }) {
  const base = pathToFileURL(join(tree, CORE)).href;
  const { startConnection, resolveReconnectPolicy } = await import(`${base}?run=${run}`);
  const { McpStatusCell } = await import(
    pathToFileURL(join(tree, "node_modules", "@deepseek-ai", "dsh-mcp-client", "lib", "types", "status.js")).href
  );
  const { ctx, logs } = stubContext();
  const status = new McpStatusCell(() => {});
  const seen = [];
  status.onChange((next) => seen.push(next));
  const config = {
    transport: "stdio",
    serverName: "unclosed-probe",
    ...HANGING_CHILD,
    env: {},
    cwd: "",
    startupTimeoutMs: 120,
    // 150ms: the child ignores SIGTERM, so the close deadline always expires —
    // the unconfirmed close this patch exists for.
    closeTimeoutMs: 150,
    toolCallTimeoutMs: 1000,
    expandTemplates: false,
    failOnStartupError: false,
    maxInstructionBytes: 32768,
    reconnect: { enabled: true, initialDelayMs: 5, maxDelayMs: 20, maxAttempts },
  };
  const policy = resolveReconnectPolicy(config.reconnect, "mcp-client(unclosed-probe): reconnect");
  const handle = startConnection(ctx, config, policy, status);
  const ceiling = Date.now() + 4000;
  while (Date.now() < ceiling) {
    const s = status.current();
    if (s.state === "failed" && (s.reason === "gave-up" || s.reason === "unclosed-generation")) break;
    await sleep(25);
  }
  const finalState = status.current();
  await handle.dispose();
  return { seen, finalState, logs };
}

test("patched: an unconfirmed close still retries, then stops at maxAttempts", async () => {
  const tree = fakeTree("patched");
  const applied = runApplier(tree);
  assert.equal(applied.code, 0, applied.stderr);
  assert.ok(hasPatch(tree), "apply reported success but left no marker");
  // Idempotent: a second apply must not double-patch or fail.
  assert.match(runApplier(tree).stdout, /already applied/);

  const { seen, finalState, logs } = await observe(tree, { maxAttempts: 2 });
  const states = seen.map((s) => s.state);
  assert.ok(states.includes("reconnecting"), `no retry was scheduled (states: ${states.join(",")})`);
  assert.ok(
    seen.some((s) => s.state === "reconnecting" && typeof s.lastError === "string" && s.lastError.length > 0),
    "reconnecting carries no lastError",
  );
  assert.equal(finalState.state, "failed");
  assert.equal(finalState.reason, "gave-up");
  assert.match(finalState.lastError ?? "", /startup|timed out|closed/);
  assert.ok(
    logs.some((line) => line.includes("generation close was not confirmed")),
    "the unconfirmed close was not logged",
  );
  // Bounded: only maxAttempts reconnects were scheduled, never a hot loop.
  const retries = seen.filter((s) => s.state === "reconnecting").length;
  assert.ok(retries <= 2, `expected at most 2 retries, saw ${retries}`);
});

test("reverse proof: the same tree without the patch never retries", async () => {
  const tree = fakeTree("roundtrip");
  // 1. pristine → forward apply proves the patch is what schedules the retry.
  assert.equal(runApplier(tree).code, 0);
  assert.ok(hasPatch(tree));
  const patched = await observe(tree, { maxAttempts: 2, run: 1 });
  assert.ok(patched.seen.some((s) => s.state === "reconnecting"), "patched tree did not retry");

  // 2. revert on the SAME tree → the retry must disappear.
  const reverted = runApplier(tree, "--reverse");
  assert.equal(reverted.code, 0, reverted.stderr);
  assert.ok(!hasPatch(tree), "reverse left the marker behind");
  const pristine = await observe(tree, { maxAttempts: 2, run: 2 });
  const states = pristine.seen.map((s) => s.state);
  assert.ok(!states.includes("reconnecting"), `unpatched build retried (states: ${states.join(",")})`);
  assert.equal(pristine.finalState.state, "failed");
  assert.equal(pristine.finalState.reason, "unclosed-generation");
});

test("a drifted file is refused (exit 2), never patched blind", () => {
  const tree = fakeTree("drift");
  const file = join(tree, CORE);
  // Change one character inside a hunk's context line: same version, different
  // file — the applier must refuse instead of guessing (forward apply is the
  // direction that actually carries a hunk "from" block into the file).
  const drifted = readFileSync(file, "utf8").replace(
    "function scheduleReconnect(error, connectedAt) {",
    "function scheduleReconnect(error, connectedAt, extra) {",
  );
  writeFileSync(file, drifted);
  const res = runApplier(tree);
  assert.equal(res.code, 2, `drifted file was not refused (exit ${res.code})`);
  assert.match(`${res.stdout}${res.stderr}`, /context matched 0 times/);
  assert.ok(!hasPatch(tree), "a refused patch must not modify the file");
});

test("a missing install is reported, not silently skipped", () => {
  const empty = join(SCRATCH, "empty");
  rmSync(empty, { recursive: true, force: true });
  mkdirSync(empty, { recursive: true });
  assert.ok(!existsSync(join(empty, CORE)));
  const res = runApplier(empty);
  assert.equal(res.code, 2);
  assert.match(`${res.stdout}${res.stderr}`, /not installed/);
});