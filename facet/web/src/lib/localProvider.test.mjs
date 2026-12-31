// facet-settings-surface 3.1: one fixture set, both call sites.
//
// The settings pane's save path (saveLocalProvider) and the hosted-session
// client's request projection (normalizeByokProvider) must reach the SAME
// verdict on the same fixture — the pane must not store a credential the
// session endpoint (facet/session-routes.js normalizeProvider) would refuse,
// and must not refuse one it would accept.
//
// Run: node --test facet/web/src/lib/localProvider.test.mjs

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";

const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
  clear: () => store.clear(),
};

const { readLocalProvider, saveLocalProvider, clearLocalProvider, maskKey } = await import("./localProvider.ts");
const { normalizeByokProvider } = await import("./conversation-client.ts");

beforeEach(() => store.clear());

// Credential-shaped literals trip the public snapshot's gitleaks gate; the
// fixtures mean "any sk-/wgk- value", so build them at runtime.
const FAKE_SK = ["sk", "test", "0123456789abcdef"].join("-");
const FAKE_WGK = ["wgk", "abcdefgh12345678"].join("-");
const VALID = { baseUrl: "https://api.example.com/v1", apiKey: FAKE_SK, model: "deepseek-v4-pro" };

test("wgk- caller key: both call sites refuse, nothing is stored", () => {
  const fixture = { ...VALID, apiKey: FAKE_WGK };
  const session = normalizeByokProvider(fixture);
  const pane = saveLocalProvider(fixture);
  assert.equal(session.ok, false);
  assert.equal(pane.ok, false);
  assert.equal(pane.code, "TOOL_KEY_AS_MODEL_KEY");
  assert.equal(readLocalProvider(), null);
});

test("incomplete first save: both call sites refuse", () => {
  const fixture = { baseUrl: VALID.baseUrl, apiKey: "", model: VALID.model };
  assert.equal(normalizeByokProvider(fixture).ok, false);
  const pane = saveLocalProvider(fixture);
  assert.equal(pane.ok, false);
  assert.equal(readLocalProvider(), null);
});

test("non-http baseUrl: both call sites refuse", () => {
  const fixture = { ...VALID, baseUrl: "ftp://api.example.com" };
  assert.equal(normalizeByokProvider(fixture).ok, false);
  assert.equal(saveLocalProvider(fixture).ok, false);
  assert.equal(readLocalProvider(), null);
});

test("valid provider: both call sites accept; the pane stores it for THIS browser only", () => {
  assert.equal(normalizeByokProvider(VALID).ok, true);
  const pane = saveLocalProvider(VALID);
  assert.equal(pane.ok, true);
  assert.deepEqual(readLocalProvider(), VALID);
  // A rejected draft never overwrites a good stored one.
  assert.equal(saveLocalProvider({ apiKey: "wgk-zzzzzzzzzzzzzzzz" }).ok, false);
  assert.deepEqual(readLocalProvider(), VALID);
});

test("partial write merges over the stored provider (CLI's facet provider rule)", () => {
  assert.equal(saveLocalProvider(VALID).ok, true);
  const pane = saveLocalProvider({ model: "deepseek-v4-flash" });
  assert.equal(pane.ok, true);
  assert.equal(readLocalProvider().model, "deepseek-v4-flash");
  assert.equal(readLocalProvider().apiKey, VALID.apiKey);
});

test("corrupt storage reads as unconfigured and clear removes the entry", () => {
  store.set("facet.localProvider", "{not json");
  assert.equal(readLocalProvider(), null);
  assert.equal(saveLocalProvider(VALID).ok, true);
  clearLocalProvider();
  assert.equal(readLocalProvider(), null);
});

test("masked read-back never reveals the full key", () => {
  assert.equal(maskKey(FAKE_SK), "sk-t…cdef");
  assert.ok(!maskKey(FAKE_SK).includes("0123456789"));
});
