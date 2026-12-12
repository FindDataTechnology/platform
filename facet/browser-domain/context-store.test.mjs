// context-store: async API, encryption at rest, persistent backend, isolation.
import test from "node:test";
import assert from "node:assert/strict";
import { createContextStore, createEnvelopeCrypto } from "./context-store.js";

test("memory backend: async get/set/has/delete round-trip", async () => {
  const s = createContextStore();
  assert.equal(await s.get("a@x", "steel"), null);
  await s.set("a@x", "steel", { cookies: "A" });
  assert.deepEqual(await s.get("a@x", "steel"), { cookies: "A" });
  assert.equal(await s.has("a@x", "steel"), true);
  await s.delete("a@x", "steel");
  assert.equal(await s.get("a@x", "steel"), null);
});

test("isolated per owner (no cross read)", async () => {
  const s = createContextStore();
  await s.set("a@x", "steel", { cookies: "A" });
  assert.equal(await s.get("b@x", "steel"), null);
});

test("encryption: stored value is ciphertext, decrypts back", async () => {
  const crypto = createEnvelopeCrypto("a-test-key-material-please-rotate");
  let storedInBackend = null;
  const backend = { async get() { return storedInBackend; }, async set(_k, v) { storedInBackend = v; }, async delete() { storedInBackend = null; } };
  const s = createContextStore({ backend, crypto });
  await s.set("a@x", "steel", { cookies: "SECRET" });
  // ciphertext at rest: the backend value must NOT contain the plaintext
  assert.equal(typeof storedInBackend, "string");
  assert.equal(storedInBackend.includes("SECRET"), false, "ciphertext does not leak plaintext");
  assert.ok(storedInBackend.startsWith("v1."), "envelope versioned");
  assert.deepEqual(await s.get("a@x", "steel"), { cookies: "SECRET" }, "decrypts back");
});

test("wrong key -> treated as absent, never a fake login", async () => {
  const k1 = createEnvelopeCrypto("key-one-material");
  let v = null;
  const backend = { async get() { return v; }, async set(_k, x) { v = x; }, async delete() { v = null; } };
  await createContextStore({ backend, crypto: k1 }).set("a@x", "steel", { cookies: "S" });
  const k2 = createEnvelopeCrypto("key-two-different");
  assert.equal(await createContextStore({ backend, crypto: k2 }).get("a@x", "steel"), null, "undecryptable = absent");
});

test("persistent backend receives the raw value; get/set use it not memory", async () => {
  const map = new Map();
  const backend = { async get(k) { return map.get(k) ?? null; }, async set(k, v) { map.set(k, v); }, async delete(k) { map.delete(k); } };
  const s = createContextStore({ backend });
  await s.set("a@x", "steel", { cookies: "A" });
  assert.equal(map.size, 1, "wrote to the backend, not a private map");
  assert.deepEqual(await s.get("a@x", "steel"), { cookies: "A" });
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createSqliteContextBackend } from "./context-store.js";

test("sqlite backend persists across a 'restart' (new instance, same file) + encrypted", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "ctx-sqlite-"));
  const file = path.join(dir, "ctx.db");
  try {
    const crypto = createEnvelopeCrypto("online-key-rotate-me");
    // instance 1 (before restart)
    await createContextStore({ backend: createSqliteContextBackend({ file }), crypto }).set("a@x", "steel", { cookies: "S" });
    // instance 2 (after a restart — same file)
    const after = await createContextStore({ backend: createSqliteContextBackend({ file }), crypto }).get("a@x", "steel");
    assert.deepEqual(after, { cookies: "S" }, "login survives restart");
    // ciphertext at rest: raw file bytes must not contain the plaintext cookie
    const raw = (await import("node:fs")).readFileSync(file);
    assert.equal(raw.includes(Buffer.from("S", "utf8")) && raw.includes(Buffer.from("cookies", "utf8")), false, "no plaintext cookie in the db file");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
