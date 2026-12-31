import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { readOperatorAcpMcpServers } from "./acp-operator-mcp.js";
import { repoRoot } from "../paths.js";
import { zMcpServer } from "../node_modules/@agentclientprotocol/sdk/dist/schema/zod.gen.js";

function writeConfig(doc) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-acp-mcp-"));
  const file = path.join(dir, "mcp.json");
  fs.writeFileSync(file, JSON.stringify(doc));
  return file;
}

test("projects stdio entries with envRefs, resolves executable and repo-relative args, and matches ACP schema", () => {
  const file = writeConfig({
    mcpServers: {
      "ciyuan-admin": {
        command: "node",
        args: ["server/ciyuan-mcp.js"],
        envRefs: ["SUB2API_BASE_URL", "SUB2API_ADMIN_KEY"],
        envRefsOptional: ["FACET_CIYUAN_URL"],
      },
      disabledOne: { command: "node", args: ["server/ciyuan-mcp.js"], disabled: true },
    },
  });
  const warnings = [];
  const rows = readOperatorAcpMcpServers({
    configPath: file,
    env: { PATH: process.env.PATH, SUB2API_BASE_URL: "http://127.0.0.1:32080", SUB2API_ADMIN_KEY: "secret-key" },
    warn: (msg) => warnings.push(msg),
  });
  assert.equal(warnings.length, 0);
  assert.equal(rows.length, 1);
  const row = rows[0];
  assert.equal(row.name, "ciyuan-admin");
  assert.equal(path.isAbsolute(row.command), true); // PATH resolves to an absolute executable
  assert.deepEqual(row.args, [repoRoot("server/ciyuan-mcp.js")]);
  assert.equal("type" in row, false, "ACP 1.x stdio rows must not carry a type discriminant");
  const envMap = Object.fromEntries(row.env.map((e) => [e.name, e.value]));
  assert.deepEqual(envMap, { SUB2API_BASE_URL: "http://127.0.0.1:32080", SUB2API_ADMIN_KEY: "secret-key" });
  assert.equal(zMcpServer.safeParse(row).success, true);
});

test("skips entries whose required envRef is unset, and warns", () => {
  const file = writeConfig({
    mcpServers: {
      "needs-key": { command: "node", args: ["server/ciyuan-mcp.js"], envRefs: ["SUB2API_ADMIN_KEY"] },
    },
  });
  const warnings = [];
  const rows = readOperatorAcpMcpServers({ configPath: file, env: { PATH: process.env.PATH }, warn: (msg) => warnings.push(msg) });
  assert.deepEqual(rows, []);
  assert.match(warnings.join("\n"), /SUB2API_ADMIN_KEY/);
});

test("maps http entries with header arrays and tolerates missing/invalid config", () => {
  const file = writeConfig({
    mcpServers: {
      remote: { url: "https://mcp.example.test/mcp", headers: { Authorization: "Bearer t", "X-Test": "1" } },
    },
  });
  const rows = readOperatorAcpMcpServers({ configPath: file, env: {}, warn: () => {} });
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], {
    name: "remote",
    type: "http",
    url: "https://mcp.example.test/mcp",
    headers: [{ name: "Authorization", value: "Bearer t" }, { name: "X-Test", value: "1" }],
  });
  assert.equal(zMcpServer.safeParse(rows[0]).success, true);

  const warnings = [];
  assert.deepEqual(readOperatorAcpMcpServers({ configPath: "/definitely/not/here/mcp.json", warn: (m) => warnings.push(m) }), []);
  const badDir = fs.mkdtempSync(path.join(os.tmpdir(), "facet-acp-mcp-bad-"));
  const bad = path.join(badDir, "mcp.json");
  fs.writeFileSync(bad, "{not json");
  assert.deepEqual(readOperatorAcpMcpServers({ configPath: bad, warn: (m) => warnings.push(m) }), []);
  assert.match(warnings.join("\n"), /cannot read/);
});