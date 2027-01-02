#!/usr/bin/env node
// 平台镜像拆薄闸门（ability-cloud-split 2.1 / 2.2）——静态红绿判据，不需要 docker。
//
// 三件事必须同时成立，缺一即红：
//   1. 根 Dockerfile 的「指令」（剥掉注释后的逻辑指令）里，再也没有 harness 运行时
//      （/opt/dsh、/opt/harness-acp*）与浏览器运行时（/opt/browser-mcp、chromium
//      install-deps、@playwright/mcp …）的安装 / COPY / ENV —— 它们各自镜像化；
//   2. 拆薄只拆运行时：控制面（gateway / server / 静态资源 / office 层 / /app 依赖树
//      prune）必须还在 —— 防止「拆薄做成了少装」；
//   3. docker/image-budgets.json 的 platform-api 350MB 预算 enforced:true，且
//      scripts/image-size-budget.mjs 的 evaluate() 对「拆薄前的 1196.2MB」如实判红、
//      对 ≤350MB 判绿、对 forbid 路径命中判红 —— 预算闸有牙；
//   4. 两条 CI 工作流（image-build-check / image-publish）都接上了拆薄烟测 +
//      体积闸（--scope platform-api），且不再调用来要 /opt/dsh 的旧烟测。

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { evaluate } from "./image-size-budget.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");

/** Dockerfile 的「指令」序列：剥掉整行注释，把 `\` 续行并成一条。 */
function instructions(text) {
  const lines = text.split(/\r?\n/).filter((l) => !l.trim().startsWith("#"));
  const out = [];
  let cur = "";
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!cur && line.trim() === "") continue;
    if (line.endsWith("\\")) {
      cur += `${line.slice(0, -1)} `;
      continue;
    }
    out.push((cur + line).trim());
    cur = "";
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

const dockerfile = read("Dockerfile");
const ins = instructions(dockerfile);
const budgets = JSON.parse(read("docker/image-budgets.json"));

test("A1 拆薄：Dockerfile 指令里没有 harness / 浏览器运行时的安装、COPY、ENV", () => {
  const forbidden = [
    [/\/opt\/dsh(-home)?\b/, "dsh 运行时 (/opt/dsh, /opt/dsh-home)"],
    [/\/opt\/harness-acp(-opencode)?\b/, "ACP harness 运行时 (/opt/harness-acp*)"],
    [/\/opt\/browser-mcp\b/, "浏览器运行时 (/opt/browser-mcp)"],
    [/install-deps/, "playwright install-deps chromium 系统库"],
    [/@playwright\/mcp/, "@playwright/mcp 安装"],
    [/@zed-industries\/claude-code-acp|@google\/gemini-cli|@qwen-code\/qwen-code|opencode-ai@/, "harness npm 包安装"],
    [/^\s*ENV\b.*\b(DSH_BIN|BROWSER_MCP_CLI|PLAYWRIGHT_BROWSERS_PATH|BROWSER_RUNTIME_PATH|DSH_HOME)=/, "运行时 ENV (DSH_BIN/BROWSER_MCP_CLI/…)"],
  ];
  const hits = [];
  for (const inst of ins) {
    for (const [re, what] of forbidden) {
      if (re.test(inst)) hits.push(`${what}: ${inst.slice(0, 120)}`);
    }
  }
  assert.deepEqual(hits, [], "platform 镜像仍在烘 harness/浏览器运行时（拆薄未完成）");
});

