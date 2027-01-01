import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  auditAbilityComposition,
  evaluateAbilityCompositionGate,
  loadAbilityManifests,
  parseAbilityRef,
  resolveAbilityReferences,
  satisfiesAbilityRange,
  validateAbilityComposition,
  validatePackAbilityReferences,
} from "./ability-composition.js";
import { loadPatternDocs, planModuleScaffold, verifyDomainPattern } from "./domain-pattern.js";
import { buildPatternTransitionReport } from "./domain-pattern-transition.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function validManifest() {
  return {
    schema: "ability/1",
    id: "meeting-minutes",
    name: "会议记录能力包",
    version: "1.2.0",
    summary: "把会议录音转成逐字稿与纪要，并提供可复用的面板与看板片段。",
    contract: {
      input: "会议音频/转录流与会议元数据",
      output: "逐字稿、纪要、行动项与待确认清单",
      boundary: "不负责会议平台鉴权与会场录制控制；由宿主注入租户/用户/主题上下文",
    },
    toolkit: [
      {
        id: "minutes-summarize",
        name: "纪要生成工具",
        entry: "abilities/meeting/toolkit/meeting-tools.mjs",
        tests: ["abilities/meeting/toolkit/meeting-tools.test.mjs"],
        tools: [
          {
            name: "meeting_minutes_generate",
            description: "生成纪要",
            input: { type: "object", required: ["captureId"] },
            output: { type: "object", required: ["minutes"] },
            permission: "meeting:minutes",
            example: "meeting_minutes_generate({ captureId })",
            evaluation: "contract test",
          },
        ],
      },
    ],
    components: [
      {
        id: "minutes-panel",
        name: "纪要面板",
        layer: "composite",
        entry: "abilities/meeting/components/MinutesEditor.tsx",
        tests: ["abilities/meeting/components/meeting-components.test.mjs"],
        props: ["value", "onChange"],
        events: ["onChange"],
        slots: ["children"],
      },
    ],
    dashboards: [
      {
        id: "meeting-overview",
        name: "会议总览看板",
        route: "#/meeting",
        entry: "abilities/meeting/dashboards/meeting-overview.html",
        spec: "abilities/meeting/dashboards/meeting-overview.spec.json",
        tests: ["abilities/meeting/tests/meeting-kit.test.mjs"],
        widgets: [
          {
            id: "meeting-capture-status",
            name: "会议录音状态",
            type: "metric",
            binding: "meeting.capture.status",
            refresh: "on-event",
            actions: ["meeting_capture_start"],
          },
        ],
      },
    ],
    host_mount: { theme: "host", i18n: "host", auth: "host", tenancy: "host", router: "host" },
  };
}

test("validateAbilityComposition: contract 必需，toolkit/components/dashboards 可选且计入交付面", () => {
  const ok = validateAbilityComposition(validManifest(), { root: REPO_ROOT });
  assert.equal(ok.ok, true, ok.errors.map((e) => `${e.code}:${e.message}`).join("\n"));
  assert.deepEqual(ok.declared_surfaces, ["contract", "toolkit", "components", "dashboards"]);

  const contractOnly = validManifest();
  delete contractOnly.toolkit;
  delete contractOnly.components;
  delete contractOnly.dashboards;
  delete contractOnly.host_mount;
  const only = validateAbilityComposition(contractOnly, { root: REPO_ROOT });
  assert.equal(only.ok, true);
  assert.deepEqual(only.declared_surfaces, ["contract"]);

  const missingContract = validManifest();
  delete missingContract.contract;
  const bad = validateAbilityComposition(missingContract, { root: REPO_ROOT });
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.code === "ABILITY_CONTRACT_MISSING"));

  const dup = validManifest();
  dup.components.push({ ...validManifest().components[0] });
  const dupRes = validateAbilityComposition(dup, { root: REPO_ROOT });
  assert.equal(dupRes.ok, false);
  assert.ok(dupRes.errors.some((e) => e.code === "ABILITY_SURFACE_DUPLICATE"));

  const badEntry = validManifest();
  badEntry.components[0].entry = "abilities/does-not-exist.js";
  const entryRes = validateAbilityComposition(badEntry, { root: REPO_ROOT });
  assert.equal(entryRes.ok, false);
  assert.ok(entryRes.errors.some((e) => e.code === "ABILITY_SURFACE_ENTRY_MISSING"));

  // 声明/脚手架不再算交付：缺测试、缺宿主注入、缺 widget 契约全部 fail-closed。
  const declarationOnly = validManifest();
  delete declarationOnly.toolkit[0].tests;
  declarationOnly.toolkit[0].tools = [];
  declarationOnly.components[0].events = [];
  declarationOnly.dashboards[0].widgets = [];
  delete declarationOnly.host_mount;
  const strictRes = validateAbilityComposition(declarationOnly, { root: REPO_ROOT });
  assert.equal(strictRes.ok, false);
  for (const code of [
    "ABILITY_SURFACE_TESTS_REQUIRED",
    "ABILITY_TOOLKIT_TOOLS_REQUIRED",
    "ABILITY_COMPONENT_CONTRACT_INVALID",
    "ABILITY_DASHBOARD_WIDGETS_REQUIRED",
    "ABILITY_HOST_MOUNT_MISSING",
  ]) {
    assert.ok(strictRes.errors.some((e) => e.code === code), `expected ${code}`);
  }
});

