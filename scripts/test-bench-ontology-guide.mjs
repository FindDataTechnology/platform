// 知验台本体说明 + 事件层契约（openspec: add-bench-ontology-event-awareness，任务 1.1）。
//
// Run: node --test scripts/test-bench-ontology-guide.mjs
//
// 两条真源钉在一起：人读 `docs/bench-ontology-guide.md`，机读
// `lib/bench-ontology-event-contract.js`。每条正向断言下面都有能红一次的负例
// ——文档对拍用「删掉一个字串」证明它会红，校验器用真缺字段的声明证明它会红。

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  BENCH_EVENT_CONTRACT,
  BENCH_EVENT_KIND,
  BENCH_EVENT_RELATION_KINDS,
  BENCH_EVENT_WRITE_GATE,
  BENCH_ONTOLOGY_EVENT_LAYER_MISSING,
  BENCH_ONTOLOGY_KEY_UNKNOWN,
  validateOntologyEventContract,
} from "../lib/bench-ontology-event-contract.js";

const GUIDE_PATH = fileURLToPath(
  new URL(`../${BENCH_EVENT_CONTRACT.guide_path}`, import.meta.url),
);

const readGuide = () => readFileSync(GUIDE_PATH, "utf8");

// 文档对拍用的字串：四要素 + 写闸四条规则，全部从契约里取，避免测试里再抄一份
// 真源。`extra` 是契约形状之外、但人读说明必须点名的东西（错误码与 path 给读者）。
const docNeedles = () => {
  const needles = new Set([
    "event_kind",
    `"${BENCH_EVENT_KIND}"`,
    "event_types",
    "write_gate",
    BENCH_EVENT_WRITE_GATE,
    ...BENCH_EVENT_CONTRACT.write_gate.rules.map((r) => r.prefix ?? r.field),
    ...BENCH_EVENT_RELATION_KINDS,
    // 说明必须写明 event_types 的形状规则（spec：「非空字符串数组（闭集）」），
    // 只写字段名不算讲清事件层。
    "非空字符串数组",
    "闭集",
    "域模板",
    "ISO-8601",
    BENCH_ONTOLOGY_EVENT_LAYER_MISSING,
    "bench.ontology.event_types",
    "bench.ontology.write_gate",
    "bench.ontology.participant_relation_kinds",
    "validateOntologyEventContract",
  ]);
  return [...needles];
};

/** 文档缺口：说明里没写到的契约字串。空数组 = 文档与契约一致。 */
const guideGaps = (text) => docNeedles().filter((needle) => !text.includes(needle));

// 事件层两节：契约表 + 写闸。四要素必须在这两节里讲全——读者是 Builder，
// 翻到这两节就要能写完 ontology 子块；只把字串散在文末报错节里不算讲清。
const EVENT_LAYER_START = "## 事件层契约";
const EVENT_LAYER_END = "## bench 声明块怎么写";

const eventLayerText = (text) => {
  const start = text.indexOf(EVENT_LAYER_START);
  const end = text.indexOf(EVENT_LAYER_END);
  if (start === -1 || end === -1 || end <= start) return "";
  return text.slice(start, end);
};

const eventLayerNeedles = () => [
  "event_kind",
  `"${BENCH_EVENT_KIND}"`,
  "event_types",
  "write_gate",
  BENCH_EVENT_WRITE_GATE,
  ...BENCH_EVENT_CONTRACT.write_gate.rules.map((r) => r.prefix ?? r.field),
  ...BENCH_EVENT_RELATION_KINDS,
  "非空字符串数组",
  "闭集",
  "域模板",
  "ISO-8601",
];

/** 事件层两节自身的缺口：空数组 = Builder 翻到这两节就能照契约写声明。 */
const eventLayerGaps = (text) => {
  const section = eventLayerText(text);
  return eventLayerNeedles().filter((needle) => !section.includes(needle));
};

