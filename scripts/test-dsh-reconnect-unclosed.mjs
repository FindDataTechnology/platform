// Behavioral proof for the dsh-mcp-client "reconnect after an unconfirmed
// close" patch (patches/dsh-mcp-client-0.2.2-rc.5-connection.patch).
//
// The defect, measured on cell 3fdc (2026-12-08): a generation whose close is
// not confirmed returns from connectGeneration's catch BEFORE scheduleReconnect
// and leaves `closureFailure` set, so `isStopped()` blocks every later
// generation — the server reports "disconnected" for the child's whole life.
//
// The harness is a real transport against a server that accepts the connection
// and never answers: initialize hits the startup deadline, and the follow-up
// close cannot be confirmed (transport started, `closeObserved` never fires).
// That is exactly the production shape, without needing the pod.
//
// Three properties are asserted:
//   1. close unconfirmed → the supervisor still schedules a retry ("reconnecting");
//   2. the retry ladder stays bounded — maxAttempts reached → state "failed",
//      reason "gave-up", and no further attempts;
//   3. the status cell carries a readable connectState + lastError throughout.
// Plus a reverse proof: the SAME harness against the unpatched file must show
// no retry at all, so the test cannot pass for the wrong reason.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const SRC = join(REPO, "node_modules", "@deepseek-ai", "dsh-mcp-client");
const SCRATCH = join(REPO, "node_modules", ".cache", "dsh-patch-test");
const APPLIER = join(HERE, "apply-dsh-patches.mjs");

after(() => rmSync(SCRATCH, { recursive: true, force: true }));

// Copy the installed package into a throwaway tree so a patched and a pristine
// copy can be loaded side by side; the tree stays under node_modules so the
// package's own imports resolve.
function fakeTree(name) {
  const root = join(SCRATCH, name);
  rmSync(root, { recursive: true, force: true });
  mkdirSync(join(root, "node_modules", "@deepseek-ai"), { recursive: true });
  const pkg = join(root, "node_modules", "@deepseek-ai", "dsh-mcp-client");
  cpSync(join(SRC, "package.json"), join(pkg, "package.json"));
  cpSync(join(SRC, "lib"), join(pkg, "lib"), { recursive: true });
  return root;
}

// A child that never answers `initialize` and refuses to die: the startup
// budget expires and the follow-up close cannot be confirmed (`closeObserved`
// never fires because the process ignores SIGTERM). stdio pins that close
// state deterministically; the production outage on cell 3fdc reached the SAME
// state over streamable-http (`closeConfirmed:false`, "MCP cleanup did not
// settle"), which is what the patch's branch keys on — it reads the close
// result, not the transport.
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

// Run one supervisor against the hanging server and collect every published
// status until it settles (or the ceiling elapses).
async function observe(tree, { maxAttempts }) {
  const { startConnection, resolveReconnectPolicy } = await import(
    pathToFileURL(join(tree, "node_modules", "@deepseek-ai", "dsh-mcp-client", "lib", "types", "connection.js")).href
  );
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
  execFileSync(process.execPath, [APPLIER, "--tree", tree], { stdio: "pipe" });
  // Idempotent: a second apply must not double-patch or fail.
  const again = execFileSync(process.execPath, [APPLIER, "--tree", tree], { encoding: "utf8" });
  assert.match(again, /already applied/);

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

test("unpatched: the same outage produces no retry (reverse proof)", async () => {
  const tree = fakeTree("pristine");
  execFileSync(process.execPath, [APPLIER, "--tree", tree, "--reverse"], { stdio: "pipe" });
  const file = join(tree, "node_modules", "@deepseek-ai", "dsh-mcp-client", "lib", "types", "connection.js");
  assert.ok(!readFileSync(file, "utf8").includes("platform-patch: reconnect-after-unclosed-close"));

  const { seen, finalState } = await observe(tree, { maxAttempts: 2 });
  const states = seen.map((s) => s.state);
  assert.ok(!states.includes("reconnecting"), `unpatched build retried (states: ${states.join(",")})`);
  assert.equal(finalState.state, "failed");
  assert.equal(finalState.reason, "unclosed-generation");
});

test("applier refuses a drifted file instead of patching blind", () => {
  const tree = fakeTree("drift");
  execFileSync(process.execPath, [APPLIER, "--tree", tree, "--reverse"], { stdio: "pipe" });
  const file = join(tree, "node_modules", "@deepseek-ai", "dsh-mcp-client", "lib", "types", "connection.js");
  writeFileSync(file, readFileSync(file, "utf8").replace("function scheduleReconnect(error, connectedAt) {", "function scheduleReconnect(a, b, c) {"));
  let code = 0;
  try {
    execFileSync(process.execPath, [APPLIER, "--tree", tree], { stdio: "pipe" });
  } catch (err) {
    code = err.status;
  }
  assert.equal(code, 2, "a context mismatch must exit 2, not silently no-op");
});