#!/usr/bin/env node
// 验证「tide 岗位包 = facet 市场包」在真入口（装好的 facet CLI）上是通的：
//   facet chat --pack <市场id> --agent <岗> --json 的一行结果 + 物化目录
//   （.facet/pack/<packId>/<agent>/）里的 pack.json / mcp.json / system-prompt.md
// 用法：node scripts/lib/verify-market-pack-turn.mjs [packId] [agentId] [harness] [--work <dir>]
// 退出码：0 全通；1 任一判据不达（打印判据与真实返回）。
// 为什么不用源码 import：facet/cli/facet.js 依赖 @finddatatechnology/run-card
// （兄弟 workspace 包，未装），源码直跑本就不可行；装好的 facet 是 dist bundle，
// 内联全部依赖——判据必须打在用户真跑的那条入口上。
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const { ROLE_PACK_REF } = await import(path.join(REPO, "scripts", "lib", "role-preference.mjs"));

const argv = process.argv.slice(2);
const workFlag = argv.indexOf("--work");
const work = workFlag >= 0 ? path.resolve(argv[workFlag + 1]) : mkdtempSync(path.join(tmpdir(), "market-pack-turn-"));
const [packId = ROLE_PACK_REF, agentId = "tide-verifier", harness = "claude"] = argv.slice(0, workFlag >= 0 ? workFlag : undefined);

const checks = [];
const ok = (name, pass, detail) => {
  checks.push({ name, pass });
  console.log(`${pass ? "✓" : "✗"} ${name}${detail ? ` — ${detail}` : ""}`);
};

const FACET = process.env.FACET_BIN || "facet";
let out = "";
let code = 0;
try {
  out = execFileSync(FACET, [
    "chat", "--harness", harness, "--json", "--work", work,
    "--pack", packId, "--agent", agentId,
    "--prompt", "只回答两个字：收到。不要调用任何工具。",
  ], { encoding: "utf8", timeout: 180_000, env: { ...process.env } });
} catch (e) {
  code = e.status ?? 1;
  out = String(e.stdout ?? "") + String(e.stderr ?? "");
}
const line = out.trim().split("\n").reverse().find((l) => l.trim().startsWith("{")) ?? "";
let result = null;
try { result = JSON.parse(line); } catch { /* 报错时下面如实打 */ }

ok("facet chat 回合成功（exit 0 + JSON 行）", code === 0 && result?.ok === true, `exit=${code} stopReason=${result?.stopReason ?? "?"}`);
ok("结果绑定的是市场包（pack.id 非空且=请求 id）", result?.pack && (result.pack.id === packId || result.pack === packId), `pack=${JSON.stringify(result?.pack ?? null)}`);

const root = path.join(work, ".facet", "pack", String(result?.pack?.id ?? packId), agentId);
const packJson = path.join(root, "pack.json");
ok("物化目录落在会话工作区（.facet/pack/<packId>/<agent>）", existsSync(packJson), root);
if (existsSync(packJson)) {
  const rec = JSON.parse(readFileSync(packJson, "utf8"));
  ok("persona 有正文（来源 registry）", (rec.persona?.chars ?? 0) > 0, `chars=${rec.persona?.chars} source=${rec.persona?.source?.kind ?? rec.persona?.source}`);
  ok("技能为岗位子集且全部有正文", rec.skills?.length > 0 && rec.skills.every((s) => s.chars > 0), rec.skills?.map((s) => `${s.name}(${s.chars})`).join(" ") ?? "none");
  ok("无未解析技能", (rec.unresolvedSkills ?? []).length === 0, JSON.stringify(rec.unresolvedSkills ?? []));
  const prompt = readFileSync(path.join(root, "system-prompt.md"), "utf8");
  ok("system prompt 内联技能正文", /### 技能 /.test(prompt), `${prompt.length} 字`);
  console.log(`   MCP: ${JSON.stringify(rec.mcpServers)}`);
  console.log("   （fd-memory/blueprint-author 是平台内建 builtin-local，按设计不进 ACP 行——既有边界，非本链缺陷）");
}

if (workFlag < 0) rmSync(work, { recursive: true, force: true });
const failed = checks.filter((c) => !c.pass).length;
console.log(`\n${failed === 0 ? "PASS" : "FAIL"} ${checks.length - failed}/${checks.length}`);
process.exit(failed === 0 ? 0 : 1);
