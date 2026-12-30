#!/usr/bin/env node
/**
 * Link the adapters' optional peers into facet-components.
 *
 * The component package deliberately does not carry heavy engines: echarts and
 * shiki are optional peers the host must provide (registry/kernel-boundary.json
 * is the source of truth for which ones). The front ends install them, but Node
 * resolves from `packages/facet-components/`, so a fresh clone had to be fixed by
 * hand-made symlinks — which nobody would remember on a new machine, and which
 * `node_modules` never carries across a checkout.
 *
 * This makes that step explicit and repeatable:
 *
 *   node scripts/link-adapter-peers.mjs           # link what is missing
 *   node scripts/link-adapter-peers.mjs --check   # exit 1 if anything is missing
 *   node scripts/link-adapter-peers.mjs --unlink  # remove the links it made
 *
 * Links are relative, so moving the checkout keeps them valid. A peer that exists
 * in no host is reported as MISSING and fails: a silent skip only moves the error
 * into a build hours later.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PKG = path.join(ROOT, "packages/facet-components");
const TARGET = path.join(PKG, "node_modules");
const HOSTS = ["web/node_modules", "facet/web/node_modules"].map((dir) => path.join(ROOT, dir));
const args = process.argv.slice(2);
const checkOnly = args.includes("--check");
const unlink = args.includes("--unlink");

function peers() {
  const boundary = JSON.parse(readFileSync(path.join(PKG, "registry/kernel-boundary.json"), "utf8"));
  const fromAdapters = (boundary.adapters ?? []).flatMap((adapter) => adapter.optionalPeers ?? []);
  const pkgJson = JSON.parse(readFileSync(path.join(PKG, "package.json"), "utf8"));
  const fromPackage = Object.keys(pkgJson.peerDependencies ?? {});
  return [...new Set([...fromAdapters, ...fromPackage])].sort();
}

function hostFor(name) {
  for (const host of HOSTS) {
    const candidate = path.join(host, name);
    if (existsSync(path.join(candidate, "package.json")) || existsSync(candidate)) return candidate;
  }
  return null;
}

function existingAtTarget(name) {
  const link = path.join(TARGET, name);
  try {
    const stat = lstatSync(link);
    return stat.isSymbolicLink() ? { kind: "link", link: readlinkSync(link) } : { kind: "dir", link };
  } catch {
    return null;
  }
}

let missing = 0;
let linked = 0;
const rows = [];

for (const name of peers()) {
  const target = path.join(TARGET, name);
  if (unlink) {
    const existing = existingAtTarget(name);
    if (existing?.kind === "link") {
      rmSync(target);
      rows.push([name, "unlinked", ""]);
    }
    continue;
  }
  const existing = existingAtTarget(name);
  if (existing?.kind === "dir") {
    rows.push([name, "local dir", ""]);
    continue;
  }
  if (existing?.kind === "link") {
    // A link that escapes the checkout (an absolute path into another clone) breaks
    // the moment that clone moves or is deleted, and it silently pins the wrong
    // version. Re-point it at this repo's host instead of reporting it as fine.
    const resolved = path.resolve(path.dirname(target), existing.link);
    if (!resolved.startsWith(ROOT)) {
      const host = hostFor(name);
      if (host && !checkOnly) {
        rmSync(target);
        mkdirSync(path.dirname(target), { recursive: true });
        const relative = path.relative(path.dirname(target), host);
        symlinkSync(relative, target, "dir");
        linked += 1;
        rows.push([name, "re-linked", `was ${existing.link}`]);
        continue;
      }
      missing += 1;
      rows.push([name, "STALE LINK", existing.link]);
      continue;
    }
    rows.push([name, "linked", existing.link]);
    continue;
  }
  const host = hostFor(name);
  if (!host) {
    missing += 1;
    rows.push([name, "MISSING", "not installed in any host (web / facet/web)"]);
    continue;
  }
  if (checkOnly) {
    missing += 1;
    rows.push([name, "NOT LINKED", `would link ${path.relative(ROOT, host)}`]);
    continue;
  }
  mkdirSync(path.dirname(target), { recursive: true });
  const relative = path.relative(path.dirname(target), host);
  symlinkSync(relative, target, "dir");
  linked += 1;
  rows.push([name, "linked", relative]);
}

const width = Math.max(...rows.map((row) => row[0].length), 4);
for (const [name, status, extra] of rows) {
  console.log(`  ${name.padEnd(width)}  ${status.padEnd(11)} ${extra}`);
}
const summary = unlink
  ? `· unlinked ${rows.filter((row) => row[1] === "unlinked").length} adapter peer(s)`
  : `${missing === 0 ? "✓" : "✗"} adapter peers: ${rows.length} checked, ${linked} linked, ${missing} missing`;
console.log(summary);
process.exit(missing > 0 ? 1 : 0);
