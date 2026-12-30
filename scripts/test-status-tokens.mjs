#!/usr/bin/env node
// ── web-design-system status token tests (harden-web-design-foundation 1.2) ──
// Pins: the six-kind mapping exists and points at the semantic alias names
// declared in globals.css; unknown/absent states resolve to `unknown`, never
// `neutral` (distinguish-unknown-status-kind); asStatusKind maps the server's
// runtime words without inventing a seventh color.
//
//   node --test scripts/test-status-tokens.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { STATUS_TOKENS, STATUS_KINDS, statusToken, asStatusKind } from "../web/src/lib/statusTokens.ts";

const css = readFileSync(
  fileURLToPath(new URL("../web/src/styles/globals.css", import.meta.url)),
  "utf8"
);

test("six kinds map to the semantic alias tokens", () => {
  assert.deepEqual([...STATUS_KINDS].sort(), ["failed", "neutral", "paused", "running", "unknown", "waiting"]);
  assert.equal(STATUS_TOKENS.running, "--color-status-running");
  assert.equal(STATUS_TOKENS.paused, "--color-status-paused");
  assert.equal(STATUS_TOKENS.failed, "--color-status-failed");
  assert.equal(STATUS_TOKENS.waiting, "--color-status-waiting");
  assert.equal(STATUS_TOKENS.unknown, "--color-status-unknown");
});

test("every mapped token is declared in the theme", () => {
  for (const kind of STATUS_KINDS) {
    const name = STATUS_TOKENS[kind].replace("--color-", "");
    assert.ok(
      new RegExp(`--color-${name}:`).test(css),
      `${STATUS_TOKENS[kind]} missing from globals.css`
    );
  }
});

test("statusToken resolves unknown input to unknown, not neutral", () => {
  assert.equal(statusToken("running"), "--color-status-running");
  assert.equal(statusToken("bogus"), "--color-status-unknown");
  assert.equal(statusToken(null), "--color-status-unknown");
  assert.equal(statusToken(undefined), "--color-status-unknown");
});

test("asStatusKind normalizes runtime words and keeps unknown separate from neutral", () => {
  assert.equal(asStatusKind("streaming"), "running");
  assert.equal(asStatusKind("parked"), "paused");
  assert.equal(asStatusKind("failing"), "failed");
  assert.equal(asStatusKind("queued"), "waiting");
  assert.equal(asStatusKind("made-up-thing"), "unknown");
  assert.equal(asStatusKind(null), "unknown");
  assert.equal(asStatusKind(undefined), "unknown");
  assert.equal(asStatusKind("stale"), "unknown");
  // Neutral is a positive read ("nothing special"), never the fallback.
  assert.equal(asStatusKind("neutral"), "unknown", "neutral is not a server word; callers pass the kind explicitly");
});
