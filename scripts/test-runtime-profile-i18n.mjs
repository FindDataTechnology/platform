#!/usr/bin/env node
// ── Runtime profile read-face i18n parity tests (runtime-profile 7.2) ──
//
// Pins that the tier badge + source labels render in every shipped locale,
// that the tier ids match the runtime-profiles table, and that every source
// the resolver can emit has a label.
//
// Run: node --test scripts/test-runtime-profile-i18n.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const LOCALES = ["en", "es", "fr", "ja", "zh-CN"];

const profiles = JSON.parse(readFileSync(join(REPO_ROOT, "lib/runtime-profiles.json"), "utf8"));
const tierIds = profiles.tiers.map((t) => t.id);

function localeData(locale) {
  return JSON.parse(readFileSync(join(REPO_ROOT, "web/src/locales", locale, "common.json"), "utf8"));
}

function valueAt(data, dotted) {
  return dotted.split(".").reduce((v, k) => v?.[k], data);
}

test("7.2 every shipped locale carries the runtime profile badge keys", () => {
  for (const locale of LOCALES) {
    const data = localeData(locale);
    for (const key of [
      "packs.detail.runtimeProfile",
      ...tierIds.map((id) => `packs.detail.runtimeProfileTiers.${id}`),
      "packs.detail.runtimeProfileSource.deploy",
      "packs.detail.runtimeProfileSource.agent",
      "packs.detail.runtimeProfileSource.pack",
      "packs.detail.runtimeProfileSource.standard",
    ]) {
      const v = valueAt(data, key);
      assert.ok(typeof v === "string" && v.trim(), `${locale}:${key} missing/empty`);
    }
  }
});

test("7.2 tier badge names match the registered tier ids", () => {
  const data = localeData("en");
  const badge = valueAt(data, "packs.detail.runtimeProfileTiers");
  assert.deepEqual(Object.keys(badge).sort(), [...tierIds].sort());
});

test("7.2 resolver source labels cover every emitted source", () => {
  // resolveServiceConfig emits one of: deploy | agent | pack | standard.
  const emittedSources = ["deploy", "agent", "pack", "standard"];
  for (const locale of LOCALES) {
    const source = valueAt(localeData(locale), "packs.detail.runtimeProfileSource");
    for (const s of emittedSources) {
      assert.ok(typeof source?.[s] === "string" && source[s].trim(), `${locale}: source ${s} label`);
    }
  }
});
