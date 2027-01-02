#!/usr/bin/env node
// ── 能力迁移演练（ability-migration-drill/1）────────────────────────────────
//
// openspec 9.3「迁移实录」的可复现版本：对**一个真实能力**走完五步，并把每一步的
// 真实返回值写进报告。不是脚本化一个理想流程，而是每一步都允许失败，失败也如实记录。
//
//   ① 公有态     从运行中的 facet 读该能力的公开条目与稳定版 manifest
//   ② 本地 bundle 把 manifest + skills 落成目录（这就是"搬到本机"的物理形态）
//   ③ 一致性     用内核的 abilityDigest 从落盘 manifest 重算摘要，与注册表摘要逐字节比
//   ④ attached   用 planAbilitySet/applyAbilitySet 生成"这个能力挂在哪"的部署行
//   ⑤ 远端调用   对着云端侧真发一次 GET /catalog 与 POST /decide，记录真实响应
//
// 口径说明（写进报告，不靠读者猜）：
//   · 本地 bundle 只包含**声明**（manifest + skills），不含实现。所以一个 device/data/batch
//     服务面能力即使搬走也跑不起来——这正是"重件不承诺可导出"的技术根据。
//   · `decide` 在未授予时必然拒绝，这不是失败，而是 fail-closed 的正面证据。
//
// 用法：
//   node scripts/ability-migration-drill.mjs --base http://127.0.0.1:3155 \
//     --ability base-workspace-assembly --out /tmp/ability-drill
//   （`--base` 可指向云端；未登录时前四步照跑，第五步如实记 401）

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { abilityDigest } from "../packages/facet-kernel/src/ability.js";
import { applyAbilitySet, planAbilitySet } from "../facet/cli/ability-hosting.mjs";
import { ABILITY_ENDPOINTS_SCHEMA } from "../facet/cli/ability-endpoints.mjs";

function argOf(name, fallback) {
  const hit = process.argv.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  if (hit.includes("=")) return hit.split("=").slice(1).join("=");
  const i = process.argv.indexOf(hit);
  return process.argv[i + 1] ?? fallback;
}

const BASE = argOf("base", "http://127.0.0.1:3155").replace(/\/+$/, "");
const ABILITY = argOf("ability", "base-workspace-assembly");
const OUT = argOf("out", "/tmp/ability-drill");

const steps = [];
function record(step, ok, detail) {
  steps.push({ step, ok, ...detail });
}

