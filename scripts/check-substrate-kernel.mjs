#!/usr/bin/env node
// Release gate: the substrate kernel must be both CONSISTENT and CONSUMED
// (openspec: make-substrate-kernel-health-honest). Health that fakes this is
// exactly the "green without reaching the judge" failure the change removes.
//
//   1. version drift — vendored packages/facet-kernel version must match the
//      published @finddatatechnology/facet-kernel version. The live registry is
//      authoritative when reachable; otherwise the pinned `publishedVersion` in
//      packages/facet-kernel/source-of-truth.json still catches local drift.
//   2. host consumption — a host must really import the kernel contract, or an
//      explicit local-source declaration must say the vendored tree is truth.
//      Both absent = red, naming the gap.
//
// Duty split (converge-kernel-consumption task 2.2 — one judgement, one owner):
//   · COARSE = this step. It answers only "does a host module import the kernel
//     at all?", and it must keep working when the routes table is absent, so it
//     never judges per-route form.
//   · FINE = scripts/check-kernel-consumption.mjs. It owns the per-route verdict
//     (published / local-source / own-implementation, parsed from import
//     specifiers). Where the two disagree, the fine verdict wins.
//
// Exits non-zero with the offending versions / missing declaration.

import fs from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const fail = (msg) => {
  console.error(`✗ ${msg}`);
  process.exit(1);
};

const localPkg = JSON.parse(fs.readFileSync(path.join(root, "packages/facet-kernel/package.json"), "utf8"));
const hostPkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

const DECLARATION = "packages/facet-kernel/source-of-truth.json";
const declPath = path.join(root, DECLARATION);
const hasDeclaration = fs.existsSync(declPath);

const pinned = { ...hostPkg.dependencies, ...hostPkg.devDependencies }[localPkg.name];
const isPublishedConsumer = Boolean(pinned);

if (!hasDeclaration && !isPublishedConsumer) {
  fail(`无宿主消费、无 local-source 声明: add ${DECLARATION} or declare ${localPkg.name} in package.json`);
}

// A host module must actually import the contract, not just talk about it.
const consumerFiles = ["agent-runner/harness/adapter.js"];
const consumer = consumerFiles.find((rel) => {
  try {
    return /(@finddatatechnology\/facet-kernel|facet-kernel\/src\/)/.test(fs.readFileSync(path.join(root, rel), "utf8"));
  } catch {
    return false;
  }
});
if (!consumer) {
  fail(`no host module imports the kernel contract (checked: ${consumerFiles.join(", ")})`);
}

let published;
if (hasDeclaration) {
  const decl = JSON.parse(fs.readFileSync(declPath, "utf8"));
  if (decl.source !== "local") {
    fail(`${DECLARATION}: expected "source": "local" for this repo, got ${JSON.stringify(decl.source)}`);
  }
  published = decl.publishedVersion;
} else {
  published = String(pinned).replace(/^[~^]/, "");
}

// Live registry wins when reachable; the pinned version is the offline fallback.
try {
  const res = await fetch(`https://registry.npmjs.org/${encodeURIComponent(localPkg.name)}`, {
    signal: AbortSignal.timeout(4000),
  });
  if (res.ok) {
    const latest = (await res.json())["dist-tags"]?.latest;
    if (latest) published = latest;
  }
} catch {
  // offline: fall through to the pinned publishedVersion
}

if (localPkg.version !== published) {
  fail(`VERSION DRIFT: vendored ${localPkg.name}@${localPkg.version} != published ${published}`);
}

console.log(
  `kernel OK: ${localPkg.name}@${localPkg.version} (published ${published}, source ${hasDeclaration ? "local" : "package"}, consumer ${consumer})`,
);
