#!/usr/bin/env node
// 探针：承载技能在两类 harness 上的物化落地面（Scenario「物化后正文真落地」/「bare harness 不冒充落地」）。
//
// 判点走 paas 真实实现：
//   agent-runner/compose-acp.js::materializeAcpWorkspace / acpLandingFor / acpLayoutFor
//   lib/harness-catalog.js 的 install 面（doubao 无 install ⇒ 无 skillsDir）
// 输入：fleet-packs 真身 manifest（运行时真身，不是 template）。
//
// 用法：node openspec/changes/add-tide-norm-injection/notes/probe-materialize-norm-injection.mjs
// 退出码：0 = claude 落地成立且 doubao 如实记未落地；1 = 判点不成立；2 = 环境错误。

import { readFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../../..");
const PACK_DIR = process.env.FLEET_PACKS_ROOT
  ? path.join(process.env.FLEET_PACKS_ROOT, "tide/tide-coding-roles")
  : path.resolve(REPO, "../fleet-packs/tide/tide-coding-roles");
const MANIFEST = path.join(PACK_DIR, "manifest.json");

if (!existsSync(MANIFEST)) {
  console.error(`probe: pack manifest missing: ${MANIFEST} → rc=2（环境错误，不当绿）`);
  process.exit(2);
}

const { materializeAcpWorkspace, acpLandingFor, acpLayoutFor } = await import(
  path.join(REPO, "agent-runner/compose-acp.js")
);

const manifest = JSON.parse(readFileSync(MANIFEST, "utf8"));
const carrier = (manifest.skills ?? []).find((s) => s?.name === "tide-norm-carrier");
if (!carrier) {
  console.error("probe: pack skills[] has no tide-norm-carrier → rc=2（1.2 未落地，本探针无对象）");
  process.exit(2);
}

const countAvoidPairs = (body) => (String(body).match(/_Avoid_/g) ?? []).length;

const entry = {
  name: "tide-implementer",
  metadata: {
    agentName: "tide-implementer",
    persona: "tide-implementer",
    skills: ["tide-norm-carrier"],
    mcpServers: [],
    workspace: { enabled: false },
  },
};
const skillContents = { "tide-norm-carrier": carrier.content };

const results = [];
const quiet = { log: () => {}, warn: () => {}, error: () => {} };

function materialize(harnessName) {
  const homeRoot = mkdtempSync(path.join(tmpdir(), `probe-norm-${harnessName.replace(/\W+/g, "-")}-`));
  try {
    const out = materializeAcpWorkspace({
      homeRoot,
      agentKey: "tide-implementer",
      entry,
      skillContents,
      harnessName,
      log: quiet,
    });
    return { ...out, homeRoot };
  } finally {
    // 保留到读取后再删；调用方读完自行 cleanup
  }
}

let rc = 0;

// ── A. acp-claude-code：正文真落地 ──────────────────────────────────────────
{
  const landing = acpLandingFor("acp-claude-code");
  const out = materialize("acp-claude-code");
  const expectedRel = landing?.skillsDir ? path.join(landing.skillsDir, "tide-norm-carrier", "SKILL.md") : null;
  const skillPath = expectedRel ? path.join(out.workspace, expectedRel) : null;
  const exists = skillPath ? existsSync(skillPath) : false;
  const body = exists ? readFileSync(skillPath, "utf8") : "";
  const avoidPairs = countAvoidPairs(body);
  const fmOk = body.startsWith("---");
  const ok = Boolean(exists && fmOk && avoidPairs >= 3);
  if (!ok) rc = 1;
  results.push({
    harness: "acp-claude-code",
    layout: acpLayoutFor("acp-claude-code"),
    landing,
    workspace: out.workspace,
    skillPath,
    exists,
    frontmatter: fmOk,
    avoidPairs,
    unmapped: out.unmapped,
    ok,
  });
  rmSync(out.homeRoot, { recursive: true, force: true });
}

// ── B. doubao：bare harness，MUST 如实记未落地 ─────────────────────────────
{
  const landing = acpLandingFor("doubao");
  const out = materialize("doubao");
  const skillDirGuess = path.join(out.workspace, ".claude/skills/tide-norm-carrier/SKILL.md");
  const landedOnDisk = existsSync(skillDirGuess);
  const unmapped = Array.isArray(out.unmapped) ? out.unmapped : [];
  const namesBare = unmapped.includes("skills") || unmapped.includes("persona");
  // 判点：doubao 上不得声称正文落地；unmapped 必须点名 skills/persona
  const ok = !landedOnDisk && namesBare;
  if (!ok) rc = 1;
  results.push({
    harness: "doubao",
    layout: acpLayoutFor("doubao"),
    landing,
    workspace: out.workspace,
    skillPath: skillDirGuess,
    exists: landedOnDisk,
    unmapped,
    ok,
  });
  rmSync(out.homeRoot, { recursive: true, force: true });
}

for (const r of results) {
  console.log(`[${r.harness}] layout=${String(r.layout)} landing=${JSON.stringify(r.landing)}`);
  console.log(`  workspace=${r.workspace}`);
  console.log(`  skillPath=${r.skillPath}`);
  if (r.harness === "acp-claude-code") {
    console.log(`  SKILL.md exists=${r.exists} frontmatter=${r.frontmatter} _Avoid_ 出现次数=${r.avoidPairs}`);
    console.log(`  unmapped=${JSON.stringify(r.unmapped)}`);
    console.log(`  → 判点「素材化后正文真落地」= ${r.ok ? "PASS" : "FAIL"}`);
  } else {
    console.log(`  SKILL.md on disk=${r.exists} unmapped=${JSON.stringify(r.unmapped)}`);
    console.log(
      `  → 判点「bare harness 不冒充落地」= ${r.ok ? "PASS（如实记未落地）" : "FAIL（要么落了盘，要么 unmapped 没点名）"}`,
    );
  }
}

console.log(`\nRESULT: ${rc === 0 ? "PASS" : "FAIL"}`);
process.exit(rc);
