#!/usr/bin/env node
// tide flow — 查看内置开发流程模板，并把 change 的流程选择算清楚（只读）。
//
//   tide flow list [--json] [--dev]
//   tide flow show <id|alias> [--json]
//   tide flow resolve <changeId> [--json]
//
// 模板定义在 lib/tide-flow-templates.js；选择由任务事实（phase / tier /
// review_verify / env-gated / 显式 flow_template）确定性决定，不由 AI 选择。
import path from "node:path";
import { fileURLToPath } from "node:url";
import { topologicalNodes } from "../lib/flow-template.js";
import {
  TIDE_FLOW_TEMPLATES,
  flowSelectionFromChangeRow,
  flowTemplateById,
} from "../lib/tide-flow-templates.js";

const LIST_ORDER = ["tide-standard", "tide-fast-fix", "tide-env-gated", "tide-quick", "tide-closeout"];

/** One template as a readable, JSON-friendly view. */
export function flowTemplateView(template) {
  const nodes = topologicalNodes(template);
  return {
    id: template.id,
    version: template.version,
    name: template.name,
    kind: template.kind ?? "development",
    weight: template.weight ?? null,
    default: template.default === true,
    aliases: [...(template.aliases ?? [])],
    recommended: template.aliases?.[0] ?? template.id,
    description: template.description ?? "",
    whenToUse: template.whenToUse ?? "",
    chain: nodes.map((n) => n.id),
    nodes: nodes.map((n) => ({
      id: n.id,
      title: n.title,
      role: n.defaultRole,
      mode: n.mode,
      capability: n.capability,
      gates: [...(n.gates ?? [])],
      docs: [...(n.docs ?? [])],
      usesLlm: Boolean(n.runtime?.usesLlm),
      occupiesSlot: Boolean(n.runtime?.occupiesSlot),
      worktree: n.runtime?.worktree ?? null,
    })),
  };
}

export function flowTemplateRows({ devOnly = false } = {}) {
  const rows = TIDE_FLOW_TEMPLATES
    .filter((t) => !devOnly || t.kind === "development")
    .map(flowTemplateView);
  return rows.sort((a, b) => {
    const ai = LIST_ORDER.indexOf(a.id);
    const bi = LIST_ORDER.indexOf(b.id);
    return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi) || a.id.localeCompare(b.id);
  });
}

export function formatFlowList(rows) {
  const lines = ["Tide 内置流程模板（flow_template 可写 id 或别名；未声明按事实自动选择，默认 tide-standard）："];
  for (const r of rows) {
    const marker = r.default ? "★ 默认" : r.kind === "system" ? "系统" : "可选";
    lines.push("");
    lines.push(`${marker}  ${r.id}  ${r.name}  (v${r.version})`);
    lines.push(`  节点: ${r.chain.join(" → ")}`);
    lines.push(`  写法: flow_template: ${r.recommended}${r.aliases.length ? `  （别名: ${r.aliases.join(", ")}）` : ""}`);
    if (r.whenToUse) lines.push(`  适用: ${r.whenToUse}`);
    if (r.description) lines.push(`  说明: ${r.description}`);
  }
  lines.push("");
  lines.push("查看详情: tide flow show <id|alias>   查看某 change 的选择: tide flow resolve <changeId>");
  return `${lines.join("\n")}\n`;
}

export function formatFlowShow(view) {
  const lines = [
    `${view.id} — ${view.name} (v${view.version})${view.default ? "  [默认]" : ""}`,
    `别名: ${view.aliases.length ? view.aliases.join(", ") : "（无）"}`,
    `flow_template 写法: ${view.recommended}`,
    `类型: ${view.kind}${view.weight ? ` / ${view.weight}` : ""}`,
  ];
  if (view.whenToUse) lines.push(`适用: ${view.whenToUse}`);
  if (view.description) lines.push(`说明: ${view.description}`);
  lines.push("");
  lines.push("节点:");
  for (const n of view.nodes) {
    const flags = `${n.usesLlm ? "LLM" : "确定性"}${n.occupiesSlot ? "/占槽位" : "/不占槽位"}`;
    lines.push(`  - ${n.id} (${n.title})  role=${n.role} mode=${n.mode} ${flags}`);
    if (n.gates.length) lines.push(`      gates: ${n.gates.join(", ")}`);
    if (n.docs.length) lines.push(`      docs: ${n.docs.join(", ")}`);
  }
  lines.push("");
  lines.push(`顺序: ${view.chain.join(" → ")}`);
  return `${lines.join("\n")}\n`;
}

