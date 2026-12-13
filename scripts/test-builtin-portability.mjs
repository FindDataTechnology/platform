#!/usr/bin/env node
// ── Builtin portability gate (unify-builtin-capability-inventory 4.1) ───────
//
// A platform-only builtin cannot be bound by a third-party harness. Warn by
// default (measure existing fleet packs), enforce on demand.
//
//   node scripts/test-builtin-portability.mjs

import assert from "node:assert/strict";
import { test } from "node:test";

const { validatePackManifest, builtinPortabilityHits } = await import("../lib/pack-manifest.js");

const BASE = {
  name: "舰队-产品",
  description: "d",
  tags: ["舰队"],
  skills: [{ name: "s", description: "d", content: "# v1\nx" }],
  agents: [{ id: "a", name: "a", persona: "p" }],
};

test("a platform-only ref with default (all-install) targets is a hit", () => {
  const hits = builtinPortabilityHits({ ...BASE, mcpServers: [{ registryName: "fleet" }] });
  assert.equal(hits.length, 1);
  assert.equal(hits[0].ref, "fleet");
  assert.ok(hits[0].hosts.includes("claude-code"));
});

test("NEGATIVE: a portable builtin is not a hit", () => {
  assert.deepEqual(builtinPortabilityHits({ ...BASE, mcpServers: [{ registryName: "chatwoot" }] }), []);
});

test("NEGATIVE: a pack declaring only the platform host does not hit", () => {
  const hits = builtinPortabilityHits({ ...BASE, harnesses: ["dsh"], mcpServers: [{ registryName: "fleet" }] });
  assert.deepEqual(hits, []);
});

test("explicit third-party install targets are named", () => {
  const hits = builtinPortabilityHits({ ...BASE, harnesses: ["claude-code"], mcpServers: [{ registryName: "fleet" }] });
  assert.equal(hits.length, 1);
  assert.deepEqual(hits[0].hosts, ["claude-code"]);
});

test("warn mode (default) does not fail validation", () => {
  delete process.env.PACK_BUILTIN_PORTABILITY_GATE;
  const errs = validatePackManifest({ ...BASE, mcpServers: [{ registryName: "fleet" }] });
  assert.ok(!errs.some((e) => e.code === "BUILTIN_NOT_PORTABLE"));
});

test("enforce mode fails validation with the offending ref", () => {
  process.env.PACK_BUILTIN_PORTABILITY_GATE = "enforce";
  try {
    const errs = validatePackManifest({ ...BASE, mcpServers: [{ registryName: "fleet" }] });
    assert.ok(errs.some((e) => e.code === "BUILTIN_NOT_PORTABLE" && e.error.includes("fleet")));
  } finally {
    delete process.env.PACK_BUILTIN_PORTABILITY_GATE;
  }
});
