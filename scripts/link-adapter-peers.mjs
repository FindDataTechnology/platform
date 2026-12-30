#!/usr/bin/env node
/**
 * Prove the adapters' optional peers resolve — and repair a checkout that cannot.
 *
 * The component package deliberately carries no heavy engines: echarts and shiki are
 * optional peers the host provides (registry/kernel-boundary.json is the source of
 * truth for which ones). Node resolves imports inside packages/facet-components by
 * walking up, so a peer installed at the repo root is enough; a peer installed only
 * inside web/ is not, and that is when a build fails with "cannot resolve shiki".
 *
 * Order of business, per peer:
 *   1. already resolvable from the package or the repo root  → "resolved", done
 *   2. resolvable only from a host (web / facet/web)         → link it relatively
 *   3. nowhere                                               → MISSING, exit 1
 *
 * The root devDependencies carry shiki / @shikijs/* so a plain `npm ci` at the repo
 * root is sufficient in CI; this script exists for the local case where front-end
 * installs happened per-app and the root has not been installed yet.
 *
 *   node scripts/link-adapter-peers.mjs           # verify, link what is missing
 *   node scripts/link-adapter-peers.mjs --check   # exit 1 if a peer cannot resolve
 *   node scripts/link-adapter-peers.mjs --prune   # drop links a root install made redundant
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PKG = path.join(ROOT, "packages/facet-components");
const TARGET = path.join(PKG, "node_modules");
const RESOLVE_FROM = [TARGET, path.join(ROOT, "node_modules")];
const HOSTS = ["web/node_modules", "facet/web/node_modules"].map((dir) => path.join(ROOT, dir));
const args = process.argv.slice(2);
const checkOnly = args.includes("--check");
const prune = args.includes("--prune");

function peers() {
  const boundary = JSON.parse(readFileSync(path.join(PKG, "registry/kernel-boundary.json"), "utf8"));
  const fromAdapters = (boundary.adapters ?? []).flatMap((adapter) => adapter.optionalPeers ?? []);
  // kernelRuntimeDeps are peers too: the host owns the instance (@base-ui/react is the
  // one the kernel may use), and a missing one breaks the build exactly like shiki did.
  const fromKernel = boundary.kernelRuntimeDeps ?? [];
  const pkgJson = JSON.parse(readFileSync(path.join(PKG, "package.json"), "utf8"));
  return [...new Set([...fromAdapters, ...fromKernel, ...Object.keys(pkgJson.peerDependencies ?? {})])].sort();
}

function installedAt(dir, name) {
  const candidate = path.join(dir, name);
  try {
    if (!statSync(candidate).isDirectory()) return null; // follows links on purpose
    if (!existsSync(path.join(candidate, "package.json"))) return null;
    return candidate;
  } catch {
    return null;
  }
}

function existingLink(name) {
  try {
    return lstatSync(path.join(TARGET, name)).isSymbolicLink() ? readlinkSync(path.join(TARGET, name)) : null;
  } catch {
    return null;
  }
}

let missing = 0;
let linked = 0;
let pruned = 0;
const rows = [];

for (const name of peers()) {
  const rootResolved = installedAt(path.join(ROOT, "node_modules"), name);
  const resolved = rootResolved ?? installedAt(TARGET, name);
  const link = existingLink(name);

  if (prune) {
    if (link && rootResolved) {
      rmSync(path.join(TARGET, name));
      pruned += 1;
      rows.push([name, "pruned", "the repo root already provides it"]);
      continue;
    }
    if (resolved) rows.push([name, link ? "linked" : "resolved", link ?? path.relative(ROOT, resolved)]);
    continue;
  }

  if (resolved) {
    // A link that escapes the checkout (an absolute path into another clone) breaks
    // the moment that clone moves, and it silently pins the wrong version.
    if (link && !path.resolve(path.dirname(path.join(TARGET, name)), link).startsWith(ROOT)) {
      missing += 1;
      rows.push([name, "STALE LINK", link]);
      continue;
    }
    rows.push([name, link ? "linked" : "resolved", link ?? (path.relative(ROOT, resolved) || ".")]);
    continue;
  }

  const host = HOSTS.map((dir) => installedAt(dir, name)).find(Boolean);
  if (!host) {
    missing += 1;
    rows.push([name, "MISSING", "not installed at the repo root or either front end"]);
    continue;
  }
  if (checkOnly) {
    missing += 1;
    rows.push([name, "NOT LINKED", `only in ${path.relative(ROOT, host)} — run without --check`]);
    continue;
  }
  const target = path.join(TARGET, name);
  rmSync(target, { force: true });
  mkdirSync(path.dirname(target), { recursive: true });
  symlinkSync(path.relative(path.dirname(target), host), target, "dir");
  linked += 1;
  rows.push([name, "linked", `from ${path.relative(ROOT, host)}`]);
}

const width = Math.max(...rows.map((row) => row[0].length), 4);
for (const [name, status, extra] of rows) {
  console.log(`  ${name.padEnd(width)}  ${status.padEnd(11)} ${extra}`);
}
if (prune) {
  console.log(`· pruned ${pruned} redundant link(s)`);
} else {
  console.log(`${missing === 0 ? "✓" : "✗"} adapter peers: ${rows.length} checked, ${linked} linked, ${missing} missing`);
}
process.exit(missing > 0 ? 1 : 0);
