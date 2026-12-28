import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_DESCRIPTION,
  buildGatewayArgs,
  parseArgs,
  resolveGatewayCli,
  run,
} from "./ciyuan-gateway-register.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SHIM = path.join(ROOT, "server", "ciyuan-mcp-local.sh");

function makeFakeGateway() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ciyuan-gateway-cli-"));
  const log = path.join(dir, "calls.jsonl");
  const cli = path.join(dir, "fake-gateway.mjs");
  fs.writeFileSync(
    cli,
    `import fs from "node:fs";
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + "\\n");
console.log(JSON.stringify({ ok: true }));
`,
  );
  return { cli, log };
}

function readCalls(log) {
  return fs
    .readFileSync(log, "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

test("parseArgs defaults and flags", () => {
  assert.deepEqual(parseArgs([], {}), {
    unregister: false,
    dryRun: false,
    help: false,
    gatewayCli: "",
    name: "ciyuan-admin",
    desc: DEFAULT_DESCRIPTION,
  });
  const opts = parseArgs(["--unregister", "--dry-run", "--gateway-cli", "/tmp/gw.mjs", "--name", "ciyuan-x"], {});
  assert.equal(opts.unregister, true);
  assert.equal(opts.dryRun, true);
  assert.equal(opts.gatewayCli, "/tmp/gw.mjs");
  assert.equal(opts.name, "ciyuan-x");
  assert.throws(() => parseArgs(["--bogus"], {}), /未知参数/);
});

test("resolveGatewayCli uses explicit path and rejects missing explicit file", () => {
  const { cli } = makeFakeGateway();
  const resolved = resolveGatewayCli(cli, {});
  assert.equal(resolved.command, process.execPath);
  assert.deepEqual(resolved.prefixArgs, [cli]);
  assert.throws(() => resolveGatewayCli("/nonexistent/gw.mjs", {}), /不存在/);
});

test("buildGatewayArgs registers stdio shim without env secrets, and unregisters by name", () => {
  const reg = parseArgs([], {});
  assert.deepEqual(buildGatewayArgs(reg), [
    "server",
    "add",
    "ciyuan-admin",
    "--cmd",
    SHIM,
    "--desc",
    DEFAULT_DESCRIPTION,
  ]);
  const unreg = parseArgs(["--unregister"], {});
  assert.deepEqual(buildGatewayArgs(unreg), ["server", "rm", "ciyuan-admin"]);
});

test("run invokes gateway CLI for register, unregister, and honors --dry-run", () => {
  const { cli, log } = makeFakeGateway();
  assert.equal(run(["--gateway-cli", cli], { stdout: () => {} }), 0);
  assert.deepEqual(readCalls(log)[0], [
    "server",
    "add",
    "ciyuan-admin",
    "--cmd",
    SHIM,
    "--desc",
    DEFAULT_DESCRIPTION,
  ]);

  assert.equal(run(["--gateway-cli", cli, "--unregister"], { stdout: () => {} }), 0);
  assert.deepEqual(readCalls(log)[1], ["server", "rm", "ciyuan-admin"]);

  const printed = [];
  assert.equal(run(["--gateway-cli", cli, "--dry-run"], { stdout: (line) => printed.push(line) }), 0);
  assert.equal(readCalls(log).length, 2);
  assert.match(printed[0], /server add ciyuan-admin --cmd .*server\/ciyuan-mcp-local\.sh/);
});