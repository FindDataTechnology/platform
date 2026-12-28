#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario; node --test counts a test-less file as failure, so the shard must not collect it (invoked by change acceptance.yaml)
// bench 故事场景判据（openspec: bench-story-evidence / bench-batch-provenance-evidence）。
// 证据源：web/public/domains.json 的 bench 条目 + market-catalog.json 的 zhiyantai
// + lib/bench-batch-provenance.js / lib/bench-batch-list.js / lib/bench-batch-compare.js
// 的真实执行（us-bench-batch-provenance 两场景）。
// 退出码：0=pass｜1=fail（具名）｜2=用法/读不出
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { compareBatches } from "../lib/bench-batch-compare.js";
import { BATCH_FIELDS, listBatchGroups, normalizeBatchRow } from "../lib/bench-batch-list.js";
import {
  PROVENANCE_CHANGED_WARNING,
  PROVENANCE_FIELDS,
} from "../lib/bench-batch-provenance.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (n) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : null;
};
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) {
  console.error("usage: node scripts/test-bench-stories.mjs --story <id> --scenario <acc-bench-*>");
  // unit shard 会按 test-*.mjs 命名收进套件并无参运行：那不是失败。
  process.exit(0);
}
const fail = (msg) => { console.error(`FAIL ${story}.${scenario}: ${msg}`); process.exit(1); };

const load = (p) => JSON.parse(readFileSync(path.join(ROOT, p), "utf8"));
let domains, catalog;
try { domains = load("web/public/domains.json"); catalog = load("market-catalog.json"); }
catch (e) { fail(`readout unreadable (${e?.message ?? e}) — 判不出`); }
const e = (domains.domains ?? []).find((d) => d?.id === "bench");
if (!e) fail("domains.json 缺 bench 条目——故事的钱包对象不在了");
const lb = (catalog.mcpServers ?? []).find((s) => s?.name === "zhiyantai");
const demoSource = ((e.demo ?? {}).expected ?? {}).source ?? "";

const expectEq = (actual, expected, label) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    fail(`${label}：期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(actual)}`);
  }
};

// ── us-bench-batch-provenance：每个批次带模型版本与提示词指纹 ───────────────
// 夹具形状取自知验台内核真实落盘：criterion_id = "<namespace>/<external_key>::<checker>"，
// verdict = PASS/FAIL；两批同域（legal）同 rubric，仅被测对象得分与口径字段不同。
const PV_MODEL_V1 = "claude-sonnet-4-5-20250929";
const PV_MODEL_V2 = "claude-opus-4-6-20260101";
const PV_PROMPT_A = "1".repeat(64);
const PV_PROMPT_B = "2".repeat(64);
const PV_RUBRIC = {
  rubric_name: "data-checks:qa-pair",
  ruler_kind: "checker-set",
  ruler_key: "data-checks:qa-pair",
  ruler_digest: "c".repeat(64),
};
function pvBatch(overrides = {}) {
  return {
    id: 61,
    domain: "legal",
    scored_at: "2026-12-20T10:00:00Z",
    ...PV_RUBRIC,
    model_version: PV_MODEL_V1,
    prompt_fingerprint: PV_PROMPT_A,
    criteria_results: [
      { criterion_id: "legal/clause-a::body-nonempty", title: "body-nonempty", verdict: "PASS" },
      { criterion_id: "legal/clause-a::party-present", title: "party-present", verdict: "PASS" },
      { criterion_id: "legal/clause-b::body-nonempty", title: "body-nonempty", verdict: "PASS" },
      { criterion_id: "legal/clause-b::party-present", title: "party-present", verdict: "FAIL" },
    ],
    ...overrides,
  };
}
const PV_RIGHT_CRITERIA = [
  { criterion_id: "legal/clause-a::body-nonempty", title: "body-nonempty", verdict: "PASS" },
  { criterion_id: "legal/clause-a::party-present", title: "party-present", verdict: "FAIL" },
  { criterion_id: "legal/clause-b::body-nonempty", title: "body-nonempty", verdict: "FAIL" },
  { criterion_id: "legal/clause-b::party-present", title: "party-present", verdict: "FAIL" },
];