/** 样例与契约的缺口：能解析只是第一步，四要素要逐项对上。 */
const sampleGaps = (decl) => {
  const gaps = [];
  const block = decl?.bench?.ontology ?? {};
  const eventTypes = block.event_types;
  if (!Array.isArray(eventTypes) || eventTypes.length === 0) {
    gaps.push("event_types");
  } else {
    if (eventTypes.some((t) => typeof t !== "string" || !t.trim())) gaps.push("event_types:item");
    if (new Set(eventTypes).size !== eventTypes.length) gaps.push("event_types:duplicate");
  }
  if (block.write_gate !== BENCH_EVENT_WRITE_GATE) gaps.push("write_gate");
  const kinds = Array.isArray(block.participant_relation_kinds) ? block.participant_relation_kinds : [];
  for (const kind of BENCH_EVENT_RELATION_KINDS) {
    if (!kinds.includes(kind)) gaps.push(`participant_relation_kinds:${kind}`);
  }
  return gaps;
};

const COMPLETE_ONTOLOGY = {
  event_types: ["hearing", "verdict"],
  write_gate: "validate_event",
  participant_relation_kinds: ["actor_of", "affects"],
};

const missingLayer = (errors, field) =>
  errors.filter(
    (e) => e.code === BENCH_ONTOLOGY_EVENT_LAYER_MISSING && e.path === `bench.ontology.${field}`,
  );

test("四要素齐全：event_kind=event、event_types 闭集、write_gate、两种参与者关系", () => {
  assert.equal(BENCH_EVENT_CONTRACT.event_kind, "event");
  assert.equal(BENCH_EVENT_KIND, "event");

  const eventTypes = BENCH_EVENT_CONTRACT.event_types;
  assert.equal(eventTypes.closed, true);
  assert.equal(eventTypes.source, "domain-template");
  assert.equal(eventTypes.min_items, 1);

  assert.equal(BENCH_EVENT_CONTRACT.write_gate.name, "validate_event");
  assert.equal(BENCH_EVENT_WRITE_GATE, "validate_event");
  assert.deepEqual(
    BENCH_EVENT_CONTRACT.write_gate.rules.map((r) => r.field),
    ["event_type", "occurred_at", "ends_at", "external_key"],
  );
  const prefixRule = BENCH_EVENT_CONTRACT.write_gate.rules.find((r) => r.field === "external_key");
  assert.equal(prefixRule.prefix, "event:<event_type>:");

  assert.deepEqual([...BENCH_EVENT_RELATION_KINDS], ["actor_of", "affects"]);
  assert.deepEqual([...BENCH_EVENT_CONTRACT.participant_relation_kinds], ["actor_of", "affects"]);
});

test("契约是冻结常量：读者拿到契约，不是可被就地改写的对象", () => {
  assert.equal(Object.isFrozen(BENCH_EVENT_CONTRACT), true);
  assert.equal(Object.isFrozen(BENCH_EVENT_CONTRACT.write_gate.rules), true);
  assert.equal(Object.isFrozen(BENCH_EVENT_CONTRACT.participant_relation_kinds), true);
});

test("人读说明与机读契约一致（四要素 + 写闸四条规则都在）", () => {
  assert.deepEqual(guideGaps(readGuide()), []);
});

test("文档对拍会红：删掉任一字串即被点名（负例自证）", () => {
  const guide = readGuide();
  const withoutEndsAt = guide.replaceAll("ends_at", "");
  assert.deepEqual(guideGaps(withoutEndsAt), ["ends_at"]);

  const withoutAffects = guide.replaceAll("affects", "");
  assert.ok(guideGaps(withoutAffects).includes("affects"));

  // 只写实体与关系、没提事件层的说明：所有事件层字串全缺。
  assert.ok(guideGaps("本体说明：entity_types 与 relation_kinds。").length >= 10);
});

test("事件层两节自身写全四要素与四条写闸规则（散到别处不算）", () => {
  assert.deepEqual(eventLayerGaps(readGuide()), []);

  // 负例：把两节抽走 → 每根针都被点名，而不是靠全局字串命中。
  const guide = readGuide();
  const withoutSection = guide.replace(eventLayerText(guide), "");
  assert.deepEqual(eventLayerGaps(withoutSection).sort(), eventLayerNeedles().sort());
});

test("文档里的 bench 声明块样例可解析且通过事件层校验", () => {
  const guide = readGuide();
  const example = guide.match(/```json\n([\s\S]*?)\n```/);
  assert.ok(example, "说明必须有 json 的 bench 声明块样例");
  const decl = JSON.parse(example[1]);
  assert.equal(decl.bench.assets.includes("ontology"), true);
  assert.deepEqual(validateOntologyEventContract(decl.bench.ontology), []);

  // 样例如果退回只写实体与关系（缺事件层），同一校验会红。
  const withoutEventLayer = { ...decl.bench.ontology };
  delete withoutEventLayer.event_types;
  const errors = validateOntologyEventContract(withoutEventLayer);
  assert.equal(missingLayer(errors, "event_types").length, 1);
});