test("A2 拆薄只拆运行时：控制面（gateway / server / 静态资源 / office / prune）必须还在", () => {
  const has = (re) => ins.some((i) => re.test(i));
  assert.ok(has(/^CMD \["node", "scripts\/start\.js"\]/), "默认 CMD（server 控制面）丢了");
  assert.ok(has(/^EXPOSE 3000/), "EXPOSE 3000 丢了");
  assert.ok(has(/\/app\/gateway \.\/gateway/), "gateway/（线上 platform 入口）没被 COPY");
  assert.ok(has(/\/app\/server \.\/server/), "server/ 没被 COPY");
  assert.ok(has(/\/app\/web\/dist \.\/web\/dist/), "web/dist 没被 COPY");
  assert.ok(has(/\/app\/\*\.js \.\//), "根 .js（server.js 等）没被 COPY");
  assert.ok(has(/\/app\/lib \.\/lib/), "lib/ 没被 COPY");
  assert.ok(has(/dsh-matrix\/prune\.mjs --tree \/app/), "app 依赖树 prune（--tree /app）丢了");
  assert.ok(has(/npm run web:build/), "web 构建丢了");
  assert.ok(has(/requirements-office\.txt/), "office 执行层（python 依赖）丢了");
});

test("A3 预算表：platform-api 350MB enforced:true，forbid/require 路径齐全", () => {
  const b = budgets.budgets["platform-api"];
  assert.ok(b, "platform-api 预算项缺失");
  assert.equal(b.mb, 350);
  assert.equal(b.enforced, true, "platform-api 必须 enforced:true（否则闸不会拦）");
  const forbid = budgets.forbidPaths["platform-api"] ?? [];
  for (const p of ["/opt/dsh", "/opt/harness-acp", "/opt/harness-acp-opencode", "/opt/browser-mcp"]) {
    assert.ok(forbid.includes(p), `forbidPaths.platform-api 缺 ${p}`);
  }
  const require = budgets.requirePaths["platform-api"] ?? [];
  for (const p of ["/app/agent-runner/index.js", "/app/node_modules/express", "/app/node_modules/pg"]) {
    assert.ok(require.includes(p), `requirePaths.platform-api 缺 ${p}`);
  }
});

test("A4 预算闸有牙：1196.2MB 如实红、≤350MB 绿、forbid 路径命中红", () => {
  const scoped = {
    budgets: { "platform-api": budgets.budgets["platform-api"] },
    forbidPaths: { "platform-api": budgets.forbidPaths["platform-api"] ?? [] },
    requirePaths: { "platform-api": budgets.requirePaths["platform-api"] ?? [] },
  };
  // 拆薄前（zhiyantai-platform:sha-38eb4f8 压缩 1196.2MB）→ 红
  const before = evaluate({ budgets: scoped, measurements: { "platform-api": { bytes: 1196.2e6 } } });
  assert.equal(before.ok, false);
  assert.ok(before.findings.some((f) => f.kind === "size" && f.image === "platform-api"), "1196.2MB 必须判红");
  // 拆薄后达标 → 绿
  const after = evaluate({ budgets: scoped, measurements: { "platform-api": { bytes: 300e6 } } });
  assert.equal(after.ok, true, JSON.stringify(after.findings));
  // forbid 路径还在镜像里（「换个地方装」）→ 红
  const leak = evaluate({
    budgets: scoped,
    measurements: { "platform-api": { bytes: 300e6 } },
    pathChecks: { "platform-api": { present: ["/opt/browser-mcp"] } },
  });
  assert.equal(leak.ok, false);
  assert.ok(leak.findings.some((f) => f.kind === "forbid"));
  // require 路径缺（「少装了」）→ 红
  const missing = evaluate({
    budgets: scoped,
    measurements: { "platform-api": { bytes: 300e6 } },
    pathChecks: { "platform-api": { present: ["/app/node_modules/express"] } },
  });
  assert.equal(missing.ok, false);
  assert.ok(missing.findings.some((f) => f.kind === "require"));
});

test("A5 CI 工作流：两条流水线都接拆薄烟测 + 体积闸，且不再调 /opt/dsh 的旧烟测", () => {
  for (const wf of [".github/workflows/image-build-check.yml", ".github/workflows/image-publish.yml"]) {
    const text = read(wf);
    const code = text.split(/\r?\n/).filter((l) => !l.trim().startsWith("#")).join("\n");
    assert.ok(code.includes("image-size-budget.mjs"), `${wf} 没接体积闸`);
    assert.ok(code.includes("--scope platform-api"), `${wf} 体积闸没有 --scope platform-api`);
    assert.ok(code.includes("thin control plane — no harness/browser runtime baked"), `${wf} 没接拆薄烟测`);
    assert.ok(code.includes("if docker exec platform-smoke test -e \"$p\""), `${wf} 拆薄烟测没有逐路径断言运行时不存在`);
    assert.ok(!code.includes("dsh-contracts.mjs"), `${wf} 还在调 /opt/dsh 的 dsh-contracts 旧烟测`);
    assert.ok(!code.includes("browser-lane-smoke.mjs"), `${wf} 还在调 platform 镜像内的 browser-lane 旧烟测`);
  }
});
