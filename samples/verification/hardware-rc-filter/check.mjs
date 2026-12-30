#!/usr/bin/env node
// 样板自检（自包含）：真实 SPICE 引擎（ngspice）跑 deck.cir，从 wrdata 输出读回 1 kHz 处的复增益，
// 换成 dB 再折三态。引擎缺失 → undetermined no_verifier，绝不等于 pass。
// 找不到可执行文件时用 NGSPICE_BIN 指定。
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const deck = process.argv[2] ?? path.join(here, "deck.cir");

// 指标契约（与 metrics.yaml 同步；owner 由签字人填）
const CONTRACT = { metric: "gain_db", at_hz: 1000, target: -1.44, tolerance: 0.02, resolution: 0.02 };

const exists = (p) => p && fs.existsSync(p);
const candidates = [
  process.env.NGSPICE_BIN,
  path.join(here, "Spice64", "bin", process.platform === "win32" ? "ngspice.exe" : "ngspice"),
].filter(exists);
const bin = candidates[0] ?? (process.platform === "win32" ? "ngspice.exe" : "ngspice");

const undetermined = (reason, extra) => {
  console.log(`undetermined ${CONTRACT.metric} (${reason}${extra ? `: ${extra}` : ""})`);
  process.exit(1);
};

const r = spawnSync(bin, ["-b", "-o", "run.log", deck], { cwd: here, encoding: "utf8", timeout: 120000 });
if (r.error?.code === "ENOENT") undetermined("no_verifier", `找不到 ${path.basename(bin)}，可设 NGSPICE_BIN 指定`);

const gainPath = path.join(here, "gain.txt");
if (!fs.existsSync(gainPath)) undetermined("no_measurement", "ngspice 未产出 gain.txt");

const rows = fs
  .readFileSync(gainPath, "utf8")
  .split(/\r?\n/)
  .map((l) => l.trim())
  .filter(Boolean)
  .map((l) => l.split(/\s+/).map(Number))
  .filter((c) => c.length >= 3 && c.every((n) => Number.isFinite(n)));

const row = rows.find((c) => Math.abs(c[0] - CONTRACT.at_hz) <= CONTRACT.at_hz * 1e-6);
if (!row) undetermined("missing_evidence", `gain.txt 里没有 ${CONTRACT.at_hz} Hz 这一采样点`);

const magnitude = Math.hypot(row[1], row[2]);
const value = 20 * Math.log10(magnitude);
const bound = CONTRACT.resolution;
const low = CONTRACT.target - Math.abs(CONTRACT.target * CONTRACT.tolerance);
const high = CONTRACT.target + Math.abs(CONTRACT.target * CONTRACT.tolerance);
const evLow = value - bound;
const evHigh = value + bound;

const state =
  evHigh < low || evLow > high
    ? { state: "fail", reason: "out_of_tolerance" }
    : evLow >= low && evHigh <= high
      ? { state: "pass", reason: "within_tolerance" }
      : { state: "undetermined", reason: "bound_overlaps_target" };

console.log(
  `${state.state} ${CONTRACT.metric} (${state.reason}: measured ${value.toFixed(4)} dB +/-${bound}, target ${CONTRACT.target} +/-${Math.abs(CONTRACT.target * CONTRACT.tolerance).toFixed(3)})`,
);
console.log(`engine ${bin}`);
process.exit(state.state === "pass" ? 0 : 1);
