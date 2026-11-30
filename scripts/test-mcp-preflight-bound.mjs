// Bounded MCP preflight (openspec: copilot-wake-latency 4.2).
//
//   node --test scripts/test-mcp-preflight-bound.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { probeHttpServers } from "../mcp-preflight.js";

const entry = (i) => ({
  config: { serverName: `s${i}`, transport: "streamable-http", url: `http://127.0.0.1:9/${i}`, headers: {} },
});

test("never runs more probes than the cap, and probes every server", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const probed = [];
  const fetchImpl = async () => {
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 25));
    inFlight -= 1;
    return {
      ok: false,
      status: 503,
      headers: { get: () => null },
      text: async () => "",
    };
  };
  const entries = Array.from({ length: 7 }, (_, i) => entry(i));
  const out = await probeHttpServers(entries, { fetchImpl, concurrency: 3, timeoutMs: 500 });
  assert.equal(out.length, 7, "every server reports");
  assert.ok(maxInFlight <= 3, `cap respected (max ${maxInFlight})`);
});
