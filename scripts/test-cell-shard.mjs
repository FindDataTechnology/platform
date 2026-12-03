#!/usr/bin/env node
// ── Shard placement and override (openspec: park-platform-cells-across-nodes) ─
//
//   node --test scripts/test-cell-shard.mjs
//
// Three things are pinned here, each of which has a failure mode that is silent
// in production:
//   1. shardFor is stable and agrees with the cell directory name's hash — if it
//      did not, changing the shard count would move users' data directories.
//   2. The override survives a process restart — if it did not, a router bounce
//      would point unmigrated users at an empty directory.
//   3. An override that names a missing or unhealthy shard is an error, never a
//      reroute — rerouting serves someone else's data under this identity.

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createShardOverrides, resolveShard, shardFor } from "../gateway/shard.js";
import { userIdFor } from "../gateway/spawner.js";

// Measured once with the same hash; written down so a change to either function
// fails here rather than silently redistributing real users.
const EXPECTED = {
  "aloadtree@gmail.com": { mod2: 1, mod3: 1 },
  "platform-test@findmail.com": { mod2: 0, mod3: 0 },
  "a@b.c": { mod2: 0, mod3: 1 },
};

test("shardFor is stable for the same email", () => {
  for (const email of Object.keys(EXPECTED)) {
    assert.equal(shardFor(email, 2), shardFor(email, 2));
  }
});

test("count=1 puts everyone on shard 0", () => {
  for (const email of ["aloadtree@gmail.com", "x@y.z", "", " anyone@Example.COM "]) {
    assert.equal(shardFor(email, 1), 0);
  }
});

test("known emails land on the recorded shards", () => {
  for (const [email, want] of Object.entries(EXPECTED)) {
    assert.equal(shardFor(email, 2), want.mod2, `${email} mod 2`);
    assert.equal(shardFor(email, 3), want.mod3, `${email} mod 3`);
  }
});

test("shardFor hashes the same identity userIdFor names the directory after", () => {
  // The shard and the cell directory must come from one hash: shardFor mod 2 of
  // the same hex userIdFor produces. Assert the relationship, not just equality
  // of outputs, so a refactor that changes one and not the other fails.
  for (const email of Object.keys(EXPECTED)) {
    const hex = userIdFor(email);
    assert.equal(shardFor(email, 2), Number(BigInt("0x" + hex) % 2n));
  }
});

test("shardFor rejects a non-positive count", () => {
  assert.throws(() => shardFor("a@b.c", 0), RangeError);
  assert.throws(() => shardFor("a@b.c", -1), RangeError);
  assert.throws(() => shardFor("a@b.c", 1.5), RangeError);
});

test("email casing and whitespace do not change the shard", () => {
  assert.equal(shardFor("  AloAdTree@Gmail.com ", 2), shardFor("aloadtree@gmail.com", 2));
});

async function withOverrides(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), "shard-ovr-"));
  try {
    return await fn(path.join(dir, "overrides.json"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("an override survives a restart (a new store reads the same file)", async () => {
  await withOverrides(async (file) => {
    createShardOverrides({ file }).set("aloadtree@gmail.com", 0);
    // A fresh instance stands in for a router process restart.
    assert.equal(createShardOverrides({ file }).get("ALOADTREE@gmail.com"), 0);
  });
});

test("the override file is written atomically enough to re-read", async () => {
  await withOverrides(async (file) => {
    const o = createShardOverrides({ file });
    o.set("a@b.c", 1);
    o.set("x@y.z", 1);
    const doc = JSON.parse(await readFile(file, "utf8"));
    assert.deepEqual(doc, { "a@b.c": 1, "x@y.z": 1 });
  });
});

test("a corrupt override file routes by hash rather than wedging", async () => {
  await withOverrides(async (file) => {
    const { writeFile } = await import("node:fs/promises");
    await writeFile(file, "{not json");
    const o = createShardOverrides({ file });
    assert.equal(o.get("a@b.c"), null);
    assert.equal(resolveShard("a@b.c", { count: 2, overrides: o }).shard, shardFor("a@b.c", 2));
  });
});

test("an override naming a missing shard is an error, not a reroute", async () => {
  await withOverrides(async (file) => {
    const o = createShardOverrides({ file });
    o.set("a@b.c", 5); // only 2 shards exist
    const r = resolveShard("a@b.c", { count: 2, overrides: o });
    assert.equal(r.error, "shard_missing");
    assert.equal(r.shard, 5);
    assert.match(r.detail, /only 2 shard/);
  });
});

test("an override pointing at an unhealthy shard is an error, not a reroute", async () => {
  await withOverrides(async (file) => {
    const o = createShardOverrides({ file });
    o.set("a@b.c", 1);
    const r = resolveShard("a@b.c", { count: 2, overrides: o, healthy: (s) => s !== 1 });
    assert.equal(r.error, "shard_unhealthy");
    // It must NOT have silently fallen back to the hashed shard.
    assert.equal(r.shard, 1);
  });
});

test("without an override the shard comes from the hash and is marked as such", async () => {
  await withOverrides(async (file) => {
    const o = createShardOverrides({ file });
    const r = resolveShard("aloadtree@gmail.com", { count: 2, overrides: o });
    assert.deepEqual(r, { shard: 1, viaOverride: false });
  });
});

test("an override wins over the hash", async () => {
  await withOverrides(async (file) => {
    const o = createShardOverrides({ file });
    o.set("aloadtree@gmail.com", 0); // hash says 1
    const r = resolveShard("aloadtree@gmail.com", { count: 2, overrides: o });
    assert.deepEqual(r, { shard: 0, viaOverride: true });
  });
});

test("removing an override restores hash routing", async () => {
  await withOverrides(async (file) => {
    const o = createShardOverrides({ file });
    o.set("aloadtree@gmail.com", 0);
    assert.equal(o.remove("aloadtree@gmail.com"), true);
    assert.equal(o.remove("aloadtree@gmail.com"), false);
    assert.equal(resolveShard("aloadtree@gmail.com", { count: 2, overrides: o }).viaOverride, false);
  });
});
