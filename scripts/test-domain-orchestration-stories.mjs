#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario（无参被单元分片收集不算失败）
//
// 领域编排故事的场景级判据探针（openspec: domain-orchestration-carriers）。
//
// 每个编排故事的两条 Given/When/Then 场景在这里各有一条**真实**判据：读计划、
// 读蓝图、读模块实现的证据路径、读验证绑定清单与范式门，全部对仓内真实文件求值。
// 场景全部按 id 后缀分族（orch-1/orch-2/pkt-1/pkt-2/iter-1/iter-2），领域从
// 蓝图里按故事 id 反查——不靠 env，也不靠手填映射表。
//
//   node scripts/test-domain-orchestration-stories.mjs --story <id> --scenario <id>
//
// 退出码：0 = pass（stdout 打 `pass <story>.<scenario>: …`）｜1 = fail｜2 = 用法

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import {
  evaluateDomainOrchestration,
  loadOrchestrationBindings,
  planDomainOrchestration,
} from "../lib/domain-orchestration.js";
import { verifyDomainPattern } from "../lib/domain-pattern.js";
import { resolveGovernance } from "../lib/workflow-templates.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const readYaml = (rel) => yaml.load(fs.readFileSync(path.join(ROOT, rel), "utf8"));
const sweep = process.argv.includes("--sweep");

// ── --sweep：遍历所有蓝图里带 domain-orchestration 载体的故事场景，逐条真跑 ──
// 闸用它把"每条场景都过"变成可复现的一条命令；单场景模式仍按 --story/--scenario。
if (sweep) {
  const { execFileSync } = await import("node:child_process");
  const dir = path.join(ROOT, "product-blueprints");
  const pairs = [];
  for (const name of fs.readdirSync(dir).sort()) {
    if (!name.endsWith(".yaml")) continue;
    const doc = readYaml(`product-blueprints/${name}`);
    for (const s of Array.isArray(doc?.user_stories) ? doc.user_stories : []) {
      const linked = (s?.links?.changes || []).some((c) => String(c).startsWith("domain-orchestration-"));
      if (!linked) continue;
      for (const a of Array.isArray(s?.acceptance) ? s.acceptance : []) pairs.push([s.id, a?.id]);
    }
  }
  let pass = 0;
  const failures = [];
  for (const [sid, scid] of pairs) {
    try {
      const out = execFileSync(process.execPath, [fileURLToPath(import.meta.url), "--story", sid, "--scenario", scid], { encoding: "utf8", timeout: 180000 });
      if (/^pass /m.test(out)) pass += 1; else failures.push(`${sid}.${scid}: 无 pass 行`);
    } catch (e) {
      failures.push(`${sid}.${scid}: ${String(e.stdout || e.message).trim().split("\n").pop().slice(0, 180)}`);
    }
  }
  console.log(`编排场景全量：scenarios=${pairs.length} pass=${pass} fail=${failures.length}`);
  for (const f of failures.slice(0, 20)) console.error(`  ✘ ${f}`);
  process.exit(failures.length === 0 ? 0 : 1);
}

const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) {
  console.error("usage: node scripts/test-domain-orchestration-stories.mjs --story <id> --scenario <id> | --sweep");
  process.exit(0);
}
const fail = (msg) => {
  console.error(`fail ${story}.${scenario}: ${msg}`);
  process.exit(1);
};
const assert = (cond, msg) => {
  if (!cond) fail(msg);
};

// ── locate the blueprint that owns this story ───────────────────────────────
function findDomain() {
  const dir = path.join(ROOT, "product-blueprints");
  for (const name of fs.readdirSync(dir).sort()) {
    if (!name.endsWith(".yaml")) continue;
    const doc = readYaml(`product-blueprints/${name}`);
    const stories = Array.isArray(doc?.user_stories) ? doc.user_stories : [];
    if (stories.some((s) => s?.id === story)) {
      return { domain: name.replace(/\.yaml$/, ""), doc };
    }
  }
  return null;
}

const found = findDomain();
assert(found, `故事 ${story} 不在任何产品蓝图里`);
const { domain, doc: blueprint } = found;

const FAMILY = ["orch-1", "orch-2", "pkt-1", "pkt-2", "iter-1", "iter-2"];
const family = FAMILY.find((f) => scenario.endsWith(`-${f}`));
assert(family, `未知场景族：${scenario}（支持 ${FAMILY.join("/")}）`);