test("样例与契约逐项对上（write_gate / 两个关系方向 / event_types 形状）", () => {
  const example = readGuide().match(/```json\n([\s\S]*?)\n```/);
  assert.ok(example, "说明必须有 json 的 bench 声明块样例");
  const decl = JSON.parse(example[1]);
  assert.deepEqual(sampleGaps(decl), []);

  // 负例：样例漂移时同一函数点名，而不是「能解析就算过」。
  const drifted = JSON.parse(JSON.stringify(decl));
  drifted.bench.ontology.write_gate = "validate";
  assert.deepEqual(sampleGaps(drifted), ["write_gate"]);

  const halfEdges = JSON.parse(JSON.stringify(decl));
  halfEdges.bench.ontology.participant_relation_kinds = ["actor_of"];
  assert.deepEqual(sampleGaps(halfEdges), ["participant_relation_kinds:affects"]);

  const duplicated = JSON.parse(JSON.stringify(decl));
  duplicated.bench.ontology.event_types = ["hearing", "hearing"];
  assert.deepEqual(sampleGaps(duplicated), ["event_types:duplicate"]);
});

test("完整 ontology 子块通过校验（空错误列表）", () => {
  assert.deepEqual(validateOntologyEventContract(COMPLETE_ONTOLOGY), []);
});

test("缺 event_types：点名缺事件层、path 指到 bench.ontology.event_types", () => {
  const errors = validateOntologyEventContract({
    write_gate: "validate_event",
    participant_relation_kinds: ["actor_of", "affects"],
  });
  const hit = missingLayer(errors, "event_types");
  assert.equal(hit.length, 1);
  assert.match(hit[0].message, /缺事件层/);
  assert.match(hit[0].message, /event_types/);

  // 空数组与非字符串成员同样是「缺事件层」，不是通过。
  for (const bad of [[], [""], "hearing"]) {
    const e = validateOntologyEventContract({ ...COMPLETE_ONTOLOGY, event_types: bad });
    assert.equal(missingLayer(e, "event_types").length, 1, `event_types=${JSON.stringify(bad)}`);
  }
});

test("缺 write_gate：点名缺事件层、path 指到 bench.ontology.write_gate", () => {
  const errors = validateOntologyEventContract({
    event_types: ["hearing"],
    participant_relation_kinds: ["actor_of", "affects"],
  });
  const hit = missingLayer(errors, "write_gate");
  assert.equal(hit.length, 1);
  assert.match(hit[0].message, /缺事件层/);
  assert.match(hit[0].message, /write_gate/);

  const blank = validateOntologyEventContract({ ...COMPLETE_ONTOLOGY, write_gate: "   " });
  assert.equal(missingLayer(blank, "write_gate").length, 1);
});

test("participant_relation_kinds 缺 affects：指名缺哪个关系 kind", () => {
  const errors = validateOntologyEventContract({
    ...COMPLETE_ONTOLOGY,
    participant_relation_kinds: ["actor_of"],
  });
  const hit = missingLayer(errors, "participant_relation_kinds");
  assert.equal(hit.length, 1);
  assert.match(hit[0].message, /缺事件层/);
  assert.match(hit[0].message, /affects/);

  const missingActor = validateOntologyEventContract({
    ...COMPLETE_ONTOLOGY,
    participant_relation_kinds: ["affects"],
  });
  const hitActor = missingLayer(missingActor, "participant_relation_kinds");
  assert.equal(hitActor.length, 1);
  assert.match(hitActor[0].message, /actor_of/);

  const notArray = validateOntologyEventContract({
    ...COMPLETE_ONTOLOGY,
    participant_relation_kinds: "actor_of,affects",
  });
  assert.equal(missingLayer(notArray, "participant_relation_kinds").length, 1);
});

test("只写实体与关系、没提事件层：三个字段各报一次，静默通过被拒", () => {
  const errors = validateOntologyEventContract({ entity_types: ["company"], relation_kinds: ["employs"] });
  assert.equal(errors.length, 3);
  assert.deepEqual(
    errors.map((e) => e.path).sort(),
    [
      "bench.ontology.event_types",
      "bench.ontology.participant_relation_kinds",
      "bench.ontology.write_gate",
    ],
  );
  assert.ok(errors.every((e) => e.code === BENCH_ONTOLOGY_EVENT_LAYER_MISSING));
  assert.ok(errors.every((e) => /缺事件层/.test(e.message)));
});