const CHECKS = {
  "us-bench-mcp-batch.acc-bench-mcp-1": () => {
    if (!lb) fail("market-catalog 缺 zhiyantai 条目（批量读的通道不在了）");
    if (!/知验台|zhiyantai/.test(demoSource)) fail(`demo 出处不指向知验台 MCP：${demoSource}`);
    // 批次声明的字段面：pipeline_list 的出处与批次语义在 demo.steps 里可见
    const steps = JSON.stringify(e.demo?.steps ?? []);
    if (!/pipeline_list|batch|批次/.test(steps)) fail("demo.steps 没有批次读取的语句");
    return `zhiyantai 在册且 demo 含批次读取语句（${demoSource}）`;
  },
  "us-bench-mcp-batch.acc-bench-mcp-2": () => {
    const auth = lb?.configTemplate?.headers?.Authorization ?? "";
    if (!auth) fail("law-bench 未声明 Authorization（鉴权门证据锚不在了）");
    return "zhiyantai 声明 Authorization（匿名必拒的证据锚在）";
  },
  "us-bench-same-address.acc-bench-addr-1": () => {
    if (e?.entry?.kind !== "web") fail(`entry.kind=${e?.entry?.kind}（应 web）`);
    if (e?.status?.kind !== "available") fail(`status.kind=${e?.status?.kind}（应 available）`);
    if (!String(e?.entry?.url ?? "").includes("zhiyantai.finddatatech.cloud")) fail(`入口不在知验台：${e?.entry?.url}`);
    return "评测结果与应用入口同址（知验台 web）且可用";
  },
  "us-bench-same-address.acc-bench-addr-2": () => {
    const ev = e?.evidence ?? {};
    if (ev.public_ok !== false) fail(`evidence.public_ok=${ev.public_ok}（应 false：公开面不可取数要如实记录）`);
    if (!ev.checked_at) fail("evidence.checked_at 为空（诚实记录必须带核验时刻）");
    return `public_ok=false 如实记录（checked_at ${String(ev.checked_at).slice(0, 10)}）`;
  },
  "us-bench-batch-provenance.acc-bench-pv-1": () => {
    for (const field of PROVENANCE_FIELDS) {
      if (!BATCH_FIELDS.includes(field)) fail(`批次字段口径缺 ${field}`);
    }
    const row = pvBatch({
      id: 61,
      prompt_fingerprint: `sha256:${PV_PROMPT_A.toUpperCase()}`,
    });
    const normalized = normalizeBatchRow(row);
    expectEq(normalized.model_version, PV_MODEL_V1, "批次元信息 model_version");
    expectEq(
      normalized.prompt_fingerprint,
      PV_PROMPT_A,
      "批次元信息 prompt_fingerprint（去 sha256: 前缀并归一为小写）",
    );
    const listed = listBatchGroups([row]);
    expectEq(listed.batches.length, 1, "批次列表条数");
    expectEq(listed.batches[0].model_version, PV_MODEL_V1, "列表批次 model_version");
    expectEq(listed.batches[0].prompt_fingerprint, PV_PROMPT_A, "列表批次 prompt_fingerprint");

    const left = pvBatch();
    const right = pvBatch({
      id: 62,
      scored_at: "2026-12-22T10:00:00Z",
      criteria_results: PV_RIGHT_CRITERIA,
    });
    const out = compareBatches(left, right);
    expectEq(out.provenance.status, "same", "同口径 provenance.status");
    expectEq(out.provenance.same, true, "同口径 provenance.same");
    expectEq(out.provenance.difference_source, "subject", "同口径差异归属");
    expectEq(out.requires_confirmation, false, "同口径不需显式确认");
    expectEq(out.warning, null, "同口径无口径警告");
    expectEq(out.batches.left.provenance.model_version, PV_MODEL_V1, "对照左批 model_version");
    expectEq(out.batches.left.provenance.prompt_fingerprint, PV_PROMPT_A, "对照左批 prompt_fingerprint");
    expectEq(out.batches.right.provenance.model_version, PV_MODEL_V1, "对照右批 model_version");
    expectEq(out.batches.right.provenance.prompt_fingerprint, PV_PROMPT_A, "对照右批 prompt_fingerprint");
    if (!Array.isArray(out.unit_changes) || out.unit_changes.length !== 2) {
      fail(`同口径应逐单元给出差异（期望 2 个单元，实际 ${JSON.stringify(out.unit_changes)}）`);
    }
    const byUnit = new Map(out.unit_changes.map((c) => [c.unit, c]));
    expectEq(byUnit.get("legal/clause-a")?.direction, "down", "clause-a 变化方向");
    expectEq(byUnit.get("legal/clause-b")?.direction, "down", "clause-b 变化方向");
    return `批次元信息含 model_version+prompt_fingerprint（${PV_MODEL_V1} / ${PV_PROMPT_A.slice(0, 12)}…）；同指纹两批 difference_source=subject，逐单元差异 2 项`;
  },
  "us-bench-batch-provenance.acc-bench-pv-2": () => {
    const left = pvBatch();
    const right = pvBatch({
      id: 62,
      prompt_fingerprint: PV_PROMPT_B,
      criteria_results: PV_RIGHT_CRITERIA,
    });
    const out = compareBatches(left, right);
    if (!String(out.warning ?? "").startsWith(PROVENANCE_CHANGED_WARNING)) {
      fail(`对比结果未前置「口径已变」：warning=${JSON.stringify(out.warning)}`);
    }
    expectEq(out.warning, PROVENANCE_CHANGED_WARNING, "口径已变提示语");
    expectEq(out.requires_confirmation, true, "要求显式确认");
    expectEq(out.provenance_confirmed, false, "未确认标记");
    expectEq(out.provenance.status, "changed", "provenance.status");
    expectEq(out.provenance.changed_fields, ["prompt_fingerprint"], "changed_fields");
    expectEq(out.comparable, false, "未确认前 comparable=false");
    expectEq(out.unit_changes, null, "未确认前 unit_changes=null");
    expectEq(out.unit_change_summary, null, "未确认前 unit_change_summary=null");
    expectEq(out.score_distribution.delta, null, "未确认前 score_distribution.delta=null");
    if (!out.score_distribution.buckets.every((b) => b.delta === null)) {
      fail("未确认前分桶 delta 必须全为 null（不静默出差异数）");
    }
    if (!out.withheld?.fields?.includes("unit_changes")) fail("withheld.fields 缺 unit_changes");
    expectEq(out.withheld?.confirm_with, "confirm_provenance_change", "显式确认参数名");

    const confirmed = compareBatches(left, right, { confirmProvenanceChange: true });
    expectEq(confirmed.warning, PROVENANCE_CHANGED_WARNING, "确认后「口径已变」提示仍保留");
    expectEq(confirmed.provenance_confirmed, true, "确认标记");
    expectEq(confirmed.comparable, true, "确认后 comparable=true");
    if (!Array.isArray(confirmed.unit_changes) || confirmed.unit_changes.length !== 2) {
      fail("显式确认后应释放逐单元差异数");
    }
    if (!confirmed.score_distribution?.delta) fail("显式确认后应释放 score_distribution.delta");

    const modelChanged = compareBatches(left, pvBatch({ id: 63, model_version: PV_MODEL_V2 }));
    expectEq(modelChanged.provenance.changed_fields, ["model_version"], "model_version 变化字段");
    expectEq(modelChanged.requires_confirmation, true, "model_version 变化也要求确认");
    expectEq(modelChanged.unit_changes, null, "model_version 变化未确认不出差异数");
    return `指纹不同批次直接对比前置「口径已变」+ requires_confirmation=true 且差异数 withheld（unit_changes/delta/分桶 delta 均 null）；显式确认后释放差异数且提示保留；model_version 单变同样过门`;
  },
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) fail(`unknown story/scenario pair — 判据未定义（不是 pass）`);
console.log(`pass ${story}.${scenario}: ${check()}`);