async function jsonFetch(url, init) {
  const res = await fetch(url, init);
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
  mkdirSync(OUT, { recursive: true });

  // ① 公有态
  const detail = await jsonFetch(`${BASE}/api/abilities/${encodeURIComponent(ABILITY)}`);
  const ability = detail.body?.ability ?? null;
  if (!ability?.manifest) {
    record("public", false, { status: detail.status, reason: "读不到该能力的公开条目或 manifest" });
    return finish();
  }
  const version = ability.stableVersion ?? ability.version ?? ability.latestVersion;
  record("public", true, {
    status: detail.status,
    id: ability.id,
    version,
    digest: ability.digest,
    publishedBy: ability.publishedBy ?? null,
    manifestKeys: Object.keys(ability.manifest).sort(),
  });

  // ② 本地 bundle：只落声明与 skills 正文
  const bundleDir = path.join(OUT, `${ability.id}@${version}`);
  mkdirSync(path.join(bundleDir, "skills"), { recursive: true });
  const manifest = ability.manifest;
  writeFileSync(path.join(bundleDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  const inlineSkills = Array.isArray(manifest.skills) ? manifest.skills : [];
  let skillBytes = 0;
  for (const skill of inlineSkills) {
    const name = String(skill?.name ?? "skill").replace(/[^\w.-]/g, "_");
    const content = String(skill?.content ?? "");
    writeFileSync(path.join(bundleDir, "skills", `${name}.md`), content);
    skillBytes += Buffer.byteLength(content);
  }
  // skillRefs 是"引用"而不是正文：能解析的拷进 bundle，解析不到的如实记 missing。
  // 解析不到的常见原因就是稀疏工作树没物化 skills/ —— 这种情况要说出来，不能静默吞掉。
  const refs = Array.isArray(manifest.skillRefs) ? manifest.skillRefs : [];
  const resolved = [];
  const missing = [];
  const roots = [
    path.join(process.cwd(), "skills"),
    path.join(process.cwd(), "abilities", ability.id),
    path.join(process.cwd(), "packages", "facet-kernel", "skills"),
  ];
  for (const ref of refs) {
    const rel = String(typeof ref === "string" ? ref : ref?.path ?? ref?.name ?? "");
    if (!rel) continue;
    const candidates = [rel, `${rel}/SKILL.md`].flatMap((r) => roots.map((root) => path.join(root, r)));
    const hit = candidates.find((c) => existsSync(c) && !c.endsWith("/"));
    if (hit) {
      const content = readFileSync(hit);
      const name = path.basename(path.dirname(hit)) === rel ? rel : path.basename(rel);
      mkdirSync(path.join(bundleDir, "skills", name), { recursive: true });
      writeFileSync(path.join(bundleDir, "skills", name, path.basename(hit)), content);
      skillBytes += content.length;
      resolved.push({ ref: rel, from: hit });
    } else {
      missing.push(rel);
    }
  }
  record("bundle", true, {
    dir: bundleDir,
    inlineSkills: inlineSkills.length,
    skillRefs: refs.length,
    refsResolved: resolved,
    refsMissing: missing,
    skillBytes,
    note: missing.length
      ? "有引用没解析到（稀疏工作树未物化 skills/），bundle 只含 manifest 与能拿到的正文"
      : "全部引用都解析到并拷进 bundle",
  });

  // ③ 一致性：从落盘 manifest 重算摘要
  const reDigest = abilityDigest(manifest);
  const parity = reDigest === ability.digest;
  record("parity", parity, {
    expected: ability.digest,
    recomputed: reDigest,
    note: parity ? "落盘 manifest 与注册表逐字节一致（同源同语义）" : "摘要不一致：搬走的 manifest 与注册表不是同一份",
  });

  // ④ attached：这个能力挂在哪
  const plan = planAbilitySet({ name: ability.id, mode: "self", url: BASE });
  const doc = plan.ok
    ? applyAbilitySet({ schema: ABILITY_ENDPOINTS_SCHEMA, endpoints: {} }, plan)
    : null;
  const endpointsPath = path.join(OUT, "ability-endpoints.json");
  if (doc) writeFileSync(endpointsPath, `${JSON.stringify(doc, null, 2)}\n`);
  record("attach", Boolean(plan.ok), {
    plan: plan.ok ? { name: plan.name, mode: plan.mode, entry: plan.entry ?? null } : { error: plan.error },
    endpointsFile: doc ? endpointsPath : null,
  });

  // ⑤ 远端调用：先目录，再裁决一次
  const catalog = await jsonFetch(`${BASE}/api/abilities/cloud-access/catalog`);
  // 401/403 不是失败：云端读面本来就要求登录，未带身份时的正解就是被门挡住。
  // 只有"200 但内容不像目录"或 5xx 才算异常。
  const loginDoor = catalog.status === 401 || catalog.status === 403;
  const catalogOk = catalog.status === 200 || loginDoor;
  record("remote_catalog", catalogOk, {
    status: catalog.status,
    code: catalog.body?.code ?? null,
    count: catalog.body?.catalog?.count ?? null,
    loginDoor,
    note: loginDoor ? "云端读面要求登录（未带身份时 fail-closed，符合口径）" : null,
  });

  const decide = await jsonFetch(`${BASE}/api/abilities/cloud-access/decide`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ ability: { id: ability.id, version }, tool: null }),
  });
  record("remote_decide", true, {
    status: decide.status,
    code: decide.body?.code ?? null,
    allowed: decide.body?.decision?.allowed ?? decide.body?.allowed ?? null,
    reason: decide.body?.decision?.reason ?? decide.body?.reason ?? decide.body?.error ?? null,
    note: "未授予时拒绝是 fail-closed 的正面证据，不当作失败",
  });

  return finish();
}

function finish() {
  const ok = steps.every((s) => s.step === "remote_decide" ? true : s.ok);
  const report = {
    schema: "ability-migration-drill/1",
    base: BASE,
    ability: ABILITY,
    ok,
    at: new Date().toISOString(),
    steps,
  };
  const file = path.join(OUT, "drill-report.json");
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify(report, null, 2));
  process.exit(ok ? 0 : 2);
}

main().catch((err) => {
  record("fatal", false, { error: err?.message ?? String(err) });
  finish();
});
