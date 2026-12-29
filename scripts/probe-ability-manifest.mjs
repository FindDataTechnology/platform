#!/usr/bin/env node
// 验收探针：us-vs-ability-manifest（含实现字段、缺槽、缺绑定三个反例）
// node scripts/probe-ability-manifest.mjs [--story ...] [--scenario ...]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolve, validate } from "../lib/ability-manifest.js";

const STORY = "us-vs-ability-manifest";
const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : null;
};
const onlyStory = flag("--story");
const onlyScenario = flag("--scenario");

const failures = [];
const results = [];
function check(scenario, name, ok, detail) {
  if (!ok) failures.push(`${scenario}: ${name}${detail ? ` — ${detail}` : ""}`);
}
function run(scenario, body) {
  if (onlyScenario && onlyScenario !== scenario) return;
  body();
  results.push(scenario);
}

const base = () => ({
  schema: "ability-manifest/1",
  id: "fan-axial-l0",
  version: "0.1.0",
  title: "轴流风扇气动 L0 判定",
  requires: { providers: ["verifier", "memory"], grades: ["L0"] },
  grades: ["L0", "L1"],
  contract: { metric: "airflow", unit: "m3/h", tolerance: 0.05, owner: "signer@team" },
  ontology_ext: ["rotating-machinery.axial-fan"],
  paradigm: "physics-calibration-v1",
  provider_prefs: { verifier: "l0-numeric", memory: "local-json" },
});

const SLOT_KEYS = ["requires", "grades", "contract", "ontology_ext", "paradigm", "provider_prefs"];

run("acc-us-vs-ability-manifest-1", () => {
  const s = "acc-us-vs-ability-manifest-1";
  const ok = validate(base());
  check(s, "六槽齐备通过", ok.ok === true, JSON.stringify(ok));
  if (ok.ok) {
    for (const k of SLOT_KEYS) check(s, `slots 含 ${k}`, Object.hasOwn(ok.slots, k));
  }

  const missing = base();
  delete missing.paradigm;
  const r1 = validate(missing);
  check(s, "缺槽 code=MANIFEST_SLOT_MISSING", r1.ok === false && r1.code === "MANIFEST_SLOT_MISSING", JSON.stringify(r1));
  check(s, "缺槽 path=paradigm", r1.path === "paradigm", String(r1.path));

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vs-manifest-"));
  const outFile = path.join(tmp, "resolved.json");
  const before = fs.readdirSync(tmp).sort().join(",");

  const forbidden = ["implementation", "memory_config", "rbac_policy", "code", "entry", "handler"];
  for (const field of forbidden) {
    const bad = base();
    bad[field] = { anything: true };
    const r = validate(bad);
    check(s, `${field} 被拒 code=MANIFEST_IMPLEMENTATION_FORBIDDEN`, r.ok === false && r.code === "MANIFEST_IMPLEMENTATION_FORBIDDEN", JSON.stringify(r));
    check(s, `${field} 被拒 path=${field}`, r.path === field, String(r.path));
    if (r.ok) fs.writeFileSync(outFile, JSON.stringify(r));
  }
  const after = fs.readdirSync(tmp).sort().join(",");
  check(s, "拒绝路径零产物（临时目录文件清单不变）", before === after, `${before} -> ${after}`);
  fs.rmSync(tmp, { recursive: true, force: true });
});

run("acc-us-vs-ability-manifest-2", () => {
  const s = "acc-us-vs-ability-manifest-2";
  const onlyVerifier = { has: (id) => id === "verifier" };
  const r = resolve(base(), onlyVerifier);
  check(s, "缺绑定 → degraded", r.state === "degraded", r.state);
  check(s, "binding_missing=[memory]", JSON.stringify(r.binding_missing) === JSON.stringify(["memory"]), JSON.stringify(r.binding_missing));
  check(s, "effectiveGrades=[L1]", JSON.stringify(r.effectiveGrades) === JSON.stringify(["L1"]), JSON.stringify(r.effectiveGrades));
  check(s, "不是 blocked", r.state !== "blocked", r.state);
  const grades = base().grades;
  check(s, "effectiveGrades 是 grades 子集", r.effectiveGrades.every((g) => grades.includes(g)), JSON.stringify(r.effectiveGrades));
  check(s, "effectiveGrades 不高于 L1", r.effectiveGrades.every((g) => ["L0", "L1"].includes(g)), JSON.stringify(r.effectiveGrades));
  check(s, "downgraded 含 memory→L1", r.downgraded.some((d) => d.provider === "memory" && d.to === "L1"), JSON.stringify(r.downgraded));

  const full = { has: (id) => ["verifier", "memory"].includes(id) };
  const r2 = resolve(base(), full);
  check(s, "补齐后 → ok", r2.state === "ok", r2.state);
  check(s, "补齐后 effectiveGrades=声明 grades", JSON.stringify(r2.effectiveGrades) === JSON.stringify(grades), JSON.stringify(r2.effectiveGrades));
});

if (onlyStory && onlyStory !== STORY) {
  console.error(`fail ${onlyStory}: 未知 story`);
  process.exit(1);
}
if (failures.length) {
  for (const f of failures) console.error(`fail ${STORY}: ${f}`);
  process.exit(1);
}
if (!results.length) {
  console.error(`fail ${STORY}: 没有匹配的场景`);
  process.exit(1);
}
for (const s of results) console.log(`pass ${STORY}.${s}`);