test("auditAbilityComposition: requiring a real full kit referenced by >=2 packs", () => {
  const audit = auditAbilityComposition(REPO_ROOT);
  assert.equal(audit.ok, true, JSON.stringify(audit.errors));
  assert.ok(audit.counts.full_kits >= 1);
  assert.ok(audit.counts.cross_pack_kits >= 1);
  const meeting = audit.crossPackKits.find((k) => k.id === "meeting");
  assert.ok(meeting);
  assert.deepEqual(meeting.surfaces, ["contract", "toolkit", "components", "dashboards"]);
  assert.deepEqual(meeting.consumers, ["live-stage", "zhiyu"]);
  const gate = evaluateAbilityCompositionGate(REPO_ROOT);
  assert.equal(gate.status, "pass");
  assert.match(gate.detail, /kit=meeting@1\.1\.1/);
  assert.match(gate.detail, /packs=live-stage,zhiyu/);
});

test("resolveAbilityReferences: pack 只做 abilityId@range 语义引用并按版本范围解析", () => {
  assert.deepEqual(parseAbilityRef("meeting-minutes@^1.0.0"), { ok: true, id: "meeting-minutes", range: "^1.0.0" });
  assert.deepEqual(parseAbilityRef({ id: "meeting-minutes", range: "~1.2.0" }), { ok: true, id: "meeting-minutes", range: "~1.2.0" });
  assert.equal(parseAbilityRef("meeting-minutes").ok, false);
  assert.equal(satisfiesAbilityRange("1.2.0", "^1.0.0"), true);
  assert.equal(satisfiesAbilityRange("2.0.0", "^1.0.0"), false);
  assert.equal(satisfiesAbilityRange("1.2.5", "~1.2.0"), true);
  assert.equal(satisfiesAbilityRange("1.3.0", "~1.2.0"), false);
  assert.equal(satisfiesAbilityRange("1.2.0", ">=1.1.0 <2.0.0"), true);

  const manifests = new Map([["meeting-minutes", { id: "meeting-minutes", version: "1.2.0", __file: "abilities/meeting/minutes/ability.json" }]]);
  const ok = resolveAbilityReferences(["meeting-minutes@^1.0.0", { id: "meeting-minutes", range: "~1.2.0" }], manifests);
  assert.equal(ok.ok, true);
  assert.equal(ok.resolved.length, 2);
  assert.equal(ok.resolved[0].version, "1.2.0");

  const mismatch = resolveAbilityReferences([{ id: "meeting-minutes", range: "^2.0.0" }], manifests);
  assert.equal(mismatch.ok, false);
  assert.equal(mismatch.errors[0].code, "ABILITY_RANGE_MISMATCH");
  const missing = resolveAbilityReferences(["unknown-ability@^1.0.0"], manifests);
  assert.equal(missing.ok, false);
  assert.equal(missing.errors[0].code, "ABILITY_NOT_FOUND");
});

