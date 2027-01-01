// Cross-domain trial handoff (fix-cross-domain-trial-handoff): the Studio's
// "装进工作台试用" link carries {deployCastPack, trial=1, v}. Before this fix the
// runtime domain consumed only deployCastPack — it opened the detail page, never
// installed, and dropped `v` (installing the latest version instead of the cast
// one). These pin the pure parsing/routing rules so a dropped parameter fails
// here instead of in a live walkthrough.
//
// Node's built-in type stripping lets the test import the real helper; no build.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseCrossDomainTrial,
  trialDetailPath,
  trialHandoffHref,
  recordTrial,
  readTrial,
} from "../web/src/lib/trialHandoff.ts";

test("trial link: carries the cast version so the runtime installs THAT version", () => {
  assert.equal(
    trialHandoffHref("https://run.example/", "pack-1", 3),
    "https://run.example/packs?deployCastPack=pack-1&trial=1&v=3",
  );
  // No known version → latest published version (the pre-fix behaviour, kept
  // only when the producer genuinely has no version).
  assert.equal(
    trialHandoffHref("https://run.example", "pack-1"),
    "https://run.example/packs?deployCastPack=pack-1&trial=1",
  );
});

test("parse: trial and v survive the /packs → /agents redirect", () => {
  const intent = parseCrossDomainTrial("deployCastPack=pack-1&trial=1&v=3");
  assert.deepEqual(intent, { packId: "pack-1", trial: true, version: 3 });
  // A plain deploy link is not a trial and has no cast version.
  assert.deepEqual(parseCrossDomainTrial("deployCastPack=pack-1"), {
    packId: "pack-1",
    trial: false,
    version: null,
  });
  // An absent/invalid pack id is not a handoff at all.
  assert.equal(parseCrossDomainTrial("trial=1&v=3"), null);
  assert.equal(parseCrossDomainTrial("deployCastPack=pack-1&v=nope").version, null);
});

test("detail path keeps the intent the detail page installs from", () => {
  assert.equal(trialDetailPath({ packId: "pack-1", trial: true, version: 3 }), "/agents/pack-1?trial=1&v=3");
  assert.equal(trialDetailPath({ packId: "pack-1", trial: true, version: null }), "/agents/pack-1?trial=1");
});

test("the trial record answers 「已试用 vN」 on the next visit", () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };
  try {
    assert.equal(readTrial("pack-1"), null);
    recordTrial("pack-1", 3);
    assert.equal(readTrial("pack-1"), 3);
    assert.equal(readTrial("pack-2"), null);
  } finally {
    delete globalThis.localStorage;
  }
});

test("the record never becomes a quality verdict: it stores a version, nothing else", () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };
  try {
    recordTrial("pack-1", 3);
    assert.deepEqual(JSON.parse(store.get("fd.trialedPacks")), { "pack-1": 3 });
  } finally {
    delete globalThis.localStorage;
  }
});
