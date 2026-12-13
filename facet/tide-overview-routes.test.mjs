// tideConfigPayload — same-origin discovery for the local-first board
// (openspec: tide-portable-onboarding 3.3).
//
// The SPA reads /api/config once at boot; an empty tideBoardUrl paints the
// honest "not connected" block. A local `facet dashboard` serves both the SPA
// and /api/tide/* from ONE process, so the right answer is this service's own
// base. The regression this pins: PORT=0 binds an ephemeral port — advertising
// the configured 0 would point the board at nowhere (the same lie the
// listening log carried until it printed address().port).
//
// Run: node --test facet/tide-overview-routes.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { tideConfigPayload } from "./tide-overview-routes.js";

test("explicit deployment base wins, trailing slashes trimmed", () => {
  assert.deepEqual(tideConfigPayload({ publicBase: "https://facet.example.com/" }), {
    tideBoardUrl: "https://facet.example.com",
  });
});

test("blank base falls back to loopback with the ACTUAL bound port", () => {
  // getPort() supplies the address().port the socket holds (PORT=0 → ephemeral).
  assert.deepEqual(tideConfigPayload({ port: 3200 }), { tideBoardUrl: "http://127.0.0.1:3200" });
  assert.deepEqual(tideConfigPayload({ port: 0, env: {} }), { tideBoardUrl: "http://127.0.0.1:0" });
});

test("PAAS_BASE_URL env is honored when no explicit base is passed", () => {
  assert.deepEqual(tideConfigPayload({ port: 3200, env: { PAAS_BASE_URL: "https://hosted.example/" } }), {
    tideBoardUrl: "https://hosted.example",
  });
});

test("never throws / never yields a non-object (the SPA must never 5xx-degrade)", () => {
  for (const opts of [{}, { port: null }, { publicBase: null, port: undefined, env: {} }]) {
    const out = tideConfigPayload(opts);
    assert.equal(typeof out, "object");
    assert.equal(typeof out.tideBoardUrl, "string");
    assert.ok(out.tideBoardUrl.length > 0, "empty tideBoardUrl would paint 'not connected' on a same-origin board");
  }
});