function parseFlags(argv) {
  const flags = { json: false, dev: false };
  const rest = [];
  for (const a of argv) {
    if (a === "--json") flags.json = true;
    else if (a === "--dev" || a === "--development") flags.dev = true;
    else if (a === "--help" || a === "-h") flags.help = true;
    else rest.push(a);
  }
  return { flags, rest };
}

function usage() {
  return [
    "用法:",
    "  tide flow list [--json] [--dev]      列出内置流程模板（--dev 只看开发流程）",
    "  tide flow show <id|alias> [--json]   查看单个模板的节点/角色/门禁",
    "  tide flow resolve <changeId> [--json] 读 PG change 行，计算它选中的模板",
    "",
  ].join("\n");
}

export async function flowMain(argv = [], { log = console.log } = {}) {
  const { flags, rest } = parseFlags(argv);
  const sub = rest[0] ?? "list";
  if (flags.help || sub === "help") {
    log(usage().trimEnd());
    return 0;
  }
  if (sub === "list") {
    const rows = flowTemplateRows({ devOnly: flags.dev });
    if (flags.json) log(JSON.stringify({ ok: true, templates: rows }, null, 2));
    else log(formatFlowList(rows).trimEnd());
    return 0;
  }
  if (sub === "show") {
    const want = rest[1];
    if (!want) {
      log("tide flow show 需要模板 id 或别名");
      return 2;
    }
    const template = flowTemplateById(want);
    if (!template) {
      log(`未知流程模板: ${want}（用 tide flow list 查看可用 id/别名）`);
      return 2;
    }
    const view = flowTemplateView(template);
    if (flags.json) log(JSON.stringify({ ok: true, template: view }, null, 2));
    else log(formatFlowShow(view).trimEnd());
    return 0;
  }
  if (sub === "resolve") {
    const changeId = rest[1];
    if (!changeId) {
      log("tide flow resolve 需要 changeId");
      return 2;
    }
    let getChange;
    try {
      ({ getChange } = await import("../lib/tide-change-store.js"));
    } catch (e) {
      log(`无法加载 change store: ${e?.message ?? e}`);
      return 1;
    }
    let row;
    try {
      row = await getChange(changeId);
    } catch (e) {
      log(`读取 PG change 行失败: ${e?.message ?? e}`);
      return 1;
    }
    if (!row) {
      log(`未找到 change: ${changeId}`);
      return 2;
    }
    const selection = flowSelectionFromChangeRow(row);
    const view = selection.template ? flowTemplateView(selection.template) : null;
    const out = {
      ok: Boolean(view),
      changeId,
      phase: row.phase,
      selectedFlow: view?.id ?? null,
      name: view?.name ?? null,
      reason: selection.reason,
      requested: selection.requested ?? null,
      matchedBy: selection.matchedBy ?? null,
      explicitId: selection.explicitId ?? null,
      traits: selection.traits,
      chain: view?.chain ?? [],
    };
    if (flags.json) {
      log(JSON.stringify(out, null, 2));
    } else if (!view) {
      log(`✗ ${changeId}: 未选中模板（reason=${selection.reason}, explicit=${selection.explicitId ?? "null"}）`);
    } else {
      log(`${changeId} → ${view.id} — ${view.name}`);
      log(`  reason=${selection.reason}${selection.matchedBy ? `（${selection.matchedBy}）` : ""}  explicit=${selection.explicitId ?? "null"}`);
      log(`  traits=${JSON.stringify(selection.traits)}`);
      log(`  chain: ${view.chain.join(" → ")}`);
      log(`  写法: flow_template: ${view.recommended}`);
    }
    return view ? 0 : 1;
  }
  log(`未知子命令: ${sub}\n\n${usage().trimEnd()}`);
  return 2;
}

const selfEntry = fileURLToPath(import.meta.url);
const isMain = process.argv[1] && path.resolve(process.argv[1]) === selfEntry;
if (isMain) {
  const code = await flowMain(process.argv.slice(2));
  if (code) process.exit(code);
}