// ── the story's own acceptance must contain this scenario ──────────────────
const storyDoc = (blueprint.user_stories || []).find((s) => s?.id === story);
assert(storyDoc, `蓝图 ${domain} 里没有故事 ${story}`);
const scenarioDoc = (storyDoc.acceptance || []).find((a) => a?.id === scenario);
assert(scenarioDoc, `故事 ${story} 没有场景 ${scenario}`);
for (const seg of ["given", "when", "then"]) {
  assert(typeof scenarioDoc[seg] === "string" && scenarioDoc[seg].trim(), `场景 ${scenario} 缺 ${seg} 段`);
}

// ── pattern modules of this domain (real implementation.json files) ────────
function moduleImplementations() {
  const pin = String(blueprint?.pattern || "");
  const [patternId] = pin.split("@");
  const base = path.join(ROOT, "domains", domain, "pattern-modules");
  if (!patternId || !fs.existsSync(base)) return { patternId, rows: [] };
  const rows = [];
  const patternDir = path.join(base, patternId);
  if (!fs.existsSync(patternDir)) return { patternId, rows };
  for (const moduleId of fs.readdirSync(patternDir).sort()) {
    const impl = path.join(patternDir, moduleId, "implementation.json");
    if (!fs.existsSync(impl)) continue;
    rows.push({ moduleId, doc: JSON.parse(fs.readFileSync(impl, "utf8")) });
  }
  return { patternId, rows };
}

function capabilityNames() {
  const doc = readYaml("docs/domain-patterns/platform-capabilities.yaml");
  // 注册表形态是 capabilities.<id>: {…} 映射（不是数组）；数组形态留作兼容。
  const caps = doc?.capabilities;
  if (Array.isArray(caps)) return new Set(caps.map((c) => c?.id).filter(Boolean));
  if (caps && typeof caps === "object") return new Set(Object.keys(caps));
  return new Set();
}

/** Disjointness detector — the same rule the packet plan must satisfy. */
function ownershipConflicts(packets) {
  const stories = new Map();
  const fragments = new Map();
  const conflicts = [];
  for (const pkt of packets) {
    for (const s of pkt.owns?.stories || []) {
      if (stories.has(s)) conflicts.push(`story ${s} 同时属于 ${stories.get(s)} 与 ${pkt.packetId}`);
      else stories.set(s, pkt.packetId);
    }
    const frag = pkt.owns?.bindingFragment;
    if (frag) {
      if (fragments.has(frag)) conflicts.push(`分片 ${frag} 同时属于 ${fragments.get(frag)} 与 ${pkt.packetId}`);
      else fragments.set(frag, pkt.packetId);
    }
  }
  return conflicts;
}