test("未声明 ontology 子块不新增必填（向后兼容）", () => {
  assert.deepEqual(validateOntologyEventContract(undefined), []);
  assert.deepEqual(validateOntologyEventContract(null), []);
});

test("ontology 不是对象：报在子块根上，而不是假装没声明", () => {
  for (const bad of [[], "ontology", 3]) {
    const errors = validateOntologyEventContract(bad);
    assert.equal(errors.length, 1, `block=${JSON.stringify(bad)}`);
    assert.equal(errors[0].code, BENCH_ONTOLOGY_EVENT_LAYER_MISSING);
    assert.equal(errors[0].path, "bench.ontology");
    assert.match(errors[0].message, /缺事件层/);
  }
});

test("契约外的键被点名，不静默忽略", () => {
  const errors = validateOntologyEventContract({ ...COMPLETE_ONTOLOGY, eventTypes: ["hearing"] });
  const hit = errors.filter((e) => e.code === BENCH_ONTOLOGY_KEY_UNKNOWN);
  assert.equal(hit.length, 1);
  assert.equal(hit[0].path, "bench.ontology.eventTypes");
  assert.match(hit[0].message, /eventTypes/);
});

test("文档承诺的 path 就是校验器真实产出的 path（不是两处各抄一份）", () => {
  const guide = readGuide();
  for (const field of ["event_types", "write_gate", "participant_relation_kinds"]) {
    const partial = { ...COMPLETE_ONTOLOGY };
    delete partial[field];
    const paths = validateOntologyEventContract(partial).map((e) => e.path);
    assert.deepEqual(paths, [`bench.ontology.${field}`], `删掉 ${field} 后应只指这一处`);
    // 说明里逐字写出的 path 必须与真实产出同形，读者照文档补字段才补得对。
    assert.ok(guide.includes(paths[0]), `说明必须写出 ${paths[0]}`);
  }

  // 反过来：文档里出现的每个 bench.ontology.<字段> path 都得是真能产出的。
  const documented = [...guide.matchAll(/bench\.ontology\.[a-z_]+/g)].map((m) => m[0]);
  for (const path of new Set(documented)) {
    const field = path.slice("bench.ontology.".length);
    const partial = { ...COMPLETE_ONTOLOGY };
    delete partial[field];
    const produced = validateOntologyEventContract(partial).map((e) => e.path);
    assert.ok(produced.includes(path), `说明写了 ${path}，校验器却产不出它`);
  }
});

test("错误形状稳定：只有 code / path / message 三个键，validateBench 可直接转形", () => {
  const errors = validateOntologyEventContract({ entity_types: ["company"], relation_kinds: ["employs"] });
  assert.equal(errors.length, 3);
  for (const e of errors) {
    assert.deepEqual(Object.keys(e).sort(), ["code", "message", "path"]);
    assert.equal(typeof e.message, "string");
    assert.ok(e.path === "bench.ontology" || e.path.startsWith("bench.ontology."), e.path);
  }
});

test("path 根可由调用方指定（团队规格 / 蓝图校验各用自己的根）", () => {
  const errors = validateOntologyEventContract(
    { write_gate: "validate_event", participant_relation_kinds: ["actor_of", "affects"] },
    { base_path: "blueprint.bench.ontology" },
  );
  assert.equal(errors[0].path, "blueprint.bench.ontology.event_types");
});

// ── 任务 1.3：Builder 认知面接线 + 团队规格 / 蓝图校验复用同一 validateBench ──

const readSeed = (rel) => JSON.parse(readFileSync(new URL(`../${rel}`, import.meta.url), "utf8"));
const GUIDE_REF = "docs/bench-ontology-guide.md";

