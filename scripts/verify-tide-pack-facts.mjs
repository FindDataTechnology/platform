#!/usr/bin/env node
// verify-tide-pack-facts.mjs — 对 tide pack（外部仓工作树）做可复跑的事实核对，
// 用于 tasks.md 5.1 / 5.4 / 5.5 / 5.7 / 5.9 / 5.10 / 5.11 的“证据或解除条件”。
//
// 只读外部 manifest + 调 paas 已有实现（validatePackManifest / effectiveMcpTools /
// materializeAcpWorkspace），不改任何仓。零 token、零网络。
//
// 用法：
//   node scripts/verify-tide-pack-facts.mjs
//   FLEET_PACKS_ROOT=/path/to/fleet-packs node scripts/verify-tide-pack-facts.mjs
//
// 退出码 0 = 所有“应成立”的论断成立；1 = 至少一条不成立（打印 check 名）。

import { readFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { validatePackManifest, effectiveMcpTools } from "../lib/pack-manifest.js";
import { materializeAcpWorkspace } from "../agent-runner/compose-acp.js";

const ROOT = process.env.FLEET_PACKS_ROOT || "/Users/chengsishi/finddata/fleet-packs";
const ROLES = path.join(ROOT, "tide/tide-coding-roles/manifest.json");
const FLEET = path.join(ROOT, "tide/tide-coding-fleet/manifest.json");

const checks = [];
const ok = (name, pass, detail) => { checks.push({ name, pass, detail }); };

const readJson = (p) => JSON.parse(readFileSync(p, "utf8"));
const sorted = (a) => [...a].sort();

const roles = readJson(ROLES);
const fleet = readJson(FLEET);

// ── 1. 六岗声明通过 paas 校验器（不是只过 python 脚本） ────────────────────
{
  const errors = validatePackManifest(roles);
  const fatal = errors.filter((e) => !e.warning);
  ok("roles manifest passes paas validatePackManifest", fatal.length === 0, {
    total: errors.length,
    fatal: fatal.length,
    warnings: errors.filter((e) => e.warning).map((e) => e.error).slice(0, 3),
  });
}

// ── 2. 逐岗 effectiveMcpTools 与声明一致（收窄是恒等，不是放宽） ───────────
{
  const rows = [];
  for (const agent of roles.agents) {
    const eff = effectiveMcpTools(roles, agent);
    const declared = agent.resources?.mcpTools ?? {};
    const eq = Object.keys(eff).every((k) => JSON.stringify(sorted(eff[k])) === JSON.stringify(sorted(declared[k] ?? [])))
      && Object.keys(declared).every((k) => k in eff);
    rows.push({ role: agent.name, effective: eff, declared, equal: eq });
    ok(`effectiveMcpTools == declared for ${agent.name}`, eq, eff);
  }
  ok("six roles declared", rows.length === 6, rows.length);
}

// ── 3. reviewer 只读：无 memory_write_page ────────────────────────────────
{
  const reviewer = roles.agents.find((a) => /审核/.test(a.name));
  const tools = reviewer ? (effectiveMcpTools(roles, reviewer)["fd-memory"] ?? []) : [];
  ok("reviewer effective has no memory_write_page", tools.length > 0 && !tools.includes("memory_write_page"), tools);
}

// ── 4. 负例：给实施岗硬加 fleet_apply，运行时被 pack allowTools 交集裁掉 ──
{
  const worker = roles.agents.find((a) => /实施/.test(a.name));
  const mutated = JSON.parse(JSON.stringify(roles));
  const mw = mutated.agents.find((a) => a.name === worker.name);
  mw.resources.mcpTools["fd-memory"].push("fleet_apply");
  const eff = effectiveMcpTools(mutated, mw)["fd-memory"] ?? [];
  ok("widening with fleet_apply is dropped by effectiveMcpTools", !eff.includes("fleet_apply"), {
    after: eff,
    dropped: "fleet_apply",
  });
}

// ── 5. toolFace：平台词表是否允许六档（orchestrate/docs/code/review/verify/merge）
{
  const mutated = JSON.parse(JSON.stringify(roles));
  const w = mutated.agents.find((a) => /实施/.test(a.name));
  w.serving = { ...(w.serving ?? {}), toolFace: "code" };
  const errors = validatePackManifest(mutated);
  const hit = errors.find((e) => /serving\.toolFace/.test(String(e.error)));
  ok("toolFace='code' is rejected by current platform vocab", Boolean(hit), hit ? hit.error : "NO ERROR — platform accepts six faces");
}

// ── 6. 技能物化：SKILL.md 真落地 + frontmatter 可解析 ─────────────────────
{
  const home = mkdtempSync(path.join(tmpdir(), "tide-pack-"));
  try {
    const skill = (roles.skills ?? [])[0];
    const skillPath = `packs/${roles.name}/${skill.name}`; // composeDescriptor: skillPaths = packs/<packId>/<name>
    const entry = {
      name: "实施岗",
      metadata: {
        agentName: "实施岗",
        persona: "test persona",
        skills: [skillPath],
        mcpServers: ["fd-memory"],
      },
    };
    const spec = materializeAcpWorkspace({
      homeRoot: home,
      agentKey: "tide-worker",
      entry,
      skillContents: { [skillPath]: skill.content },
      harnessName: "acp-claude-code",
      log: { warn() {} },
    });
    const file = path.join(spec.workspace, ".claude/skills", skill.name, "SKILL.md");
    const exists = existsSync(file);
    const body = exists ? readFileSync(file, "utf8") : "";
    const fm = body.startsWith("---\n") && /^name:\s*\S+/m.test(body) && /^description:\s*\S+/m.test(body);
    ok("materializeAcpWorkspace lands .claude/skills/<name>/SKILL.md", exists, {
      file: file.replace(home, "<tmp>"),
      bytes: body.length,
      sha256: exists ? createHash("sha256").update(body).digest("hex").slice(0, 16) : null,
    });
    ok("materialized SKILL.md frontmatter parses", fm, body.split("\n").slice(0, 3));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

// ── 7. 缺技能负例：空 skillContents 时是否报 MISSING_SKILL ───────────────
{
  const home = mkdtempSync(path.join(tmpdir(), "tide-pack-"));
  try {
    const skill = (roles.skills ?? [])[0];
    const entry = {
      name: "实施岗",
      metadata: { agentName: "实施岗", persona: "p", skills: [`packs/${roles.name}/${skill.name}`], mcpServers: [] },
    };
    let threw = null;
    let spec = null;
    try {
      spec = materializeAcpWorkspace({
        homeRoot: home,
        agentKey: "tide-worker",
        entry,
        skillContents: {},
        harnessName: "acp-claude-code",
        log: { warn() {} },
      });
    } catch (err) {
      threw = err.code || err.message;
    }
    const file = spec ? path.join(spec.workspace, ".claude/skills", skill.name, "SKILL.md") : null;
    // 本 check 记录现状：空 skillContents 会抛错（fail-loud），但错误码不是 MISSING_SKILL。
    ok("missing skill content fails loud at materialize time", Boolean(threw), {
      threw,
      fileExists: file ? existsSync(file) : null,
      note: threw && !/MISSING_SKILL/.test(String(threw)) ? "throws generic Error, no MISSING_SKILL code (5.4 half-gap)" : null,
    });
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

// ── 8. fleet：supervisor / 0 handoff / 6 成员 ─────────────────────────────
{
  const orch = fleet.fleet?.orchestration ?? {};
  const mode = orch.mode;
  const handoffs = orch.edges ?? orch.handoffs ?? [];
  const members = fleet.fleet?.members ?? [];
  ok("fleet mode=supervisor", mode === "supervisor", mode);
  ok("fleet handoff edges = 0", handoffs.length === 0, handoffs.length);
  ok("fleet keeps 6 permission members", members.length === 6, members.length);
}

// ── 9. 5.10 / 5.11 事实：无 vendor 技能、无 memory 块、无 files ──────────
{
  const skills = roles.skills ?? [];
  const files = skills.reduce((n, s) => n + (Array.isArray(s.files) ? s.files.length : 0), 0);
  ok("roles pack carries exactly 1 inline skill, 0 vendored files", skills.length === 1 && files === 0, { skills: skills.length, files });
  const mem = fleet.memory ?? {};
  const fleetLevel = mem.store?.home === "member" && mem.read?.scope === "own+shared";
  const perRole = (roles.agents ?? []).filter((a) => a.memory).length;
  ok("fleet-level memory block present (store.home=member, read=own+shared)", fleetLevel, mem);
  ok("per-role write authority split absent (5.11 gap)", perRole === 0 && mem.write?.authority === "private", {
    perRoleBlocks: perRole,
    fleetWriteAuthority: mem.write?.authority ?? null,
  });
}

// ── 10. bridge 行是否按角色收窄（5.7） ───────────────────────────────────
{
  const src = readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), "..", "agent-runner/fleet-bridge-rows.js"), "utf8");
  ok("fleet bridge rows carry no per-role allowTools (5.7 gap)", !/allowTools/.test(src), "agent-runner/fleet-bridge-rows.js");
}

const failed = checks.filter((c) => !c.pass);
console.log(JSON.stringify({ root: ROOT, total: checks.length, failed: failed.length, checks }, null, 2));
process.exit(failed.length === 0 ? 0 : 1);