test("0.5.0 范式（active）带 ability-kits 模块与 ability-composition 能力/门，过渡规划按域切包并隔离共享 map", () => {
  const { docs } = loadPatternDocs({ root: REPO_ROOT });
  const v05 = docs.filter((d) => d.doc?.version === "0.5.0");
  assert.equal(v05.length, 5);
  for (const { doc } of v05) {
    assert.equal(doc.status, "active");
    assert.ok(doc.modules.some((m) => m.id === "ability-kits" && (m.uses || []).includes("ability-composition")), `${doc.id} 缺 ability-kits`);
    assert.ok((doc.platform_bindings?.required || []).some((c) => c.capability === "ability-composition"), `${doc.id} 缺能力声明`);
    assert.ok(doc.verification.some((g) => g.id === "ability-composition"), `${doc.id} 缺能力门`);
  }
  const report = buildPatternTransitionReport({ root: REPO_ROOT, patternId: "retrieval-catalog", from: "0.4.0", to: "0.5.0" });
  assert.equal(report.ok, true);
  assert.equal(report.counts.domains, 3);
  assert.equal(report.warnings.some((w) => w.code === "TRANSITION_TARGET_DRAFT"), false);
  assert.deepEqual(report.sharedFiles, ["docs/domain-patterns/domain-pattern-map.yaml"]);
  const owned = report.packets.flatMap((p) => p.owns.files);
  assert.equal(new Set(owned).size, owned.length, "各域工作包 owns.files 必须互不重叠");
  assert.ok(report.delta.newModules.some((m) => m.id === "ability-kits"));
  assert.ok(report.delta.newGates.some((g) => g.id === "ability-composition"));
  assert.match(report.serialPolicy, /integrator/);
});

test("education 作为 0.5.0 试点：pin 升到 retrieval-catalog@0.5.0，ability-composition 门与模块证据通过", () => {
  const report = verifyDomainPattern({ root: REPO_ROOT, domain: "education" });
  assert.equal(report.ok, true, `${report.pattern?.id}@${report.pattern?.version}`);
  assert.deepEqual(report.pattern, { id: "retrieval-catalog", version: "0.5.0", status: "active" });
  const gate = report.gates.find((g) => g.id === "ability-composition");
  assert.equal(gate?.status, "pass");
  assert.equal(report.moduleFiles.pending, 0);
  assert.equal(report.moduleFiles.implemented, report.moduleFiles.total);
  const scaffoldPlan = planModuleScaffold({ root: REPO_ROOT, domain: "education" });
  const abilityKits = scaffoldPlan.modules.find((m) => m.moduleId === "ability-kits");
  assert.equal(abilityKits?.readiness, "implemented");
  const implFile = path.join(REPO_ROOT, "domains/education/pattern-modules/retrieval-catalog/ability-kits/implementation.json");
  assert.ok(fs.existsSync(implFile));
  const impl = JSON.parse(fs.readFileSync(implFile, "utf8"));
  assert.equal(impl.status, "implemented");
  assert.ok(impl.platform_bindings.some((b) => b.capability === "ability-composition"));
});

test("abilities 目录兼容 ability.json 与旧版 ability/1 JSON，pack abilityRefs 全部可解析", () => {
  const { manifests, invalid } = loadAbilityManifests(REPO_ROOT);
  assert.deepEqual(invalid, []);
  assert.ok(manifests.size >= 17, `abilities=${manifests.size}`);
  assert.ok(manifests.has("site-publishing"));
  assert.ok(manifests.has("model-training-job"));
  assert.equal(manifests.get("site-publishing").summary, manifests.get("site-publishing").description);
  const packs = validatePackAbilityReferences(REPO_ROOT);
  assert.equal(packs.ok, true, JSON.stringify(packs.errors));
  assert.equal(packs.checked.length, 20);
  const meetingRefs = packs.references.filter((r) => r.id === "meeting").map((r) => r.pack).sort();
  assert.deepEqual(meetingRefs, ["live-stage", "zhiyu"]);
  assert.ok(packs.checked.every((p) => p.ok));
});
