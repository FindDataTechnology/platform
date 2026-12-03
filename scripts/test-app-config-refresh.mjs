// declared-surface-freshness: after `catalog_changed`, the cached resolved
// layout (including pack-declared nav entries) must be refetched in-session.
// The store is DOM-free (web/src/lib/app-config-store.ts), so node --test
// drives the exact sequence the App.tsx effect runs.
//
// Run: node --test scripts/test-app-config-refresh.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { getAppConfig, loadAppConfig, refreshAppConfig, subscribeAppConfig } from "../web/src/lib/app-config-store.ts";

const body = (declared) => ({
  documentsEnabled: true,
  resolvedLayout: { nav: ["chat"], settings: [], agentsTabs: [], landing: "/chat", declared },
});

function stubFetch(impl) {
  globalThis.fetch = impl;
}

test("catalog_changed refetches the layout so a declared surface appears without reload", async () => {
  stubFetch(async () => ({ json: async () => body([]) }));
  const boot = await loadAppConfig();
  assert.deepEqual(boot.resolvedLayout?.declared, []);

  let notified = 0;
  const unsubscribe = subscribeAppConfig(() => notified++);

  stubFetch(async () => ({
    json: async () => body([{ container: "nav", slug: "knowledge", i18nKey: "nav.knowledge", testId: "nav-knowledge" }]),
  }));
  await refreshAppConfig();

  const declared = getAppConfig().resolvedLayout.declared;
  assert.equal(declared.length, 1);
  assert.equal(declared[0].slug, "knowledge");
  assert.equal(notified, 1, "subscribers (Sidebar, route gate) re-render on the refresh");
  unsubscribe();
});

test("uninstall drops the declared surface the same way", async () => {
  stubFetch(async () => ({
    json: async () => body([{ container: "nav", slug: "knowledge", i18nKey: "nav.knowledge", testId: "nav-knowledge" }]),
  }));
  await loadAppConfig();
  assert.equal(getAppConfig().resolvedLayout.declared.length, 1);

  stubFetch(async () => ({ json: async () => body([]) }));
  await refreshAppConfig();
  assert.deepEqual(getAppConfig().resolvedLayout.declared, []);
});

test("a failed refresh keeps the previous layout (must not blank the nav)", async () => {
  stubFetch(async () => ({
    json: async () => body([{ container: "nav", slug: "memory", i18nKey: "nav.memory", testId: "nav-memory" }]),
  }));
  await loadAppConfig();
  const before = getAppConfig().resolvedLayout;

  stubFetch(async () => {
    throw new Error("upstream down");
  });
  await refreshAppConfig();
  assert.deepEqual(getAppConfig().resolvedLayout, before);
});

test("the refresh fetch carries a non-zero timeout (AbortSignal.timeout(0) aborts immediately)", async () => {
  let signal;
  stubFetch(async (_url, init) => {
    signal = init?.signal;
    return { json: async () => body([]) };
  });
  await loadAppConfig();
  assert.ok(signal, "fetch was called with a signal");
  assert.equal(signal.aborted, false);
});

test("the App shell wires catalog_changed to the refresh", () => {
  // The store refreshes correctly; this pins that the one caller keeps calling
  // it. Removing the call is the exact regression this change fixes.
  const src = readFileSync(new URL("../web/src/App.tsx", import.meta.url), "utf8");
  const effect = src.slice(src.indexOf("if (catalogVersion === 0) return;"));
  assert.match(effect.slice(0, 300), /void refreshAppConfig\(\);/);
});
