#!/usr/bin/env node
// align-acp-memory-scope — 生产可跑的 wire 级记忆对齐探针。
//
// 为什么需要它（2026-12-31 实测）：ACP 车道的记忆前言在装配层是通的，但线上
// 一度看不到任何痕迹，原因是三件事被混成一件：
//   · 镜像里没有 5.4 观测日志 → 「没发生」和「发生了但空召回」看起来一样；
//   · 命名空间拼错（用 agent 短名而不是 metadata.agentId）会安静地返回
//     `total:0`，和「这个 agent 就是没记忆」无法区分；
//   · mount 的 public_facing 门在旧片里不留痕。
// 本探针把三件事拆开判定，并且只依赖 fd-memory 的公开面：mint → recall →
// preface 装配，三步各自给结论，任何一步不该静默。
//
// 用法（在生产 runner pod 里跑，env 里有 AGENT_RUNNER_MEMORY_URL / TOKEN）：
//   node scripts/probe-memory-scope-alignment.mjs --pack packs-eMdGueipICw --agent rZhkuilSLg-acp-report
//   node scripts/probe-memory-scope-alignment.mjs --pack ... --agent ... --expect-entries 1
//
// 退出码：0 全绿；1 有红项（会把红项逐条打印）。

import process from "node:process";

function argOf(name, fallback = null) {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (hit) return hit.slice(name.length + 3);
  const i = process.argv.indexOf(`--${name}`);
  if (i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--")) return process.argv[i + 1];
  return fallback;
}

const url = (argOf("url") ?? process.env.AGENT_RUNNER_MEMORY_URL ?? process.env.FACET_MEMORY_URL ?? "").replace(/\/+$/, "");
const token = argOf("token") ?? process.env.AGENT_RUNNER_MEMORY_TOKEN ?? process.env.FACET_MEMORY_TOKEN ?? "";
const pack = argOf("pack");
const agent = argOf("agent");
const expectEntries = Number(argOf("expect-entries", "1"));

const red = [];
const green = [];
const note = (ok, line) => (ok ? green : red).push(line);

if (!url || !token) {
  console.error("missing memory url/token (--url/--token or AGENT_RUNNER_MEMORY_URL/AGENT_RUNNER_MEMORY_TOKEN)");
  process.exit(2);
}
if (!pack || !agent) {
  console.error("missing --pack / --agent (用 metadata.agentId，不是 workspace 目录名)");
  process.exit(2);
}

// 单一真源：与 runtime 的 memoryNamespaceFor 同形状（d/<packId>/<agentId>）。
const namespace = `d/${pack}/${agent}`;
console.log(`[probe] namespace=${namespace} url=${url}`);

async function post(path, body, bearer, extraHeaders = {}) {
  const res = await fetch(`${url}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${bearer}`, ...extraHeaders },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* keep raw */ }
  return { status: res.status, json, text };
}

// 1) mint：runner 服务令牌只能在 d/<packId>[/<agentId>] 家族里铸身份令牌。
//    403/400 在这里就是「记忆根本挂不上」，必须显式红。
const mint = await post("/admin/mint", { namespace, label: "probe-memory-scope-alignment" }, token);
if (mint.status !== 200 || !mint.json?.token) {
  note(false, `mint ${mint.status}: ${(mint.text || "").slice(0, 160)}`);
  console.log(red.join("\n"));
  process.exit(1);
}
note(true, `mint 200 (token len=${String(mint.json.token).length})`);
const minted = mint.json.token;

// 2) recall：用铸出来的身份令牌读同一个命名空间。total=0 不再是「没记忆」的
//    默认解释——它会被当成一条需要解释的红项。
const recallRaw = await post(
  "/mcp",
  { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "memory_recent", arguments: { limit: 8 } } },
  minted,
  { accept: "application/json, text/event-stream" },
);
let total = null;
let sample = "";
try {
  const payload = recallRaw.json;
  const text = payload?.result?.content?.find((c) => c?.type === "text")?.text ?? "";
  const parsed = JSON.parse(text);
  // `total` 在 fd-memory 的 memory_recent 里数的是 observation，不是 page：
  // 空 pages 时 total 可以是 0，反过来 pages 有内容也只是 total 的一个子集。
  // 判定「能不能召回」只看 pages 数组（这正是 buildMemoryPreface 渲染的那份）。
  total = Number(parsed?.pages?.length ?? parsed?.total ?? 0);
  sample = String(parsed?.pages?.[0]?.title ?? parsed?.pages?.[0]?.path ?? "").slice(0, 80);
} catch { /* fall through to the red line below */ }
if (recallRaw.status !== 200 || total === null) {
  note(false, `recall ${recallRaw.status}: ${(recallRaw.text || "").slice(0, 160)}`);
} else {
  note(total >= expectEntries, `recall total=${total}${sample ? ` first="${sample}"` : ""}`);
}

// 3) preface 装配：真正会被塞进首轮 prompt 的那段文本。空字符串就是「这一轮
//    agent 开场没有岗位记忆」，无论 store 里有多少页。
const { buildMemoryPreface } = await import(new URL("../agent-runner/memory-preface.js", import.meta.url).href);
const preface = await buildMemoryPreface({
  url,
  token: minted,
  budget: Number(argOf("budget", "1200")),
  log: { warn: (m) => console.log(`[probe:warn] ${m}`) },
});
note(
  preface.entries >= Math.min(expectEntries, 1),
  `preface source=${preface.source} entries=${preface.entries} chars=${preface.chars}`,
);
// 空召回被包装成 JSON 信封（`{ "pages": [], "total": 0 }`）曾经作为 6 条
// 「岗位记忆」进过首轮 prompt — 探针必须把这种「看起来有、其实没有」判红。
note(!/"pages"\s*:/.test(preface.text), preface.text ? "preface carries prose, not an envelope" : "preface is empty (no envelope)");
if (preface.text) console.log(`[probe] preface head: ${preface.text.split("\n").slice(0, 3).join(" / ")}`);

for (const line of green) console.log(`  ok   ${line}`);
for (const line of red) console.log(`  RED  ${line}`);
console.log(red.length === 0 ? "[probe] PASS" : `[probe] FAIL (${red.length} red)`);
process.exit(red.length === 0 ? 0 : 1);
