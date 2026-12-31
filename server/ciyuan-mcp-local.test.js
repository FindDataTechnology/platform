import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHIM = path.join(HERE, "ciyuan-mcp-local.sh");
const MCP_ENTRY = path.join(HERE, "ciyuan-mcp.js");

function makeStateDir(envLines) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ciyuan-mcp-shim-"));
  fs.writeFileSync(path.join(dir, ".env"), envLines.join("\n") + "\n", { mode: 0o600 });
  const fakeNode = path.join(dir, "fake-node.sh");
  fs.writeFileSync(
    fakeNode,
    [
      "#!/bin/sh",
      "printf '%s|%s|%s|%s' \"${SUB2API_BASE_URL:-}\" \"${SUB2API_ADMIN_KEY:+set}\" \"${OTHER_SECRET:-unset}\" \"$1\"",
      "",
    ].join("\n"),
  );
  fs.chmodSync(fakeNode, 0o755);
  return { dir, fakeNode };
}

function runShim(dir, fakeNode) {
  return spawnSync("/bin/sh", [SHIM], {
    encoding: "utf8",
    env: {
      ...process.env,
      HOME: dir,
      CIYUAN_LOCAL_STATE_DIR: dir,
      CIYUAN_MCP_NODE: fakeNode,
      SUB2API_BASE_URL: "",
      SUB2API_ADMIN_KEY: "",
      FACET_CIYUAN_URL: "",
      OTHER_SECRET: "",
    },
  });
}

test("ciyuan-mcp-local.sh loads only allowlisted keys from the local recipe .env", () => {
  const { dir, fakeNode } = makeStateDir([
    "SUB2API_ADMIN_KEY=sk-test-secret",
    "SUB2API_BASE_URL=http://127.0.0.1:4321",
    "FACET_CIYUAN_URL=http://127.0.0.1:4321",
    "OTHER_SECRET=must-not-leak",
  ]);
  const res = runShim(dir, fakeNode);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, `http://127.0.0.1:4321|set|unset|${MCP_ENTRY}`);
});

test("ciyuan-mcp-local.sh defaults SUB2API_BASE_URL to the local recipe port", () => {
  const { dir, fakeNode } = makeStateDir(["SUB2API_ADMIN_KEY=sk-test-secret"]);
  const res = runShim(dir, fakeNode);
  assert.equal(res.status, 0, res.stderr);
  assert.equal(res.stdout, `http://127.0.0.1:32080|set|unset|${MCP_ENTRY}`);
});