const CHECKS = {
  "orch-1"() {
    // 扫描 → 切包：包的所有权必须互不重叠，且每包带确定性验收命令。
    const plan = planDomainOrchestration(domain, { root: ROOT, maxSlots: 18 });
    assert(plan.packetCount >= 1, `${domain} 的编排计划切不出任何工作包`);
    const conflicts = ownershipConflicts(plan.packets);
    assert(conflicts.length === 0, `工作包所有权冲突：${conflicts.join("；")}`);
    for (const pkt of plan.packets) {
      assert(Array.isArray(pkt.verifyCommands) && pkt.verifyCommands.length >= 2, `${pkt.packetId} 缺确定性验收命令`);
    }
    // 批次 CI 是治理不变量，不是口头承诺：从模式 manifest 解析出真实治理面，
    // 断言 batch-ci-before-release 在册、批次验证 required、不允许逐包落地。
    const mode = JSON.parse(fs.readFileSync(path.join(ROOT, "modes/orchestration-solution/mode.json"), "utf8"));
    const resolved = resolveGovernance({
      governance: mode.governance ?? null,
      strategy: mode?.orchestration?.strategy ?? "batch",
      repoRoot: ROOT,
      modeId: mode.id,
    });
    assert(resolved.ok, `编排模式的治理面解析失败：${(resolved.errors || []).join("；")}`);
    const gov = resolved.governance;
    assert((gov.invariants || []).includes("batch-ci-before-release"), "编排模式未声明 batch-ci-before-release 不变量");
    assert(String(gov?.verification?.batch || "") === "required", "编排模式的批次验证不是 required");
    assert(gov?.release?.allowPerPacketLand !== true, "编排模式允许逐包落地——绕过了批次 CI 与发布审批");
    assert(gov?.release?.requiresBatchCi === true, "编排模式的发布未强制批次 CI");
    return `切出 ${plan.packetCount} 个互不重叠工作包，每包 ≥2 条验收命令；治理模板 ${gov.template} 强制批次 CI 与显式发布`;
  },
  "orch-2"() {
    // "已实现"必须指向真实证据；没落模块的领域必须如实报 gap，不能把 scaffold 当成 implemented。
    const { patternId, rows } = moduleImplementations();
    const gates = verifyDomainPattern({ root: ROOT, domain })?.gates || [];
    assert(gates.length > 0, `${domain} 的范式门为空`);
    for (const g of gates) {
      assert(["pass", "gap", "pending"].includes(g.status), `范式门 ${g.id} 状态未知：${g.status}`);
    }
    if (!patternId || rows.length === 0) {
      // 未 pin / 未落模块：审计必须自己把这条缺口说出来，探针才承认"如实"。
      // 范式门每领域不同（未 pin 是「pattern」，已 pin 是「platform-bindings」等），
      // 所以判据取"整体不通过 + 至少一条 gap"，并点名是哪几条。
      const gapRows = gates.filter((g) => g.status !== "pass");
      assert(gapRows.length > 0,
        `${domain} 没有 ${patternId || "pattern"} 模块实现，但范式门全部报 pass——缺口被掩盖`);
      return `${domain} 未落 ${patternId || "pattern"} 模块实现；范式门如实报 gap：${gapRows.map((g) => g.id).join(",")}，不冒充 implemented`;
    }
    const evidenceCount = { total: 0, external: 0, story: 0, bad: [] };
    for (const { moduleId, doc } of rows) {
      if (doc?.status !== "implemented") continue;
      const evidence = Array.isArray(doc?.evidence) ? doc.evidence : [];
      if (evidence.length === 0) evidenceCount.bad.push(`${moduleId}: 无证据条目`);
      for (const item of evidence) {
        const raw = String(item).trim();
        // 与核心 parseModuleEvidenceEntry 同一约定：path:/external:/story:/裸路径。
        if (raw.startsWith("story:")) { evidenceCount.story += 1; continue; }
        if (raw.startsWith("external:") || raw.startsWith("../")) {
          // 兄弟产品仓入口：本机 CI 不要求存在，但条目必须指向非空目标。
          if (raw.replace(/^external:/, "").trim().length <= 3) evidenceCount.bad.push(`${moduleId}: 外部证据为空 ${raw}`);
          else evidenceCount.external += 1;
          continue;
        }
        const rel = raw.startsWith("path:") ? raw.slice("path:".length).trim() : raw;
        evidenceCount.total += 1;
        if (!rel || !fs.existsSync(path.join(ROOT, rel))) evidenceCount.bad.push(`${moduleId}: 证据路径不存在 ${rel || "(空)"}`);
      }
    }
    assert(evidenceCount.bad.length === 0, `模块证据不成立：${evidenceCount.bad.slice(0, 4).join("；")}`);
    const caps = capabilityNames();
    const badCaps = [];
    for (const { moduleId, doc } of rows) {
      for (const b of Array.isArray(doc?.platform_bindings) ? doc.platform_bindings : []) {
        const cap = String(b?.capability || "");
        if (!cap || !caps.has(cap)) badCaps.push(`${moduleId}:${cap || "(空)"}`);
      }
    }
    assert(badCaps.length === 0, `模块绑定的能力不在 platform-capabilities 注册表：${badCaps.slice(0, 4).join(", ")}`);
    const gap = gates.filter((g) => g.status !== "pass").map((g) => g.id);
    return `${rows.length} 个模块的 ${evidenceCount.total} 条本仓证据全部落盘（另有 ${evidenceCount.external} 条兄弟仓入口、${evidenceCount.story} 条故事引用）、能力绑定全部在册；范式门 ${gates.length - gap.length}/${gates.length} pass${gap.length ? `，如实记 gap：${gap.join(",")}` : ""}`;
  },
  "pkt-1"() {
    // 18 槽上限与每包独立槽位：并发不超限，槽位不重复。
    const plan = planDomainOrchestration(domain, { root: ROOT, maxSlots: 18 });
    assert(plan.maxSlots <= 18, `槽位上限 ${plan.maxSlots} 超过 18`);
    assert(plan.packetCount <= plan.maxSlots, `包数 ${plan.packetCount} 超过槽位 ${plan.maxSlots}`);
    const slots = plan.packets.map((p) => p.slot);
    assert(new Set(slots).size === slots.length, `槽位重复：${slots.join(",")}`);
    for (const pkt of plan.packets) {
      assert(pkt.owns?.bindingFragment, `${pkt.packetId} 没有独占的验证绑定分片`);
    }
    return `${plan.packetCount} 包占 ${slots.length} 个互不重复槽位（上限 ${plan.maxSlots}）`;
  },
  "pkt-2"() {
    // 冲突闸必须真的会响：真实计划无冲突 + 合成冲突必被检出（负例自证）。
    const plan = planDomainOrchestration(domain, { root: ROOT, maxSlots: 18 });
    const real = ownershipConflicts(plan.packets);
    assert(real.length === 0, `真实计划存在冲突：${real.join("；")}`);
    const first = plan.packets[0];
    const dupStory = first?.owns?.stories?.[0];
    assert(dupStory, `${first?.packetId || "pkt-1"} 不拥有任何故事，合成冲突无从构造`);
    const synthetic = [
      { packetId: "pkt-A", owns: { stories: [dupStory], bindingFragment: "verification/bindings/synthetic-a.yaml" } },
      { packetId: "pkt-B", owns: { stories: [dupStory], bindingFragment: "verification/bindings/synthetic-b.yaml" } },
    ];
    const detected = ownershipConflicts(synthetic);
    assert(detected.length > 0, "冲突闸对合成的重叠所有权没有报冲突——闸不会响");
    const fragDup = ownershipConflicts([
      { packetId: "pkt-A", owns: { stories: [], bindingFragment: "verification/bindings/same.yaml" } },
      { packetId: "pkt-B", owns: { stories: [], bindingFragment: "verification/bindings/same.yaml" } },
    ]);
    assert(fragDup.length > 0, "冲突闸对重复的绑定分片没有报冲突");
    return `真实计划 0 冲突；合成冲突被检出（story 重叠 + 分片重复两类）`;
  },
  "iter-1"() {
    // 绑定必须指向真实存在的测试文件，故事/场景必须能在蓝图里解析。
    const manifest = loadOrchestrationBindings({ root: ROOT });
    assert(manifest.ok, `验证绑定清单有错误：${manifest.errors.slice(0, 3).join("；")}`);
    const mine = manifest.bindings.filter((b) => b.blueprintRel === `product-blueprints/${domain}.yaml`);
    assert(mine.length >= 2, `${domain} 只有 ${mine.length} 条场景级绑定（至少 2 条）`);
    const covered = mine.filter((b) => b.story === story && b.scenario === scenario);
    assert(covered.length > 0, `本场景 ${scenario} 没有 verification/bindings 登记`);
    for (const b of mine) {
      for (const t of b.tests || []) {
        assert(fs.existsSync(path.join(ROOT, t.file)), `绑定 ${b.id} 指向不存在的测试文件：${t.file}`);
      }
    }
    return `${domain} ${mine.length} 条绑定全部指向真实测试文件，本场景已登记`;
  },
  "iter-2"() {
    // 自迭代收敛：编排评估如实报 ok/gap；门与绑定缺口不能被伪装成 pass。
    const report = evaluateDomainOrchestration(domain, { root: ROOT });
    assert(report.checks.length >= 6, `${domain} 编排检查项不足：${report.checks.length}`);
    for (const c of report.checks) {
      assert(typeof c.ok === "boolean", `${c.id} 的状态不是布尔——无法区分 pass 与 gap`);
      assert(typeof c.detail === "string" && c.detail.length > 0, `${c.id} 缺可读证据说明`);
    }
    const gaps = report.checks.filter((c) => !c.ok).map((c) => c.id);
    assert(
      (report.ok && gaps.length === 0) || (!report.ok && gaps.length > 0 && report.gaps.join(",") === gaps.join(",")),
      `评估结论与逐项检查不一致：ok=${report.ok} gaps=${report.gaps.join(",")}`,
    );
    assert(Array.isArray(report.stories) && report.stories.length >= 2, `${domain} 长程编排故事不足 2 条`);
    return `编排评估 ${report.ok ? "全绿" : `如实记 gap：${gaps.join(",")}`}，${report.stories.length} 条长程故事 + ${report.bindings.length} 条绑定`;
  },
};

const check = CHECKS[family];
const detail = check();
console.log(`pass ${story}.${scenario}: ${detail}`);
