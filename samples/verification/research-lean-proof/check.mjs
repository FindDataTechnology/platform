#!/usr/bin/env node
// 样板自检（自包含）：科研方向。用真实 Lean 4 内核检查命题，再复核每条命题的公理闭包。
// 关键点：Lean 编过（退出码 0）不代表证明成立 —— sorry 会让假命题照常编过，只在闭包里留 sorryAx。
// 所以判据取「公理闭包」而不是「退出码」：退出码只是第一道门。
// 引擎缺失 → undetermined no_verifier，绝不等于 pass。找不到可执行文件时用 LEAN_BIN 指定。
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const file = process.argv[2] ?? path.join(here, "proof.lean");

// 指标契约（与 metrics.yaml 同步；owner 由签字人填）
const CONTRACT = {
  metric: "axiom_free_theorems",
  // Lean 核心三条公理：白名单之外的一切（含 sorryAx）都算不干净
  whitelist: ["propext", "Classical.choice", "Quot.sound"],
};

const exists = (p) => p && fs.existsSync(p);
const candidates = [
  process.env.LEAN_BIN,
  path.join(here, "lean", "bin", process.platform === "win32" ? "lean.exe" : "lean"),
  process.env.LEAN_HOME && path.join(process.env.LEAN_HOME, "bin", process.platform === "win32" ? "lean.exe" : "lean"),
].filter(exists);
const bin = candidates[0] ?? (process.platform === "win32" ? "lean.exe" : "lean");

const undetermined = (reason, extra) => {
  console.log(`undetermined ${CONTRACT.metric} (${reason}${extra ? `: ${extra}` : ""})`);
  process.exit(1);
};

if (!exists(file)) undetermined("missing_evidence", `找不到 ${path.basename(file)}`);

const src = fs.readFileSync(file, "utf8");

const r = spawnSync(bin, [file], { cwd: here, encoding: "utf8", timeout: 300000 });
if (r.error?.code === "ENOENT") undetermined("no_verifier", `找不到 ${path.basename(bin)}，可设 LEAN_BIN 指定`);
if (r.error?.code === "ETIMEDOUT") undetermined("verifier_timeout", "lean 超过 300s 未结束");

const output = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;

// 第一道门：内核是否接受
if (r.status !== 0) {
  const errLine = output.split(/\r?\n/).find((l) => /error:/.test(l)) ?? output.split(/\r?\n/).find(Boolean) ?? "unknown";
  console.log(`fail ${CONTRACT.metric} (kernel_rejected: ${errLine.trim().slice(0, 160)})`);
  process.exit(1);
}

// 期望清单直接取自源码里的 #print axioms X —— 样板不维护第二份名单
const expected = [...src.matchAll(/#print\s+axioms\s+([A-Za-z0-9_.']+)/g)].map((m) => m[1]);
if (expected.length === 0) undetermined("missing_evidence", "源码里没有 #print axioms，无法复核公理闭包");

// 第二道门：公理闭包
const closures = new Map();
for (const m of output.matchAll(/'([A-Za-z0-9_.']+)'\s+(depends on axioms:\s*\[([^\]]*)\]|does not depend on any axioms)/g)) {
  const axioms = (m[3] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  closures.set(m[1], axioms);
}

const missing = expected.filter((n) => !closures.has(n));
if (missing.length > 0) undetermined("missing_evidence", `没有拿到公理闭包: ${missing.join(", ")}`);

const dirty = [];
for (const name of expected) {
  const bad = closures.get(name).filter((a) => !CONTRACT.whitelist.includes(a));
  if (bad.length > 0) dirty.push(`${name} -> [${bad.join(", ")}]`);
}

const clean = expected.length - dirty.length;
if (dirty.length > 0) {
  const reason = dirty.some((d) => d.includes("sorryAx")) ? "sorry_used" : "axiom_out_of_whitelist";
  console.log(`fail ${CONTRACT.metric} (${reason}: ${dirty.join(" ; ")})`);
  process.exit(1);
}

// 计数指标，误差界 0：clean 必须等于期望条数
console.log(`pass ${CONTRACT.metric} (axiom_closure_clean: ${clean}/${expected.length} 条命题闭包 ⊆ {${CONTRACT.whitelist.join(", ")}})`);
console.log(`engine ${bin}`);
process.exit(0);
