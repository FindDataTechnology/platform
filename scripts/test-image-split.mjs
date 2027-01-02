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
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { evaluate } from "./image-size-budget.mjs";
import { computeHarnessRuntimePrune, KEEP, RUNTIME_ROOT } from "../dsh-matrix/prune-control-plane.mjs";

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
  assert.ok(
    has(/dsh-matrix\/prune-control-plane\.mjs --tree \/app/),
    "控制面闭包裁剪（prune-control-plane --tree /app）丢了 —— 不烘 harness 运行时依赖树是 ≤350MB 的前提",
  );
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

// ── A6–A8：控制面闭包裁剪（dsh-matrix/prune-control-plane.mjs）─────────────────
// 背景：拆薄后 platform 镜像首次实测 389.5MB（docker save|gzip -9），超 350MB 预算的
// 大头是 npm ci 带进来的 dsh 运行时家族（dsh-sdk-client 的 dependencies 里写着
// @deepseek-ai/dsh，闭包 ~318MB 未压缩 / ~56MB 压缩）。A6 锁算法（合成 lock），
// A7 锁真仓库 lock，A8 锁「出货源码不会 import 被裁的包」。

test("A6 闭包裁剪算法（合成 lock）：只裁「只经由 @deepseek-ai/dsh 才可达」的包，peer/optional 边与 KEEP 名保留", () => {
  const lock = {
    packages: {
      "": { dependencies: { "@deepseek-ai/dsh-sdk-client": "1", express: "1", "optional-thing": "1" } },
      "node_modules/@deepseek-ai/dsh-sdk-client": {
        dependencies: { "@deepseek-ai/dsh": "1", "@deepseek-ai/dsh-session": "1" },
      },
      "node_modules/@deepseek-ai/dsh": {
        dependencies: {
          "@deepseek-ai/dsh-tool-a": "1",
          "@deepseek-ai/dsh-session": "1",
          yaml: "1",
          "@deepseek-ai/dsh-mcp-client": "1",
          "peer-of-express": "1",
        },
      },
      "node_modules/@deepseek-ai/dsh-tool-a": { dependencies: { openai: "1" } },
      // 嵌套安装：dsh-tool-a 解析到自己的 node_modules/openai，不是根上那份
      "node_modules/@deepseek-ai/dsh-tool-a/node_modules/openai": {},
      "node_modules/openai": {}, // 根上孤立副本：不在根闭包里，不该被按名字误删
      "node_modules/@deepseek-ai/dsh-mcp-client": {},
      "node_modules/@deepseek-ai/dsh-session": {},
      "node_modules/yaml": {},
      "node_modules/express": {
        dependencies: { "express-only": "1" },
        peerDependencies: { "peer-of-express": "1" }, // peer 边也走：不进入 dsh 时 peer-of-express 仍可达
      },
      "node_modules/express-only": {},
      "node_modules/peer-of-express": {},
      "node_modules/optional-thing": { optionalDependencies: { "opt-child": "1" } },
      "node_modules/opt-child": {},
    },
  };
  const prune = computeHarnessRuntimePrune(lock);
  assert.deepEqual(prune, [
    "node_modules/@deepseek-ai/dsh",
    "node_modules/@deepseek-ai/dsh-tool-a",
    "node_modules/@deepseek-ai/dsh-tool-a/node_modules/openai",
  ]);
});

test("A7 真仓库 lock：裁剪集合 ≥300 条、以 @deepseek-ai/dsh 开头，控制面依赖与 KEEP 一个不少", () => {
  const lock = JSON.parse(read("package-lock.json"));
  const prune = computeHarnessRuntimePrune(lock);
  const names = new Set(prune.map((k) => k.slice(k.lastIndexOf("node_modules/") + "node_modules/".length)));
  assert.ok(prune.includes(`node_modules/${RUNTIME_ROOT}`), "裁剪集合里没有 @deepseek-ai/dsh 本体 —— 算法没在裁运行时树");
  assert.ok(prune.length >= 300, `裁剪集合只有 ${prune.length} 条，异常小 —— 闭包算法可能走偏`);
  // 控制面直接依赖（package.json）与 dsh-sdk-client 的运行时 peer：一个都不能被裁
  for (const mustKeep of [
    "express",
    "pg",
    "@deepseek-ai/dsh-sdk-client",
    "@deepseek-ai/dsh-session",
    "@deepseek-ai/dsh-sdk-protocol",
    "@deepseek-ai/dsh-llm",
    "@deepseek-ai/dsh-tools",
    ...KEEP.map((k) => k.name),
  ]) {
    assert.ok(!names.has(mustKeep), `控制面还要用的包被裁了: ${mustKeep}`);
  }
  assert.ok(!prune.includes("node_modules/undici"), "根上的 undici（server/web-fetch.js 的依赖）被裁了");
  assert.ok(!prune.includes("node_modules/express"), "根上的 express 被裁了");
});

test("A8 出货源码不 import 被裁的包（按 Node 根解析）：被裁的根级包名没有出现在任何 import/require 位置", () => {
  const lock = JSON.parse(read("package-lock.json"));
  const keepNames = new Set(KEEP.map((k) => k.name));
  // 仓库内源码 bare import 按 Node 解析规则只会落到根级 node_modules/<pkg>（key 只有一层），
  // 所以只看根级被裁包：嵌套在 dsh 闭包里的同名副本（如两处 undici）被裁不影响根 import。
  const rootPruned = computeHarnessRuntimePrune(lock).filter((k) => k.split("node_modules/").length <= 2);
  const names = [...new Set(rootPruned.map((k) => k.slice("node_modules/".length)))].filter((n) => !keepNames.has(n));
  assert.ok(names.length >= 300, `根级被裁包只有 ${names.length} 个，闭包算法可能走偏`);
  const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    `(?:from\\s*|import\\s*\\(\\s*|require\\s*\\(\\s*|import\\s+)["'](?:${names.sort((a, b) => b.length - a.length).map(esc).join("|")})(?:/[^"']*)?["']`,
    "g",
  );
  const skipDirs = new Set([
    "node_modules", ".git", "test", "tests", "dist", "coverage", "openspec", "docs", ".github",
    "app", "abilities", "desktop", "e2e", "web", "miniapp", "electron", "research", "samples", "tmp",
  ]);
  const files = [];
  const walk = (dir) => {
    for (const ent of readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const rel = dir ? `${dir}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        if (skipDirs.has(ent.name) || rel === "facet/web") continue;
        walk(rel);
      } else if (/\.(m?js|cjs|ts)$/.test(ent.name) && !/\.(test|spec)\./.test(ent.name)) files.push(rel);
    }
  };
  walk("");
  assert.ok(files.length > 1000, `只扫到 ${files.length} 个源文件，扫描范围不对`);
  const hits = [];
  for (const f of files) {
    const src = read(f);
    re.lastIndex = 0;
    for (let m = re.exec(src); m; m = re.exec(src)) hits.push(`${f}: ${m[0].replace(/\s+/g, " ").slice(0, 80)}`);
  }
  assert.deepEqual(hits.slice(0, 20), [], "出货源码 import 了会被裁掉的包（要么加回 KEEP，要么别裁它）");
});
