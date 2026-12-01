// environment-registry-read —— 从持久 cell 注册表读环境清单
// (openspec: virtualized-agent-environments, task 1.1b)
//
// Run: node --test lib/environment-registry-read.test.js

import assert from "node:assert/strict";
import { test } from "node:test";

const { readEnvironmentInventory } = await import("./environment-registry-read.js");

test("从 registry.all() 产出环境清单（hot=state running，按 envId 排序）", () => {
  const registry = {
    all: () => [
      { cellId: "b", ownerEmail: "u1", state: "running", lastFootprintBytes: 200 * 1024 * 1024 },
      { cellId: "a", ownerEmail: "u1", state: "unbound" },
    ],
  };
  const out = readEnvironmentInventory(registry);
  assert.deepEqual(out.map((e) => e.envId), ["a", "b"]);
  assert.equal(out.find((e) => e.envId === "b").hot, true);
  assert.equal(out.find((e) => e.envId === "a").hot, false);
});

test("缺 registry 或 all() 缺失时返回空清单，不炸", () => {
  assert.deepEqual(readEnvironmentInventory(null), []);
  assert.deepEqual(readEnvironmentInventory({}), []);
  assert.deepEqual(readEnvironmentInventory({ all: () => null }), []);
});
