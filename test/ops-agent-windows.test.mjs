// scripts/ops-agent —— Windows 采集面的解析器（POSIX 上也能跑，纯函数不碰机器）
// Windows 机器没有 df/ps，用 CIM 与 Get-Process；这里只测解析，真机行为由 win 节点上报验证。
//
// Run: node --test test/ops-agent-windows.test.mjs

import assert from "node:assert/strict";
import { test } from "node:test";

const { parseWindowsDisk } = await import("../scripts/ops-agent.mjs");

test("parseWindowsDisk：CIM 的 Size/FreeSpace → usedPct（十进制 GB 不参与换算）", () => {
  const raw = JSON.stringify({ DeviceID: "C:", Size: 512_000_000_000, FreeSpace: 64_000_000_000 });
  const out = parseWindowsDisk(raw);
  assert.equal(out.subject, "C:");
  assert.equal(out.usedPct, 88);
  assert.equal(out.availKB, Math.round(64_000_000_000 / 1024));
});

test("parseWindowsDisk：采不到就 null，不编一个 0% 出来", () => {
  assert.equal(parseWindowsDisk(null), null);
  assert.equal(parseWindowsDisk(""), null);
  assert.equal(parseWindowsDisk("不是 json"), null);
  assert.equal(parseWindowsDisk(JSON.stringify({ Size: 0, FreeSpace: 0 })), null);
});
