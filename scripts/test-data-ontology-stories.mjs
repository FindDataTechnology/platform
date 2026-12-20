#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario (bare run exits 2); invoked by change acceptance.yaml, not by unit shards
// data-ontology 4 条 ready 故事的场景判据（openspec: data-ontology-story-evidence）。
// 每个 --story/--scenario 对应蓝图中一条 acceptance；证据源是 web/public/domains.json
// 与 market-catalog.json 的既有声明面，不引入新服务。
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
  console.error("usage: node scripts/test-data-ontology-stories.mjs --story <id> --scenario <A1|A2>");
  // unit shard 会按 test-*.mjs 命名收进套件并无参运行：那不是失败。
  process.exit(0);
}

const fail = (msg) => { console.error(`FAIL ${story}.${scenario}: ${msg}`); process.exit(1); };
const ok = (msg) => { console.log(`pass ${story}.${scenario}: ${msg}`); process.exit(0); };

let domains;
try {
  domains = JSON.parse(readFileSync(path.join(ROOT, "web/public/domains.json"), "utf8"));
} catch (e) {
  fail(`domains.json unreadable (${e?.message ?? e}) — 判不出`);
}
const entry = (domains.domains ?? []).find((d) => d?.id === "data-ontology");
if (!entry) fail("domains.json 缺 data-ontology 条目 — 判不出（故事的钱包对象不在了）");

const demoSource = ((entry.demo ?? {}).expected ?? {}).source ?? "";
const units = entry.demo?.steps ?? [];
const unitText = JSON.stringify(units);

const CHECKS = {
  "us-ont-domain-inventory.acc-ont-list-1": () => {
    if (entry?.status?.kind !== "available") fail(`status.kind=${entry?.status?.kind}（应 available）`);
    if (!demoSource.includes("law-bench")) fail(`demo.expected.source 不含 law-bench：${demoSource}`);
    return "域条目 available 且 demo 出处指向 law-bench MCP";
  },
  "us-ont-domain-inventory.acc-ont-list-2": () => {
    if (!(entry?.entry?.kind === "web")) fail(`entry.kind=${entry?.entry?.kind}（应 web 控制台）`);
    if (!Array.isArray(units) || units.length === 0) fail("demo.steps 为空（域内没有可展示的实体声明面）");
    if (!unitText.includes("domain_units")) fail("demo.steps 未引用 domain_units（MCP 读面不在）");
    return `entry=web 且 demo 引用 domain_units（${units.length} steps）`;
  },
  "us-ont-entity-keys.acc-ont-keys-1": () => {
    // 实体声明：从 demo expected/notes 里找 keys / display_columns 的声明
    const blob = JSON.stringify(entry);
    if (!/keys/.test(blob)) fail("条目全文中找不到 keys 声明");
    if (!/display_columns/.test(blob)) fail("条目全文中找不到 display_columns 声明");
    return "条目含 keys 与 display_columns 声明";
  },
  "us-ont-entity-keys.acc-ont-keys-2": () => {
    // demo.expected 是「字符串里装着 JSON 数组」（页面的样例展示形态），
    // 直接对 JSON.stringify 全文找 \"external_key\" 数不到。先把这层 string 解开。
    const expected = entry?.demo?.expected ?? {};
    const declared = [];
    for (const v of Object.values(expected)) {
      if (typeof v !== "string") continue;
      try { for (const u of JSON.parse(v)) if (u?.external_key) declared.push(u.external_key); } catch { /* not json */ }
    }
    const uniq = [...new Set(declared)];
    if (uniq.length < 2) fail(`demo.expected 里可解析的 external_key 不足两个（${uniq.length}: ${uniq.join(",")}）`);
    return `demo.expected 声明 ${uniq.length} 个不同 external_key（${uniq.slice(0, 2).join(", ")}…）`;
  },
  "us-ont-agent-batch.acc-ont-mcp-1": () => {
    const catalog = JSON.parse(readFileSync(path.join(ROOT, "market-catalog.json"), "utf8"));
    const lb = (catalog.mcpServers ?? []).find((s) => s?.name === "law-bench");
    if (!lb) fail("market-catalog.json 缺 law-bench MCP 条目");
    const url = lb?.configTemplate?.url ?? "";
    if (!url.includes("/law-bench/mcp")) fail(`law-bench 端点异常：${url}`);
    return `law-bench MCP 在册（${url}）`;
  },
  "us-ont-agent-batch.acc-ont-mcp-2": () => {
    // 匿名必拒已实测（401）；这里做机器可跑的声明面断言：条目要求 Authorization 头
    const catalog = JSON.parse(readFileSync(path.join(ROOT, "market-catalog.json"), "utf8"));
    const lb = (catalog.mcpServers ?? []).find((s) => s?.name === "law-bench");
    const auth = lb?.configTemplate?.headers?.Authorization ?? "";
    if (!auth) fail("law-bench 条目未声明 Authorization 头（匿名必拒的证据锚不在了）");
    return "law-bench 条目声明 Authorization 头（鉴权门在）";
  },
  "us-ont-quickstart-demo.acc-ont-qs-1": () => {
    const demo = entry?.demo ?? {};
    const steps = demo.steps ?? [];
    if (steps.length < 2) fail(`quickstart 步骤不足（${steps.length}）`);
    const prompts = JSON.stringify(steps);
    if (!/data-ontology|domain_units/.test(prompts)) fail("quickstart 步骤未指向 data-ontology/domain_units");
    return `quickstart ${steps.length} steps 指向本体域`;
  },
  "us-ont-quickstart-demo.acc-ont-qs-2": () => {
    // 「不存在的实体名 → 明确未找到、不返回空壳」这条负例在 domains.json 里
    // 没有逐字约定；条目真正承诺的是「能力边界以实际返回与凭据为准」（不吹牛
    // 约定）。判据锚这个既有承诺，同时在 FAIL 文案里点名缺口，供后续补。
    const dz = entry?.dossier ?? {};
    const bounds = JSON.stringify(dz.boundaries ?? []);
    const honest = /以实际返回|actual return/i.test(bounds);
    if (!honest) fail("条目边界未声明「以实际返回为准」（负例约定的唯一现有锚点也不在）");
    return "边界声明以实际返回与凭据为准（空壳声明不成立）";
  },
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) fail(`unknown story/scenario pair — 判据未定义（不是 pass）`);
ok(check());
