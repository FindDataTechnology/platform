#!/usr/bin/env node
// ── 凭据表查询测试（change converge-line-identity-and-keys，任务 5.1）─────────
//
// 这一刀把三条并行的 if 链（connected / missingReason / panel）收进每行字段。
// 判据是**行为逐字节不变**：
//   - 每条在册 ref 的三个查询返回原值；
//   - 未在表里的名字仍落 registry 默认；
//   - connector 的 panel 仍是 "registry"（现状缺陷的记录，不是设计意图——
//     修它会改行为，需单独一条）。
//
//   node --test --test-concurrency=1 scripts/test-credential-ref-table.mjs

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const tmpRoot = mkdtempSync(path.join(tmpdir(), "credential-ref-table-"));
process.env.DB_PATH = path.join(tmpRoot, "app.db");
process.env.PLATFORM_DATA_DIR = path.join(tmpRoot, "data");
delete process.env.FEDERATED_REF_ENABLED;

const db = await import("../db.js");
await db.initDb();

const refs = await import("../credential-refs.js");
const paperTrading = await import("../paper-trading-credentials.js");
const registry = await import("../registry-credentials.js");

test.after(() => rmSync(tmpRoot, { recursive: true, force: true }));

const REGISTRY_REASON = "connect the MCP market first — no live registry credential";

// ref 名 → [panel, missingReason]
const EXPECTED = {
  registry: ["registry", REGISTRY_REASON],
  connector: ["registry", REGISTRY_REASON], // 现状：无自己的条目，落 registry 默认
  "facet-market": ["facet-market", "pair the facet market first — no live market credential"],
  "paper-trading": [
    "paper-trading",
    "connect the paper-trading service first — no live paper-trading credential",
  ],
  "wire-customer": ["line-wire-customer", "connect your wire line first — no live wire credential"],
  lex: ["line-lex", "connect your lex line first — no live lex credential"],
  "wanxing-caller": ["ciyuan-account", "connect your Wanxing caller key first — no live caller credential"],
  chatwoot: ["chatwoot", "connect your Chatwoot account first — no live Chatwoot credential"],
};

test("每条在册 ref 都在表里，且三个查询返回原值", () => {
  for (const [refName, [panel, reason]] of Object.entries(EXPECTED)) {
    assert.equal(refs.knownRef(refName), true, `${refName} 应在册`);
    assert.equal(refs.connectPanelForRef(refName), panel, `${refName} 的 panel`);
    assert.equal(refs.credentialMissingReason(refName), reason, `${refName} 的缺凭据话术`);
    assert.equal(
      refs.connectPathForRef(refName),
      `/settings/connections?panel=${panel}`,
      `${refName} 的深链`,
    );
  }
});

test("未在表里的名字仍落 registry 默认（与 KNOWN_CONNECT_PANELS 时代一致）", () => {
  assert.equal(refs.connectPanelForRef("wanxing-deployer"), "registry");
  assert.equal(refs.connectPanelForRef("nope"), "registry");
  assert.equal(refs.credentialMissingReason("nope"), REGISTRY_REASON);
  // 未知名字不参与连接判定时也不该抛
  assert.equal(refs.credentialConnected("nope", "nobody@example.com"), false);
});

test("connected 走各自 resolver：paper-trading 粘贴后即为真", () => {
  const email = "paper@example.com";
  assert.equal(refs.credentialConnected("paper-trading", email), false);
  paperTrading.store({ email, token: "fdt_paste_1" });
  assert.equal(refs.credentialConnected("paper-trading", email), true);
});

test("connected 的默认落点仍是 registry（表里没写 connected 的条目）", () => {
  const email = "conn@example.com";
  // connector 自己没写 connected → 落 registry（现状），故两者必须一致
  assert.equal(refs.credentialConnected("connector", email), false);
  assert.equal(
    refs.credentialConnected("connector", email),
    registry.status(email).connected,
    "connector 的 connected 必须与 registry 起点一致（现状）",
  );
});
