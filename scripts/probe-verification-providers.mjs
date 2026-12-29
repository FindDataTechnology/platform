#!/usr/bin/env node
// 验收探针：us-vs-provider-contract（含 L2 未实现、重复注册、未知 provider 三个反例）
import { get, list, register } from "../lib/verification-providers/index.js";
import { createInMemoryMemory, createLocalJsonMemory } from "../lib/verification-providers/memory.js";
import { createL0NumericVerifier } from "../lib/verification-providers/verifier.js";

const STORY = "us-vs-provider-contract";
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

// 同一接口的第二份 verifier 实现（证明实现可换，结构必须一致）
function createEchoVerifier() {
  return {
    kind: "verifier",
    id: "echo-l0",
    maxLevel: () => "L0",
    check(c) {
      return {
        schema: "verification-verdict/1",
        claim_id: c?.id ?? null,
        state: "undetermined",
        reason: "not_implemented",
        bound: 0,
        children: [],
        demoted_by: [],
      };
    },
  };
}

run("acc-us-vs-provider-contract-1", () => {
  const s = "acc-us-vs-provider-contract-1";
  check(s, "注册 local-json", register("memory", "local-json", createLocalJsonMemory()).ok === true);
  check(s, "注册 in-memory", register("memory", "in-memory", createInMemoryMemory()).ok === true);
  const memoryIds = list("memory");
  check(s, "list 可枚举两个 memory 实现", memoryIds.includes("local-json") && memoryIds.includes("in-memory"), JSON.stringify(memoryIds));

  const local = get("memory", "local-json");
  const mem = get("memory", "in-memory");
  check(s, "两份 memory 实现可取到", local.ok === true && mem.ok === true);
  if (local.ok && mem.ok) {
    const w1 = local.impl.write("probe", "k", 1);
    const w2 = mem.impl.write("probe", "k", 1);
    check(s, "write 返回键集合一致", JSON.stringify(Object.keys(w1).sort()) === JSON.stringify(Object.keys(w2).sort()), `${Object.keys(w1)} vs ${Object.keys(w2)}`);
    const r1 = local.impl.read("probe", "k");
    const r2 = mem.impl.read("probe", "k");
    check(s, "read 返回键集合一致", JSON.stringify(Object.keys(r1).sort()) === JSON.stringify(Object.keys(r2).sort()), `${Object.keys(r1)} vs ${Object.keys(r2)}`);
    check(s, "read 值一致", r1.value === r2.value, `${r1.value} vs ${r2.value}`);
  }

  check(s, "注册 l0-numeric", register("verifier", "l0-numeric", createL0NumericVerifier()).ok === true);
  check(s, "注册 echo-l0", register("verifier", "echo-l0", createEchoVerifier()).ok === true);
  const v1 = get("verifier", "l0-numeric");
  const v2 = get("verifier", "echo-l0");
  if (v1.ok && v2.ok) {
    const l0 = claim({ evidence: [{ id: "e", value: 120, bound: 0.1 }] });
    const a = v1.impl.check(l0);
    const b = v2.impl.check(l0);
    check(s, "两份 verifier 返回同 schema", a.schema === "verification-verdict/1" && b.schema === "verification-verdict/1", `${a.schema}/${b.schema}`);
    check(s, "两份 verifier 字段集一致", JSON.stringify(Object.keys(a).sort()) === JSON.stringify(Object.keys(b).sort()), `${Object.keys(a)} vs ${Object.keys(b)}`);
  }

  const dup = register("verifier", "l0-numeric", createL0NumericVerifier());
  check(s, "重复注册无 replace → PROVIDER_DUPLICATE", dup.ok === false && dup.code === "PROVIDER_DUPLICATE", JSON.stringify(dup));
  const replaced = register("verifier", "l0-numeric", createL0NumericVerifier(), { replace: true });
  check(s, "replace:true 覆盖成功", replaced.ok === true, JSON.stringify(replaced));
});

run("acc-us-vs-provider-contract-2", () => {
  const s = "acc-us-vs-provider-contract-2";
  // 单场景跑时注册表是空的：本场景自带内置实现，保证可单独复跑。
  register("verifier", "l0-numeric", createL0NumericVerifier(), { replace: true });
  const v = get("verifier", "l0-numeric");
  check(s, "l0-numeric 可取到", v.ok === true);
  if (!v.ok) return;
  check(s, "maxLevel()=L0", v.impl.maxLevel() === "L0", v.impl.maxLevel());

  let threw = false;
  let l2;
  try {
    l2 = v.impl.check(claim({ level: "L2", evidence: [{ id: "e", value: 120, bound: 0.1 }] }));
  } catch {
    threw = true;
  }
  check(s, "L2 claim 不抛错", threw === false);
  check(s, "L2 claim → undetermined", l2?.state === "undetermined", l2?.state);
  check(s, "L2 claim reason=not_implemented", l2?.reason === "not_implemented", l2?.reason);
  check(s, "L2 claim 不是 pass", l2?.state !== "pass", l2?.state);

  const l0 = v.impl.check(claim({ evidence: [{ id: "e", value: 120.5, bound: 0.5 }] }));
  check(s, "L0 claim 有证据 → pass", l0.state === "pass", l0.state);

  const unknown = get("verifier", "no-such-impl");
  check(s, "未知 provider → PROVIDER_NOT_FOUND", unknown.ok === false && unknown.code === "PROVIDER_NOT_FOUND", JSON.stringify(unknown));
  const unknownKind = get("no-such-kind", "x");
  check(s, "未知 kind → PROVIDER_NOT_FOUND", unknownKind.ok === false && unknownKind.code === "PROVIDER_NOT_FOUND", JSON.stringify(unknownKind));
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
