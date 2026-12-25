#!/usr/bin/env node
// build-facet-tide: generate the standalone open-source facet-tide tree.
//
// Copies exactly tide's dependency closure into a publishable package, keeping
// repo-relative paths so import statements are unchanged. Writes package.json,
// README(s), LICENSE and the bin. The closure is pinned here; every listed file
// must exist (a moved file fails the build instead of shipping broken).
//
//   node scripts/build-facet-tide.mjs [--out dist-opensource/facet-tide]

import { copyFileSync, mkdirSync, writeFileSync, rmSync, existsSync, chmodSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argOut = (() => { const i = process.argv.indexOf("--out"); return i === -1 ? "dist-opensource/facet-tide" : process.argv[i + 1]; })();
const out = path.resolve(REPO, argOut);

// tide's dependency closure (repo-relative paths, copied verbatim).
const CLOSURE = [
  "scripts/tide.mjs",
  "scripts/tide-run-backlog.mjs",
  // The backlog driver imports these two, so leaving them out ships a package
  // whose `tide dispatch` dies on import (`ERR_MODULE_NOT_FOUND`) — the closure
  // check only proved the listed files exist, not that imports resolve.
  "scripts/tide-task-classify.mjs",
  "scripts/tide-repo-inflight.mjs",
  // `tide env-round` (tide-env-gated-round): the tail re-dispatch verb. Its
  // ledger face (`envGatedTails`) must ship with the package or a published
  // install loses the only consumer of `env_gated_pending`.
  "scripts/tide-env-round.mjs",
  "scripts/tide-pair-repair.mjs",
  "scripts/tide-pool.mjs",
  "server/tide-dispatch.js",
  "server/tide-convergence.js",
  "server/tide-task-card.js",
  "server/tide-task-fields.js",
  "server/tide-gate.js",
  "server/tide-gate-probes.js",
  "server/tide-acceptance-probe.js",
  "server/run-card-bridge.js",
  "server/acp-local-harnesses.js",
  "server/browser-steps-probe.js",
  "lib/wave-ledger.js",
  "lib/turn-claim.js",
  // tide-local-execution-hygiene: the temp-dir / child-process registry. Tide's
  // local rounds and every script that runs one import it, so it has to ship or
  // a published install dies on import (`ERR_MODULE_NOT_FOUND`).
  "lib/temp-registry.mjs",
  "agent-runner/acp-task-runner.js",
  "agent-runner/harness/acp.js",
  "agent-runner/harness/adapter.js",
  "agent-runner/acp-permission-policy.js",
  "facet/acceptance/acceptance.js",
  "facet/acceptance/process-tree.js",
  "packages/facet-acceptance/src/acceptance.js",
  "packages/facet-acceptance/src/process-tree.js",
  "facet/cli/harness-config.mjs",
  "packages/facet-kernel/src/harness.js",
  "paths.js",
];

// 1) every closure file must exist
const missing = CLOSURE.filter((f) => !existsSync(path.join(REPO, f)));
if (missing.length) { console.error("closure files missing:\n  " + missing.join("\n  ")); process.exit(1); }

// 2) clear + copy preserving layout
rmSync(out, { recursive: true, force: true });
for (const f of CLOSURE) {
  const dst = path.join(out, f);
  mkdirSync(path.dirname(dst), { recursive: true });
  copyFileSync(path.join(REPO, f), dst);
}

// 3) package.json — bin tide -> scripts/tide.mjs; single external dep.
const pkg = {
  name: "@finddatatechnology/facet-tide",
  version: "0.2.2",
  description: "Spec-driven coding orchestration on facet — turn OpenSpec changes into gated, agent-executed waves.",
  type: "module",
  bin: { tide: "scripts/tide.mjs" },
  files: ["scripts/", "server/", "lib/", "agent-runner/", "facet/", "packages/", "paths.js", "README.md", "README.zh-CN.md", "LICENSE"],
  engines: { node: ">=22" },
  dependencies: { "better-sqlite3": "^13.0.2" },
  peerDependencies: { "@finddatatechnology/facet": ">=0.5.0" },
  publishConfig: { access: "public" },
  license: "MIT",
  repository: { type: "git", url: "git+https://github.com/FindDataTechnology/facet-tide.git" },
  keywords: ["openspec", "ai-agent", "acp", "orchestration", "coding", "gate", "facet"],
};
writeFileSync(path.join(out, "package.json"), JSON.stringify(pkg, null, 2) + "\n");

// bin must be executable (the shebang alone isn't enough; git/publish preserve mode)
chmodSync(path.join(out, "scripts/tide.mjs"), 0o755);

// 4) docs + license — from the drafts (now under the archived change) + the repo LICENSE
for (const [src, dst] of [
  ["openspec/changes/archive/2026-12-10-opensource-facet-tide/drafts/README.facet-tide.md", "README.md"],
  ["openspec/changes/archive/2026-12-10-opensource-facet-tide/drafts/README.zh-CN.facet-tide.md", "README.zh-CN.md"],
  ["LICENSE", "LICENSE"],
]) {
  const s = path.join(REPO, src);
  if (!existsSync(s)) { console.error(`missing required file: ${src}`); process.exit(1); }
  copyFileSync(s, path.join(out, dst));
}

// 5) closure smoke: every shipped script entry must LOAD from the packaged
// tree. A hand-maintained CLOSURE list is how `tide pair-repair` shipped as an
// ENOENT (the subcommand execFileSync's a file nobody added to the list); the
// import IS the check — relative imports resolve inside the package or fail.
import { spawnSync } from "node:child_process";
const entryPoints = CLOSURE.filter((f) => f.endsWith(".mjs") && f.startsWith("scripts/"));
const failures = [];
for (const rel of entryPoints) {
  // `--help` makes most CLIs exit fast without side effects; tide.mjs answers it.
  const r = spawnSync(process.execPath, [path.join(out, rel), "--help"], {
    encoding: "utf8",
    timeout: 30_000,
    env: { ...process.env, TIDE_DB: path.join(out, ".smoke-tide.db") },
  });
  const text = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  const brokenImport = /ERR_MODULE_NOT_FOUND|Cannot find module|DoesNotExist/.test(text);
  if (brokenImport) failures.push(`${rel}: ${text.split("\n").find((l) => /Error|Cannot/.test(l)) ?? "import failed"}`);
}
rmSync(path.join(out, ".smoke-tide.db"), { force: true });
if (failures.length) {
  console.error("closure smoke failed — the package would ship broken commands:\n  " + failures.join("\n  "));
  process.exit(1);
}

console.log("built " + path.relative(REPO, out) + " (" + CLOSURE.length + " files; " + entryPoints.length + " entry points load)");
