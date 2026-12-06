#!/usr/bin/env node
// ── Substrate kernel seam probe (openspec: facet-substrate-kernel) ───────────
//
// Evaluates the REAL kernel, not a file list (make-substrate-kernel-health-honest):
// each route must import and pass a minimal call (see lib/substrate-kernel.js).
// Exits a four-state code so a caller sees how far the kernel got:
//
//   0  有内核+宿主（四路由可调用；宿主消费或 local-source 声明成立）
//       — when the memory route also constructs host-free this is 跨 harness 记忆.
//   1  有内核+宿主，但有路由不可调用（回归：kernel.ok would be false）
//   2  有内核无宿主（无发布包依赖、也无 local-source 声明）
//   3  无内核（packages/facet-kernel 缺失）
//
//   node scripts/probe-substrate-kernel.mjs

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { kernelCapabilities } from "../lib/substrate-kernel.js";

const root = path.resolve(import.meta.dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const hostPkg = JSON.parse(read("package.json"));
const kernelPkgPath = path.join(root, "packages/facet-kernel/package.json");

function hostConsumption() {
  const hasDeclaration = fs.existsSync(path.join(root, "packages/facet-kernel/source-of-truth.json"));
  const pinned = { ...hostPkg.dependencies, ...hostPkg.devDependencies }["@finddatatechnology/facet-kernel"];
  const consumer = ["agent-runner/harness/adapter.js"].find((rel) => {
    try {
      return /(@finddatatechnology\/facet-kernel|facet-kernel\/src\/)/.test(read(rel));
    } catch {
      return false;
    }
  });
  return { ok: Boolean(hasDeclaration || pinned) && Boolean(consumer), declaration: hasDeclaration, pinned: Boolean(pinned), consumer: consumer ?? null };
}

async function crossHarnessMemory() {
  try {
    const mod = await import(pathToFileURL(path.join(root, "packages/facet-kernel/src/memory.js")).href);
    // Host-free HTTP form constructs; the client form degrades open without a client.
    return mod.createHttpMemoryRoute({ baseUrl: "http://probe", token: "probe" }).available === true &&
      mod.createMemoryRoute(null).available === false;
  } catch {
    return false;
  }
}

const hasKernel = fs.existsSync(kernelPkgPath);
const routes = await kernelCapabilities();
const callable = Object.values(routes).every((v) => v.ok);
const missing = Object.entries(routes).filter(([, v]) => !v.ok).map(([k]) => k);
const host = hostConsumption();
const memoryCrossHarness = await crossHarnessMemory();

let exitCode;
let state;
if (!hasKernel) {
  exitCode = 3;
  state = "无内核";
} else if (!host.ok) {
  exitCode = 2;
  state = "有内核无宿主";
} else if (!callable) {
  exitCode = 1;
  state = "有内核+宿主，路由不可调用";
} else {
  exitCode = 0;
  state = memoryCrossHarness ? "跨 harness 记忆" : "有内核+宿主";
}

console.log(JSON.stringify({ ok: exitCode === 0, state, exitCode, routes, missing, host, crossHarnessMemory: memoryCrossHarness }, null, 2));
process.exit(exitCode);
