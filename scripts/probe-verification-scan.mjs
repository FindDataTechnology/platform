#!/usr/bin/env node
// 验收探针：us-vs-domain-scan（含不可测目标、缺成本两个反例）
import { scan } from "../lib/verification-scan.js";

const STORY = "us-vs-domain-scan";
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

const spec = (over = {}) => ({
  schema: "domain-spec/1",
  name: "long-tail-axial-fan",
  verifier_source: "local",
  coverage: "0.3",
  cost_per_run: { value: 40, unit: "min" },
  target: { text: "风量提升 8%", measurable: true, metric: "airflow", unit: "m3/h", tolerance: 0.05 },
  ...over,
});

const QUARTER_KEYS = ["q1_verifier", "q2_coverage", "q3_cost", "q4_measurable"];

run("acc-us-vs-domain-scan-1", () => {
  const s = "acc-us-vs-domain-scan-1";
  const local = scan(spec());
  check(s, "schema=verification-scan/1", local.schema === "verification-scan/1", local.schema);
  for (const k of QUARTER_KEYS) check(s, `四问含 ${k}`, Object.hasOwn(local, k));
  check(s, "local → grade=L1", local.grade === "L1", local.grade);
  check(s, "q3_cost 含值与单位", local.q3_cost.status === "known" && local.q3_cost.value === 40 && local.q3_cost.unit === "min", JSON.stringify(local.q3_cost));
  check(s, "next 非空且指向判定核", typeof local.next?.kernel === "string" && local.next.kernel.includes("verification-kernel"), JSON.stringify(local.next));

  const delegated = scan(spec({ verifier_source: "delegated" }));
  check(s, "delegated → grade=L2", delegated.grade === "L2", delegated.grade);
  const literature = scan(spec({ verifier_source: "literature" }));
  check(s, "literature → grade=L3", literature.grade === "L3", literature.grade);
  check(s, "literature 不可执行", literature.q1_verifier.executable === false, String(literature.q1_verifier.executable));
});

run("acc-us-vs-domain-scan-2", () => {
  const s = "acc-us-vs-domain-scan-2";
  const vague = scan(spec({ target: { text: "更好用", measurable: false } }));
  check(s, "目标不可测 → blocked", vague.verdict === "blocked", vague.verdict);
  check(s, "要求签指标契约", vague.next?.requiresContractSignature === true, JSON.stringify(vague.next));
  const fields = vague.next?.contractFields ?? [];
  for (const f of ["metric", "unit", "tolerance", "owner"]) check(s, `待签字段含 ${f}`, fields.includes(f), JSON.stringify(fields));
  check(s, "不生成样板", vague.templateGenerated === false, String(vague.templateGenerated));
  check(s, "verdict 不是 draft", vague.verdict !== "draft", vague.verdict);

  const fixed = scan(
    spec({ target: { text: "风量提升 8%", measurable: true, metric: "airflow", unit: "m3/h", tolerance: 0.05 } }),
  );
  check(s, "补齐指标后非 blocked", fixed.verdict !== "blocked", fixed.verdict);

  const noCost = scan(spec({ cost_per_run: undefined }));
  check(s, "缺成本 → q3_cost unknown", noCost.q3_cost.status === "unknown", JSON.stringify(noCost.q3_cost));
  check(s, "缺成本 → verdict 最高 draft", noCost.verdict === "draft", noCost.verdict);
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
