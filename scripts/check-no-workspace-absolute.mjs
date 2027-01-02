#!/usr/bin/env node
// ── check-no-workspace-absolute: the gate for the 绝对路径泄漏族 ─────────────
//
// WHY (five instances in one day, 2026-12-12):
//   1. 提卡 file_whitelist 收录 /Users/…（gate-command S2 审核发现）
//   2. 测试导入硬编码路径 → CI shard6 实红（ERR_MODULE_NOT_FOUND）
//   3. test-tide-gate-settle / task-claim-concurrent 的 repo 字面量
//   4. test-auditor-tool-mounting 的本机兜底（已注释标注）
//   5. test-tide-drive 的 in-flight 测试又写死 readFileSync("/Users/…")
//      → 快照 d129e04d5 红。每次代价 = 一刀 CI 红 + 一轮快照。
//   没有闸就会修一处漏一处。本闸在 CI lint 阶段与 pre-push 生效。
//
// WHAT IT SCANS (text files under the served tree only — not node_modules,
// not .git, not generated dist):
//   /Users/<anything>        macOS workspace-absolute
//   /home/<anything>         Linux (CI runner) absolute
//   C:\\Users\\               Windows absolute
// An absolute path in shipped source (scripts/, lib/, server/, facet/, web/,
// app/, test/, e2e/, openspec/) resolves only on the machine that wrote it —
// on CI it is ENOENT, and in judgments it is a machine-specific fact.
//
// EXEMPTIONS are explicit and inline: a line carrying the marker
//   // absolute-ok: <reason>      (JS/TS etc.)
//   # absolute-ok: <reason>       (shell scripts: `//` is not a comment in bash)
// is skipped (the reason is mandatory and printed in --list mode). Count the
// exemptions; a growing list is the smell, not the marker.
//
// Exit codes: 0 = clean; 1 = findings (printed with file:line); 2 = usage error.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

// openspec/changes/archive excluded (12-13 04:00): archived notes are EVIDENCE of
// what ran on THIS machine — "openspec root missing: /Users/..." is the honest
// record of an env failure. Rewriting history to satisfy a lint is the wrong fix.
const ROOTS = ["scripts", "lib", "server", "facet", "web/src", "app/src", "test", "e2e", "openspec/changes"];
const EXTRA = ["AGENTS.md", "CONTEXT.md"];
const PATTERNS = [
  { re: /\/Users\/[A-Za-z0-9._-]+\//, label: "macOS absolute path" },
  { re: /\/home\/[A-Za-z0-9._-]+\//, label: "Linux absolute path" },
  { re: /[A-Z]:\\\\Users\\\\/i, label: "Windows absolute path" },
];
const MARKER = /(?:\/\/|#)\s*absolute-ok:\s*\S/;

const listOnly = process.argv.includes("--list");

function filesUnder(root) {
  try {
    const out = execFileSync("git", [
      "grep", "-l", "-I", "-E",
      String.raw`/Users/[A-Za-z0-9._-]+/|/home/[A-Za-z0-9._-]+/`,
      "--", root,
    ], { encoding: "utf8", maxBuffer: 16 << 20 });
    return out.split("\n").filter(Boolean);
  } catch (err) {
    // git grep exits 1 when there are no matches — that is clean, not an error.
    if (err?.status === 1) return [];
    throw err;
  }
}

const findings = [];
const exemptions = [];
for (const root of ROOTS) {
  for (const file of filesUnder(root)) {
    if (file.startsWith("openspec/changes/archive/")) continue;
    // In-flight change notes are evidence in exactly the same sense (12-13 12:10:
    // collecting 31 dead lanes brought 116 findings, all `--db /Users/.../tide.db`
    // reproduce lines inside notes/). Prose evidence records what ran here; the
    // shipped-source rule still applies everywhere else under changes/.
    // receipts/ are machine-generated evidence the same way (12-28: pkt-059
    // agent-device receipt contains workbench paths and otherwise blocks every
    // pre-push gate run repo-wide).
    if (/^openspec\/changes\/[^/]+\/(notes|receipts)\//.test(file)) continue;
    // Skip this gate itself (its patterns and docs name the literals).
    if (file === "scripts/check-no-workspace-absolute.mjs") continue;
    let text;
    try { text = readFileSync(file, "utf8"); } catch { continue; }
    text.split("\n").forEach((line, i) => {
      for (const { re, label } of PATTERNS) {
        if (!re.test(line)) continue;
        if (MARKER.test(line)) { exemptions.push(`${file}:${i + 1} (${label})`); return; }
        findings.push({ file, line: i + 1, label, text: line.trim().slice(0, 120) });
        return;
      }
    });
  }
}
for (const extra of EXTRA) {
  try {
    const text = readFileSync(extra, "utf8");
    text.split("\n").forEach((line, i) => {
      for (const { re, label } of PATTERNS) {
        if (!re.test(line)) continue;
        if (MARKER.test(line)) { exemptions.push(`${extra}:${i + 1} (${label})`); return; }
        findings.push({ file: extra, line: i + 1, label, text: line.trim().slice(0, 120) });
        return;
      }
    });
  } catch { /* absent file is fine */ }
}

if (listOnly) {
  console.log(`exemptions (${exemptions.length}):`);
  for (const e of exemptions) console.log(`  · ${e}`);
  process.exit(0);
}

// ── Ratchet mode (the only way to land a gate on existing debt) ────────────
// `scripts/no-workspace-absolute-baseline.txt` records today's findings;
// the gate fails only on NEW ones. Shrink the baseline by fixing entries,
// never grow it — a new entry needs a `// absolute-ok:` marker instead.
import { existsSync } from "node:fs";
const BASELINE = new URL("./no-workspace-absolute-baseline.txt", import.meta.url);
const baseline = (() => {
  if (!existsSync(BASELINE)) return null;
  return new Set(readFileSync(BASELINE, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("#")));
})();
if (process.argv.includes("--write-baseline")) {
  const fsMod = await import("node:fs");
  fsMod.writeFileSync(BASELINE, [
    "# Baseline for check-no-workspace-absolute (ratchet: fail on NEW only).",
    "# Shrink by fixing; never grow. Generated 2026-12-12.",
    ...findings.map((f) => `${f.file}:${f.line} [${f.label}]`),
  ].join("\n") + "\n");
  console.log(`baseline written: ${findings.length} entries`);
  process.exit(0);
}
const key = (f) => `${f.file}:${f.line} [${f.label}]`;
const fresh = baseline ? findings.filter((f) => !baseline.has(key(f))) : findings;

if (fresh.length === 0) {
  console.log(`check-no-workspace-absolute: OK — 0 new finding(s) (baseline ${baseline ? baseline.size : "absent"}), ${exemptions.length} documented exemption(s)`);
  process.exit(0);
}

console.error(`check-no-workspace-absolute: ${fresh.length} NEW workspace-absolute path(s) in shipped source`);
console.error("  These resolve only on the machine that wrote them (CI = ENOENT).");
console.error("  Fix: relative import (new URL(\"./x\", import.meta.url)) or repo-relative path.");
console.error("  Deliberate machine-only fallback: append `// absolute-ok: <reason>`.");
for (const f of fresh) console.error(`  ${f.file}:${f.line} [${f.label}] ${f.text}`);
process.exit(1);
