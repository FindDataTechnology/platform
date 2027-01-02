#!/usr/bin/env node
// ── tool-browser image entrypoint: the playwright-MCP sidecar (ability-cloud-split) ──
//
// The platform pod used to bake @playwright/mcp + chromium into the platform
// image and spawn the CLI as a child of server/browser-lane-service.js. After
// the split that runtime lives in its own image (docker/tool-browser.Dockerfile)
// and runs as its own container; the lane service attaches to it over the same
// streamable-HTTP → SSE boundary it always had (BROWSER_SHARED_UPSTREAM_URL).
//
// This file exists so the launch configuration stays ONE source: it imports
// lib/browser-runtime.js (the same resolveBrowserLaunchConfig/upstreamArgs the
// in-image spawn path used) and simply writes the --config file the CLI wants.
// No app code, no MCP SDK client — the CLI is the server.
//
//   node /opt/browser-runtime/docker/main.mjs            start (execs the CLI)
//   node /opt/browser-runtime/docker/main.mjs --check    print the resolved launch
//                                                   config as JSON and exit 0
//
// Env: BROWSER_MCP_CLI / PLAYWRIGHT_BROWSERS_PATH / BROWSER_CHROMIUM_PATH /
//      BROWSER_CDP_ENDPOINT / BROWSER_HEADLESS / BROWSER_SANDBOX (as before) ·
//      BROWSER_SHARED_UPSTREAM_HOST (127.0.0.1) ·
//      BROWSER_SHARED_UPSTREAM_PORT (9311) · BROWSER_SHARED_OUTPUT_ROOT.
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveBrowserLaunchConfig, upstreamArgs } from "../lib/browser-runtime.js";

const env = process.env;
const host = (env.BROWSER_SHARED_UPSTREAM_HOST || "127.0.0.1").trim();
const port = Number(env.BROWSER_SHARED_UPSTREAM_PORT || 9311);
const outputRoot = (env.BROWSER_SHARED_OUTPUT_ROOT || "").trim();

const { cli, config, error } = resolveBrowserLaunchConfig({ env, outputDir: outputRoot });
if (error) {
  console.error(`[browser-mcp] cannot start the shared playwright MCP: ${error}`);
  process.exit(1);
}

if (process.argv.includes("--check")) {
  console.log(JSON.stringify({ cli, config }, null, 2));
  process.exit(0);
}

const configDir = mkdtempSync(join(tmpdir(), "browser-mcp-"));
const configPath = join(configDir, "config.json");
writeFileSync(configPath, JSON.stringify(config));
const args = upstreamArgs({ configPath, port, outputRoot, host });
console.log(`[browser-mcp] starting shared playwright MCP on ${host}:${port} (${cli})`);

const child = spawn(process.execPath, [cli, ...args], { stdio: "inherit" });
child.on("error", (err) => {
  console.error(`[browser-mcp] spawn failed: ${err?.message || err}`);
  process.exit(1);
});
child.on("exit", (code, signal) => {
  console.error(`[browser-mcp] playwright MCP exited (code=${code ?? "null"} signal=${signal ?? "none"})`);
  process.exit(code ?? 1);
});
for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, () => {
    if (child.exitCode === null) child.kill(sig);
  });
}
