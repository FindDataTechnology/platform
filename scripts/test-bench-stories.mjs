#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario; node --test counts a test-less file as failure, so the shard must not collect it (invoked by change acceptance.yaml)
// bench 2 条 ready 故事的场景判据（openspec: bench-story-evidence）。
// 证据源：web/public/domains.json 的 bench 条目 + market-catalog.json 的 zhiyantai。
// 退出码：0=pass｜1=fail（具名）｜2=用法/读不出
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
};
const check = CHECKS[`${story}.${scenario}`];
if (!check) fail(`unknown story/scenario pair — 判据未定义（不是 pass）`);
console.log(`pass ${story}.${scenario}: ${check()}`);
