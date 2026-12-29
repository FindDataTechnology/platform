#!/usr/bin/env node
// 验收探针：us-vs-kernel-tri-state（D8 约定：每条场景含反例）
// node scripts/probe-verification-kernel.mjs [--story us-vs-kernel-tri-state] [--scenario acc-...]
import { combine, evaluate, VERDICT_REASONS } from "../lib/verification-kernel.js";

const STORY = "us-vs-kernel-tri-state";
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

const claim = (over = {}) => ({
  schema: "verification-claim/1",
  id: "fan-axial.airflow",
  metric: "airflow",
  unit: "m3/h",
  level: "L0",
  target: { value: 120, tolerance: 0.05 },
  evidence: [],
  ...over,
});

run("acc-us-vs-kernel-tri-state-1", () => {
  const s = "acc-us-vs-kernel-tri-state-1";

  const noEvidence = evaluate(claim());
  check(s, "缺证据 → undetermined", noEvidence.state === "undetermined", noEvidence.state);
  check(s, "缺证据 reason=missing_evidence", noEvidence.reason === "missing_evidence", noEvidence.reason);
  check(s, "缺证据 ≠ pass", noEvidence.state !== "pass", noEvidence.state);

  const overLevel = evaluate(claim({ level: "L2", evidence: [{ id: "e1", value: 120, bound: 0.1 }] }), {
    maxLevel: "L0",
  });
  check(s, "等级不足 → undetermined", overLevel.state === "undetermined", overLevel.state);
  check(s, "等级不足 reason=no_verifier", overLevel.reason === "no_verifier", overLevel.reason);

  const inside = evaluate(claim({ evidence: [{ id: "e1", value: 120.5, bound: 0.5 }] }), { maxLevel: "L0" });
  check(s, "区间内含 → pass", inside.state === "pass", inside.state);
  check(s, "区间内含 reason=within_tolerance", inside.reason === "within_tolerance", inside.reason);

  for (const v of [noEvidence, overLevel, inside]) {
    check(s, "reason 属于封闭枚举", VERDICT_REASONS.includes(v.reason), v.reason);
    check(s, "schema=verification-verdict/1", v.schema === "verification-verdict/1", v.schema);
  }
});

run("acc-us-vs-kernel-tri-state-2", () => {
  const s = "acc-us-vs-kernel-tri-state-2";

  const mixed = combine([
    { claim_id: "a", state: "pass", bound: 0.2 },
    { claim_id: "b", state: "undetermined", bound: 0.9 },
  ]);
  check(s, "含 undetermined → 父 undetermined", mixed.state === "undetermined", mixed.state);
  check(s, "父 reason=weakest_child", mixed.reason === "weakest_child", mixed.reason);
  check(s, "父 bound>=0.9", mixed.bound >= 0.9, String(mixed.bound));
  check(s, "父 bound=max(child)", mixed.bound === 0.9, String(mixed.bound));
  check(s, "demoted_by 含 undetermined 子件", mixed.demoted_by.includes("b"), JSON.stringify(mixed.demoted_by));

  const failing = combine([
    { claim_id: "a", state: "pass", bound: 0.2 },
    { claim_id: "c", state: "fail", bound: 0.3 },
  ]);
  check(s, "含 fail → 父 fail", failing.state === "fail", failing.state);
  check(s, "fail 子件记入 demoted_by", failing.demoted_by.includes("c"), JSON.stringify(failing.demoted_by));

  const allPass = combine([
    { claim_id: "a", state: "pass", bound: 0.2 },
    { claim_id: "d", state: "pass", bound: 0.7 },
  ]);
  check(s, "全 pass → 父 pass", allPass.state === "pass", allPass.state);
  check(s, "全 pass 父 bound 为子件最大", allPass.bound === 0.7, String(allPass.bound));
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
