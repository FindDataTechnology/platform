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
// The payload also carries the device-pairing capability bit the 壹座 App's
// pairing probe reads (capabilities.devicePairing, same gate as the gateway:
// MP_TOKEN_SECRET set ⇒ the /api/app/* doors are live).
//
// Run: node --test facet/tide-overview-routes.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { tideConfigPayload } from "./tide-overview-routes.js";

const NO_PAIRING = { devicePairing: false };
const PAIRING = { devicePairing: true };

test("explicit deployment base wins, trailing slashes trimmed", () => {
  assert.deepEqual(tideConfigPayload({ publicBase: "https://facet.example.com/", env: {} }), {
    tideBoardUrl: "https://facet.example.com",
    capabilities: NO_PAIRING,
  });
});

test("blank base falls back to loopback with the ACTUAL bound port", () => {
  // getPort() supplies the address().port the socket holds (PORT=0 → ephemeral).
  assert.deepEqual(tideConfigPayload({ port: 3200, env: {} }), {
    tideBoardUrl: "http://127.0.0.1:3200",
    capabilities: NO_PAIRING,
  });
  assert.deepEqual(tideConfigPayload({ port: 0, env: {} }), {
    tideBoardUrl: "http://127.0.0.1:0",
    capabilities: NO_PAIRING,
  });
});

test("PAAS_BASE_URL env is honored when no explicit base is passed", () => {
  assert.deepEqual(tideConfigPayload({ port: 3200, env: { PAAS_BASE_URL: "https://hosted.example/" } }), {
    tideBoardUrl: "https://hosted.example",
    capabilities: NO_PAIRING,
  });
});

test("devicePairing mirrors the MP_TOKEN_SECRET gate (blank is not configured)", () => {
  assert.deepEqual(
    tideConfigPayload({ port: 3200, env: { MP_TOKEN_SECRET: "s3cret" } }).capabilities,
    PAIRING,
  );
  assert.deepEqual(
    tideConfigPayload({ port: 3200, env: { MP_TOKEN_SECRET: "   " } }).capabilities,
    NO_PAIRING,
  );
  assert.deepEqual(tideConfigPayload({ port: 3200, env: { MP_TOKEN_SECRET: "" } }).capabilities, NO_PAIRING);
});

test("never throws / never yields a non-object (the SPA must never 5xx-degrade)", () => {
  for (const opts of [{}, { port: null }, { publicBase: null, port: undefined, env: {} }]) {
    const out = tideConfigPayload(opts);
    assert.equal(typeof out, "object");
    assert.equal(typeof out.tideBoardUrl, "string");
    assert.ok(out.tideBoardUrl.length > 0, "empty tideBoardUrl would paint 'not connected' on a same-origin board");
    assert.equal(typeof out.capabilities?.devicePairing, "boolean");
  }
});