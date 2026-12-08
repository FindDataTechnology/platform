#!/usr/bin/env node
// fix-roster-connectstate-producer — the `debug/toolRegistry.connectState`
// report must be populated by whatever is actually mounted, keyed by server.
//
// The report used to be gated on the cordis registry entry's `name` being
// "@deepseek-ai/dsh-mcp-client". cordis registers each plugin under its
// callback's function name (`name: callback.name`), so that comparison never
// matched and every runtime was skipped: `connectState: {}` in production even
// with ten servers mounted. The only filter that is allowed to decide is the
// package's own `connectionStatusIn(fiber) === undefined` — it answers "is this
// fiber an mcp-client connection?" without asking about registry naming.
//
//   node --test scripts/test-preset-bridge-connectstate.mjs

import { test } from "node:test";
import assert from "node:assert/strict";

const { PlatformSdkServer } = await import("../dsh-profile-template/platform-preset-bridge.js");

const connected = () => ({
  current: () => ({ state: "connected", attempt: 0, toolCount: 6, connectedAt: 1 }),
  closure: () => ({ closeConfirmed: true }),
});

test("connectState is non-empty when the registry entry is NOT named after the package", () => {
  // Shaped like a real cordis registry entry: `name` is the plugin callback's
  // function name, never the npm package name.
  const registry = new Map([
    [
      "mcpRowsCallback",
      { name: "installMcpRows", fibers: [{ config: { serverName: "fd-commitment-registry" } }] },
    ],
  ]);
  const out = PlatformSdkServer.collectConnectState(registry, connected);
  assert.deepEqual(Object.keys(out), ["fd-commitment-registry"]);
  assert.equal(out["fd-commitment-registry"].state, "connected");
  assert.equal(out["fd-commitment-registry"].toolCount, 6);
});

test("negative: fibers the mcp-client does not know are never collected", () => {
  const registry = new Map([
    [
      "mixed",
      {
        name: "whatever",
        fibers: [
          { config: { serverName: "fd-commitment-registry" }, ctx: { fiber: { id: "mcp" } } },
          // A non mcp-client fiber that happens to carry a serverName-looking
          // config — unknown to connectionStatusIn, therefore skipped.
          { config: { serverName: "not-an-mcp-server" }, ctx: { fiber: { id: "other" } } },
          // An mcp-client fiber with no serverName is not addressable either.
          { config: {}, ctx: { fiber: { id: "anon" } } },
        ],
      },
    ],
  ]);
  const identify = (fiber) => (fiber.ctx?.fiber?.id === "mcp" ? connected() : undefined);
  const out = PlatformSdkServer.collectConnectState(registry, identify);
  assert.deepEqual(Object.keys(out), ["fd-commitment-registry"]);
});

test("disconnected servers report lastError, and an unconfirmed close is surfaced", () => {
  const registry = new Map([
    [
      "rows",
      {
        fibers: [
          { config: { serverName: "fd-commitment-registry" } },
          { config: { serverName: "actions" } },
        ],
      },
    ],
  ]);
  const identify = (fiber) =>
    fiber.config.serverName === "fd-commitment-registry"
      ? connected()
      : {
          current: () => ({ state: "failed", attempt: 200, lastError: "server is disconnected" }),
          closure: () => ({ closeConfirmed: false }),
        };
  const out = PlatformSdkServer.collectConnectState(registry, identify);
  assert.equal(out.actions.state, "failed");
  assert.equal(out.actions.lastError, "server is disconnected");
  assert.equal(out.actions.closeConfirmed, false);
  assert.equal(out["fd-commitment-registry"].closeConfirmed, undefined);
});

test("filter narrows by server name; empty/absent registry still yields {}", () => {
  const registry = new Map([
    ["rows", { fibers: [{ config: { serverName: "fd-commitment-registry" } }, { config: { serverName: "actions" } }] }],
  ]);
  assert.deepEqual(Object.keys(PlatformSdkServer.collectConnectState(registry, connected, "commit")), [
    "fd-commitment-registry",
  ]);
  assert.deepEqual(PlatformSdkServer.collectConnectState(undefined, connected), {});
  assert.deepEqual(PlatformSdkServer.collectConnectState(new Map(), connected), {});
});