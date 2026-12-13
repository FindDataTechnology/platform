import test from "node:test";
import assert from "node:assert/strict";
import { tierHarnessForCard } from "./lib/harness-tiering.mjs";

test("declared claude small card wins (声明永远优先)", () => {
  assert.deepEqual(tierHarnessForCard({ acceptance: [{}], files: [{}], declared: "claude" }), {
    harness: "claude", via: "declared",
  });
});

test("declared doubao big card wins (声明永远优先)", () => {
  const acc = Array.from({ length: 5 }, (_, i) => ({ id: `a${i}` }));
  const files = Array.from({ length: 6 }, (_, i) => `f${i}.js`);
  assert.deepEqual(tierHarnessForCard({ acceptance: acc, files, declared: "doubao" }), {
    harness: "doubao", via: "declared",
  });
});

test("undeclared big card (acc=3) → claude tiered", () => {
  const acc = [{ id: "a1" }, { id: "a2" }, { id: "a3" }];
  assert.deepEqual(tierHarnessForCard({ acceptance: acc, files: [], declared: null }), {
    harness: "claude", via: "tiered",
  });
});

test("undeclared big card (files=4) → claude tiered", () => {
  const files = ["a.js", "b.js", "c.js", "d.js"];
  assert.deepEqual(tierHarnessForCard({ acceptance: [], files, declared: null }), {
    harness: "claude", via: "tiered",
  });
});

test("undeclared small card (acc=2, files=3) → doubao tiered (负向对照)", () => {
  const acc = [{ id: "a1" }, { id: "a2" }];
  const files = ["a.js", "b.js", "c.js"];
  assert.deepEqual(tierHarnessForCard({ acceptance: acc, files, declared: null }), {
    harness: "doubao", via: "tiered",
  });
});

test("empty card → doubao tiered (兜底)", () => {
  assert.deepEqual(tierHarnessForCard({ acceptance: [], files: [], declared: null }), {
    harness: "doubao", via: "tiered",
  });
});

test("undeclared whitespace-only declared is treated as absent", () => {
  assert.deepEqual(tierHarnessForCard({ acceptance: [], files: [], declared: "  " }), {
    harness: "doubao", via: "tiered",
  });
});