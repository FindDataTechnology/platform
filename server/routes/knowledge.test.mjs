// server/routes/knowledge —— in-process mount switch (openspec: knowledge-standalone-deploy 2.1)
//
// Real express app, real HTTP: unset PLATFORM_KNOWLEDGE_INPROC must leave no
// /api/knowledge route mounted; PLATFORM_KNOWLEDGE_INPROC=1 restores today's
// mount (negative control).
//
// Run: node --test server/routes/knowledge.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import express from "express";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "knowledge-inproc-"));
process.env.KNOWLEDGE_DIR = path.join(tmp, "knowledge");
process.env.KNOWLEDGE_SHARED_DIR = path.join(tmp, "shared");
fs.mkdirSync(process.env.KNOWLEDGE_SHARED_DIR, { recursive: true });

const { registerKnowledgeRoutes, isKnowledgeInprocEnabled } = await import("./knowledge.js");

function knowledgePaths(app) {
  const stack = app._router?.stack ?? [];
  return stack
    .map((layer) => layer.route?.path)
    .filter((p) => typeof p === "string" && p.startsWith("/api/knowledge"))
    .sort();
}

async function serve(app) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const close = () => new Promise((resolve) => server.close(resolve));
  return { base, close };
}

test("未设 PLATFORM_KNOWLEDGE_INPROC：platform 不注册 knowledge 路由（HTTP 404）", async () => {
  const app = express();
  const registered = registerKnowledgeRoutes({ app }, {});
  assert.equal(registered, false);
  const { base, close } = await serve(app);
  try {
    assert.deepEqual(knowledgePaths(app), []);
    const res = await fetch(`${base}/api/knowledge/types`);
    assert.equal(res.status, 404);
  } finally {
    await close();
  }
});

test("只有字面量 1 才开启（0 / true / 空串 / 缺省都保持关闭）", async () => {
  const off = [{}, { PLATFORM_KNOWLEDGE_INPROC: "" }, { PLATFORM_KNOWLEDGE_INPROC: "0" }, { PLATFORM_KNOWLEDGE_INPROC: "true" }, { PLATFORM_KNOWLEDGE_INPROC: "yes" }];
  for (const env of off) {
    assert.equal(isKnowledgeInprocEnabled(env), false, JSON.stringify(env));
    const app = express();
    assert.equal(registerKnowledgeRoutes({ app }, env), false, JSON.stringify(env));
    const { close } = await serve(app);
    try {
      assert.deepEqual(knowledgePaths(app), [], JSON.stringify(env));
    } finally {
      await close();
    }
  }
});

test("设 PLATFORM_KNOWLEDGE_INPROC=1：注册 fd-knowledge 路由，/api/knowledge/types 真回 JSON", async () => {
  const app = express();
  const registered = registerKnowledgeRoutes({ app }, { PLATFORM_KNOWLEDGE_INPROC: "1" });
  assert.equal(registered, true);
  const { base, close } = await serve(app);
  try {
    const paths = knowledgePaths(app);
    assert.ok(paths.includes("/api/knowledge/types"), `route table: ${paths.join(",")}`);
    assert.ok(paths.includes("/api/knowledge/search"), `route table: ${paths.join(",")}`);

    const typesRes = await fetch(`${base}/api/knowledge/types`);
    assert.equal(typesRes.status, 200);
    const typesBody = await typesRes.json();
    assert.ok(Array.isArray(typesBody.types) && typesBody.types.length > 0);

    const searchRes = await fetch(`${base}/api/knowledge/search?q=`);
    assert.equal(searchRes.status, 200);
    assert.deepEqual(await searchRes.json(), { query: "", hits: [] });
  } finally {
    await close();
  }
});