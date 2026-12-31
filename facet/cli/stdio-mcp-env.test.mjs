// Run: node --test facet/cli/stdio-mcp-env.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { stdioBaseEnv, STDIO_BASE_ENV_NAMES } from "./stdio-mcp-env.mjs";

const WIN_ENV = {
  SystemRoot: "C:\\Windows",
  windir: "C:\\Windows",
  SystemDrive: "C:",
  ComSpec: "C:\\Windows\\System32\\cmd.exe",
  PATH: "C:\\facet\\node;C:\\Windows\\System32",
  TEMP: "C:\\Users\\Administrator\\AppData\\Local\\Temp",
  TMP: "C:\\Users\\Administrator\\AppData\\Local\\Temp",
  USERPROFILE: "C:\\Users\\Administrator",
  APPDATA: "C:\\Users\\Administrator\\AppData\\Roaming",
  LOCALAPPDATA: "C:\\Users\\Administrator\\AppData\\Local",
  HOMEDRIVE: "C:",
  HOMEPATH: "\\Users\\Administrator",
  // secrets that must never ride into an MCP row env
  YONGYI_TOKEN_CLAUDE_CODE: "secret-token",
  FACET_MCP_GATEWAY_KEY: "secret-key",
};

test("win32: picks the startup-critical system vars, present-only", () => {
  const out = stdioBaseEnv({ env: WIN_ENV, platform: "win32" });
  assert.equal(out.length, STDIO_BASE_ENV_NAMES.length);
  assert.deepEqual(out.find((e) => e.name === "SystemRoot"), { name: "SystemRoot", value: "C:\\Windows" });
  const partial = stdioBaseEnv({ env: { SystemRoot: "C:\\Windows", PATH: "" }, platform: "win32" });
  assert.deepEqual(partial, [{ name: "SystemRoot", value: "C:\\Windows" }], "empty values are dropped");
});

test("secrets in the env never leak into the stdio base env", () => {
  const json = JSON.stringify(stdioBaseEnv({ env: WIN_ENV, platform: "win32" }));
  assert.equal(json.includes("secret-token"), false);
  assert.equal(json.includes("secret-key"), false);
  assert.equal(json.includes("YONGYI_TOKEN"), false);
});

test("non-Windows platforms: empty (byte-compatible with env: [])", () => {
  assert.deepEqual(stdioBaseEnv({ env: WIN_ENV, platform: "darwin" }), []);
  assert.deepEqual(stdioBaseEnv({ env: WIN_ENV, platform: "linux" }), []);
});
