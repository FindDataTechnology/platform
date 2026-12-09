// Wiring gate (openspec: wire-app-session-sharing, task 3.2): the history
// drawer must actually issue share requests through the shared core client —
// deleting the api binding or the row action from the component turns these
// assertions red instead of silently shipping a no-op button.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";

// Core's sources import each other extensionless (the bundlers add .ts); Node's
// type stripping does not. A narrow resolve hook lets this test load the REAL
// shared client and assert the endpoint contract instead of re-declaring it.
registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (err) {
      if (!/^\.{1,2}\//.test(specifier) || !context.parentURL?.endsWith(".ts")) throw err;
      return nextResolve(`${specifier}.ts`, context);
    }
  },
});

const coreHttp = await import("../../packages/core/src/api/http.ts");
const coreShare = await import("../../packages/core/src/api/share-api.ts");

const ROOT = path.resolve(import.meta.dirname, "../src");
const drawer = readFileSync(path.join(ROOT, "components/HistoryDrawer.tsx"), "utf8");
const zh = JSON.parse(readFileSync(path.join(ROOT, "i18n/zh-CN.json"), "utf8"));
const en = JSON.parse(readFileSync(path.join(ROOT, "i18n/en.json"), "utf8"));

test("drawer imports create/list/revoke from the shared core (no parallel path)", () => {
  const imports = drawer.match(/import\s*\{([^}]*)\}\s*from\s*"@platform\/core"/s);
  assert.ok(imports, "HistoryDrawer imports from @platform/core");
  for (const name of ["createShare", "listShares", "revokeShare"]) {
    assert.match(imports[1], new RegExp(`\\b${name}\\b`), `${name} comes from the shared share API`);
  }
  assert.ok(!drawer.includes("/api/share"), "no hand-rolled share endpoint — core owns the routes");
});

test("the share flow is wired to those core calls", () => {
  assert.match(drawer, /createShareFlow\s*\(/, "the drawer uses the tested share flow");
  assert.match(
    drawer,
    /api:\s*\{\s*createShare,\s*listShares,\s*revokeShare\s*\}/,
    "the flow's api is the core client (removing a binding removes the request)",
  );
});

test("the row's share action mints a token for that session", () => {
  assert.match(drawer, /flow\.share\(\{\s*id:\s*item\.id/, "row ↗ calls flow.share with the row's session id");
  assert.match(drawer, /Clipboard\.setStringAsync\(url\)/, "success copies the link");
  assert.match(drawer, /testID=\{`share-\$\{item\.id\}`\}/, "the row action is addressable for e2e");
});

test("revoke is confirmed before the DELETE and uses the same flow", () => {
  assert.match(drawer, /Alert\.alert\(t\("history\.shares\.revokeTitle"\)/, "second confirmation before revoke");
  assert.match(drawer, /flow\.revoke\(share\.token\)/, "confirmed revoke goes through the flow");
});

test("the shared client speaks the gateway's /api/share contract", async () => {
  const calls = [];
  coreHttp.configureHttp({
    baseUrl: "https://inst.example.com",
    headers: () => ({ authorization: "Bearer test-token" }),
    transport: async (url, init) => {
      calls.push({ url, method: init?.method ?? "GET", body: init?.body, headers: init?.headers });
      const body =
        init?.method === "POST"
          ? { token: "tok-1", url: "/share/tok-1" }
          : init?.method === "DELETE"
            ? { ok: true }
            : { shares: [] };
      return { ok: true, status: 200, statusText: "OK", json: async () => body };
    },
  });

  await coreShare.createShare("sess-1");
  await coreShare.listShares();
  await coreShare.revokeShare("tok/1");

  assert.deepEqual(
    calls.map((c) => [c.url, c.method]),
    [
      ["https://inst.example.com/api/share", "POST"],
      ["https://inst.example.com/api/share", "GET"],
      ["https://inst.example.com/api/share/tok%2F1", "DELETE"],
    ],
    "create/list/revoke ride the same /api/share routes web and the MP use",
  );
  assert.equal(calls[0].body, '{"sessionId":"sess-1"}', "create posts the session id");
  assert.equal(calls[0].headers.authorization, "Bearer test-token", "create is authenticated");
});

test("every key the drawer asks for resolves in both bundles", () => {
  // A missing key renders as the bare "history.shares.revokeTitle" string in
  // production — the alert would ship with a raw key and no test would notice.
  const keys = [...new Set([...drawer.matchAll(/\bt\(\s*"([^"]+)"/g)].map((m) => m[1]))];
  assert.ok(keys.length > 10, "the scan parses the drawer's t() calls");
  for (const [locale, bundle] of [["zh-CN", zh], ["en", en]]) {
    for (const key of keys) {
      const value = key.split(".").reduce((node, part) => (node == null ? node : node[part]), bundle);
      assert.equal(typeof value, "string", `${locale} is missing ${key}`);
    }
  }
});

test("share copy exists in both locales", () => {
  const wanted = [
    "title",
    "loading",
    "empty",
    "revoke",
    "revoking",
    "revokeTitle",
    "revokeBody",
    "copied",
    "createFailed",
    "copyFailed",
    "loadFailed",
    "revoked",
    "revokeFailed",
  ];
  assert.deepEqual(Object.keys(zh.history.shares).sort(), [...wanted].sort());
  assert.deepEqual(Object.keys(en.history.shares).sort(), [...wanted].sort());
  assert.equal(typeof zh.history.share, "string");
  assert.equal(typeof en.history.share, "string");
});
