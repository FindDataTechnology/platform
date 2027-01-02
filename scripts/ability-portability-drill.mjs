#!/usr/bin/env node
// ── 能力可携带性演练（ability-portability-drill/1）──────────────────────────
//
// openspec 9.4 的可复现版本，回答一个问题：**把能力搬走，到底搬走了什么？**
//
// 步骤：
//   ① 从云端公开面读一个真实能力的 manifest（不需要登录，公开条目本来就公开）
//   ② 落成 bundle 目录（A 机）
//   ③ 整目录复制到另一个位置（B 机；模拟换机器/换工作区）
//   ④ 在 B 重算摘要，与云端摘要逐字节比 —— 声明是可携带的
//   ⑤ 在 B 从零生成"这个能力挂在哪"的部署行，指向云端 —— 能力本身仍在云端
//   ⑥ 扫描 bundle：有没有可执行物、manifest 顶层键是什么 —— 据此给出"不可导出"的根据
//
// 结论口径：轻件＝声明可携带（摘要一致）；重件＝搬过去的只是声明，行为仍跑在云端，
// 所以不承诺"重件可导出搬走"。本脚本把这条结论变成可复算的证据，而不是一句说法。

import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import { abilityDigest } from "../packages/facet-kernel/src/ability.js";
import { applyAbilitySet, planAbilitySet } from "../facet/cli/ability-hosting.mjs";
import { ABILITY_ENDPOINTS_SCHEMA } from "../facet/cli/ability-endpoints.mjs";

function argOf(name, fallback) {
  const hit = process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  if (hit.includes("=")) return hit.split("=").slice(1).join("=");
  return process.argv[process.argv.indexOf(hit) + 1] ?? fallback;
}

const BASE = argOf("base", "https://facet.finddatatech.cloud").replace(/\/+$/, "");
const ABILITY = argOf("ability", "artifact-building");
const OUT = argOf("out", "/tmp/ability-portability");

const EXECUTABLE = /\.(mjs|js|cjs|ts|py|sh|wasm|node|so|bin|exe)$/i;

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const abs = path.join(dir, name);
    if (statSync(abs).isDirectory()) out.push(...walk(abs));
    else out.push(abs);
  }
  return out;
}

const steps = [];
const record = (step, ok, detail) => steps.push({ step, ok, ...detail });

async function getJson(url) {
  const res = await fetch(url);
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

async function main() {
  rmSync(OUT, { recursive: true, force: true });

  const detail = await getJson(`${BASE}/api/abilities/${encodeURIComponent(ABILITY)}`);
  const ability = detail.body?.ability ?? null;
  if (!ability?.manifest) {
    record("public", false, { status: detail.status, reason: "公开条目里没有 manifest" });
    return finish();
  }
  record("public", true, { status: detail.status, id: ability.id, digest: ability.digest });

  // ② 落 bundle（A 机）
  const dirA = path.join(OUT, "machine-a", `${ability.id}@${ability.version}`);
  mkdirSync(dirA, { recursive: true });
  writeFileSync(path.join(dirA, "manifest.json"), `${JSON.stringify(ability.manifest, null, 2)}\n`);
  const inline = Array.isArray(ability.manifest.skills) ? ability.manifest.skills : [];
  for (const skill of inline) {
    const name = String(skill?.name ?? "skill").replace(/[^\w.-]/g, "_");
    writeFileSync(path.join(dirA, `${name}.md`), String(skill?.content ?? ""));
  }
  record("bundle_a", true, { dir: dirA, skills: inline.length });

  // ③ 搬到 B 机
  const dirB = path.join(OUT, "machine-b", `${ability.id}@${ability.version}`);
  mkdirSync(path.dirname(dirB), { recursive: true });
  cpSync(dirA, dirB, { recursive: true });
  record("copy_b", true, { dir: dirB });

  // ④ 在 B 重算摘要
  const manifestB = JSON.parse(readFileSync(path.join(dirB, "manifest.json"), "utf8"));
  const digestB = abilityDigest(manifestB);
  record("digest_b", digestB === ability.digest, {
    expected: ability.digest,
    recomputed: digestB,
  });

  // ⑤ 在 B 生成部署行
  const plan = planAbilitySet({ name: ability.id, mode: "self", url: BASE });
  const doc = plan.ok ? applyAbilitySet({ schema: ABILITY_ENDPOINTS_SCHEMA, endpoints: {} }, plan) : null;
  if (doc) writeFileSync(path.join(OUT, "machine-b", "ability-endpoints.json"), `${JSON.stringify(doc, null, 2)}\n`);
  record("attach_b", Boolean(plan.ok), {
    endpointsFile: doc ? path.join(OUT, "machine-b", "ability-endpoints.json") : null,
    mode: plan.ok ? plan.mode : null,
    url: plan.ok ? plan.entry?.url ?? null : null,
  });

  // ⑥ 扫描：搬走的东西里有没有实现
  const files = walk(dirB).map((abs) => path.relative(dirB, abs));
  const executables = files.filter((f) => EXECUTABLE.test(f));
  record("inspect", executables.length === 0, {
    files,
    executables,
    manifestKeys: Object.keys(manifestB).sort(),
    note: "manifest 只有声明字段，没有实现/入口/二进制；bundle 里也没有可执行物。"
      + "所以搬走的是「这份能力是什么」，不是「这份能力怎么跑」——重件的行为仍在云端服务面。",
  });

  return finish();
}

function finish() {
  const ok = steps.every((s) => s.ok);
  const report = { schema: "ability-portability-drill/1", base: BASE, ability: ABILITY, ok, at: new Date().toISOString(), steps };
  mkdirSync(OUT, { recursive: true });
  writeFileSync(path.join(OUT, "portability-report.json"), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
  process.exit(ok ? 0 : 2);
}

main().catch((err) => {
  record("fatal", false, { error: err?.message ?? String(err) });
  finish();
});
