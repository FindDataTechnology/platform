#!/usr/bin/env node
// 验证「tide 岗位包 = facet 市场包」这条链在真入口上是通的：
//   resolvePack(市场 id) → roleSkillReport → loadPackSkill（技能正文按版本拉取）
//   → acpPackMcpServers → packMcpPlan（harness × 传输）
// 用法：node scripts/lib/verify-market-pack-turn.mjs [packId] [agentId] [harness]
// 退出码：0 全通；1 任一判据不达（打印判据与真实返回）。
import { fileURLToPath } from "node:url";
import path from "node:path";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const { resolvePack, acpPackMcpServers, packMcpPlan } = await import(path.join(REPO, "facet", "cli", "facet.js"));
const { roleSkillReport } = await import(path.join(REPO, "lib", "agent-serving.js"));
const { ROLE_PACK_REF } = await import(path.join(REPO, "scripts", "lib", "role-preference.mjs"));

const [packId = ROLE_PACK_REF, agentId = "tide-verifier", harness = "claude"] = process.argv.slice(2);
const checks = [];
const ok = (name, pass, detail) => {
  checks.push({ name, pass, detail });
  console.log(`${pass ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
};

const pack = await resolvePack(packId);
ok("pack 从市场解析（非本机路径）", pack.source.kind === "registry", `${pack.id} v${pack.version} ← ${pack.source.kind}`);
const agent = (pack.manifest?.agents ?? []).find((a) => a.id === agentId);
ok(`agent「${agentId}」在包里`, Boolean(agent), (pack.manifest?.agents ?? []).map((a) => a.id).join(","));
if (!agent) process.exit(1);

// 正文来源：市场详情投影把 content 留下（正文不在头部），loadPackSkill 会按版本拉。
const report = roleSkillReport(pack.manifest ?? {}, agent);
ok("技能按岗位过滤（resources.skills 子集）", report.declared && report.resolved.length > 0, `${report.resolved.length} 个，未解析 ${report.unresolved.length}`);

// 模拟 loadPackSkill 的 registry 分支（同一 URL 形状，直接打真服务）。
const base = String(pack.source.base).replace(/\/+$/, "");
let bodies = 0;
for (const s of report.resolved) {
  const url = `${base}/api/packs/${encodeURIComponent(pack.id)}/versions/${encodeURIComponent(pack.version)}/skills/${encodeURIComponent(s.name)}.md`;
  const r = await fetch(url, { headers: { Accept: "text/markdown" } });
  const text = r.ok ? await r.text() : "";
  if (r.ok && text.includes("---")) bodies += 1;
  else console.log(`   ✗ ${s.name}: HTTP ${r.status} ${url}`);
}
ok("技能正文可按版本从市场拉取", bodies === report.resolved.length, `${bodies}/${report.resolved.length} 份带 frontmatter`);

// MCP 腿：同一拼装 + harness 传输映射。
const rows = acpPackMcpServers(pack.manifest?.mcpServers ?? [], null);
const plan = packMcpPlan({ harness, mcpServers: pack.manifest?.mcpServers ?? [], key: "wgk-test" });
const kinds = (pack.manifest?.mcpServers ?? []).map((s) => `${s.registryName}:${s.resolvedKind ?? "?"}`);
ok("引用带服务端解析（resolvedKind）", kinds.every((k) => !k.endsWith(":?")), kinds.join(" "));
console.log(`   plan: mode=${plan.mode} rows=${rows.length} unresolved=${plan.unresolved ?? 0}${plan.reason ? ` reason=${plan.reason}` : ""}`);
console.log(`   （fd-memory/blueprint-author 是平台内建 builtin-local，按设计不进 ACP 行；这是既有边界）`);

const failed = checks.filter((c) => !c.pass).length;
console.log(`\n${failed === 0 ? "PASS" : "FAIL"} ${checks.length - failed}/${checks.length}`);
process.exit(failed === 0 ? 0 : 1);