test("Builder 种子：团队架构师 / 蓝图构造师 persona 默认引用本体说明并写明事件层", () => {
  const fleetArchitect = readSeed("docs/fleet-architect.seed.json");
  const blueprintArchitect = readSeed("docs/blueprint-architect.seed.json");
  const builderFleet = readSeed("docs/fleet-templates/team-builder-fleet.seed.json");
  for (const [label, persona] of [
    ["fleet-architect", fleetArchitect.agents[0].persona],
    ["blueprint-architect", blueprintArchitect.agents[0].persona],
  ]) {
    assert.ok(persona.includes(GUIDE_REF), `${label}: persona 指向 ${GUIDE_REF}`);
    assert.match(persona, /事件层/);
    for (const needle of ["event_types", "write_gate", "actor_of", "affects"]) {
      assert.ok(persona.includes(needle), `${label}: 缺 ${needle}`);
    }
  }
  // 建队队本体（description + 两个岗位 note）同样默认引用。
  assert.ok(builderFleet.description.includes(GUIDE_REF));
  const notes = builderFleet.fleet.members
    .filter((m) => ["team-architect", "blueprint-architect"].includes(m.ref))
    .map((m) => m.note || "");
  assert.equal(notes.length, 2);
  for (const n of notes) assert.ok(n.includes(GUIDE_REF) && /事件层/.test(n));
});

test("Builder 种子 i18n 副轨（en）同步写明事件层与说明路径（正/负例自证）", () => {
  for (const rel of ["docs/fleet-architect.seed.json", "docs/blueprint-architect.seed.json", "docs/fleet-templates/team-builder-fleet.seed.json"]) {
    const d = readSeed(rel).i18n.en.description;
    assert.ok(d.includes(GUIDE_REF), `${rel}: en 副轨缺 ${GUIDE_REF}`);
    assert.match(d, /event layer/i);
  }
  // 负例：删掉字串就会红（证明断言真的在看那一句）
  const stripped = readSeed("docs/fleet-architect.seed.json").i18n.en.description.replace(GUIDE_REF, "");
  assert.ok(!stripped.includes(GUIDE_REF));
});

test("团队规格校验（parseFleetTemplate）复用 validateBench：缺事件层被拒并指名", async () => {
  const { parseFleetTemplate } = await import("../server/fleet-template.js");
  const seed = readSeed("docs/fleet-templates/team-builder-fleet.seed.json");
  const bad = {
    ...seed,
    bench: {
      mode: "use",
      assets: ["ontology"],
      source: { tier: "official", name: "x", version: 1, digest: "a".repeat(64) },
      store: { home: "platform" },
      ontology: { entity_types: ["company"] },
    },
  };
  const parsed = parseFleetTemplate(bad);
  assert.equal(parsed.ok, false);
  assert.equal(parsed.code, "bench_ontology_event_layer_missing");
  assert.ok(parsed.error.includes("缺事件层"));
  // 负例：不带 bench 的既有团队规格不受影响
  assert.equal(parseFleetTemplate(seed).ok, true);
});

test("蓝图校验（validateBlueprint，blueprint_validate 同一链）复用 validateBench：缺事件层返回同一结构化错误", async () => {
  const { validateBlueprint } = await import("../server/blueprint-validate.js");
  const benchBad = {
    mode: "use",
    assets: ["ontology"],
    source: { tier: "official", name: "x", version: 1, digest: "a".repeat(64) },
    store: { home: "platform" },
    ontology: { entity_types: ["company"] },
  };
  const budget = {
    kind: "team",
    boundary: { name: "知验台队", oneLine: "x", outOfScope: "" },
    dataSources: [],
    fleet: { name: "知验台队", members: [{ ref: "watch", title: "盯梢岗", target: { kind: "tool", id: "websearch::web_search" }, kpiSlots: [], note: "夹具" }] },
    agents: [{ id: "watch-agent", name: "盯梢岗", persona: "你是盯梢岗。" }],
    mcpServers: [],
    monitoring: {},
    acceptance: [],
    board: {},
    bench: benchBad,
  };
  const verdict = validateBlueprint(budget);
  assert.equal(verdict.ok, false);
  const miss = verdict.errors.filter((e) => e.code === "bench_ontology_event_layer_missing");
  assert.ok(miss.some((e) => e.entry === "bench.ontology.event_types"), JSON.stringify(verdict.errors));
  // 负例对照：补齐事件层后同一蓝图全绿
  const good = {
    ...budget,
    bench: { ...benchBad, ontology: { event_types: ["hearing"], write_gate: "validate_event", participant_relation_kinds: ["actor_of", "affects"] } },
  };
  const ok = validateBlueprint(good);
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));
});
