#!/usr/bin/env node
// ── check-tide-skill-sync: the tide-guide pack source vs. what a harness has ──
//
// The tide skills are written to be READ: a human opens SKILL.md and acts.
// That only holds if the copy in `<dotdir>/skills/` is the copy in
// `packs/tide-guide/skills/` — and nothing enforced that. The measured drift
// that motivated this gate: pack source said 1.3.0, `~/.claude/skills/tide-*`
// said 1.2.0, and every one of them was a byte apart, silently.
//
// The skill set is never hardcoded here: it comes from `manifest.json`'s
// `skills[]`, so a new skill (tide-pack-change, 1.5.0) is covered the moment it
// is declared — `--fix` materializes it and the next check compares it.
//
// Compares, per skill named in `manifest.json`, the WHOLE skill directory
// (SKILL.md + references/**) and the frontmatter version:
//
//   node scripts/check-tide-skill-sync.mjs                 # 默认 pack ↔ ~/.claude/skills
//   node scripts/check-tide-skill-sync.mjs --json          # 结构化（CI / 脚本消费）
//   node scripts/check-tide-skill-sync.mjs --fix           # 把正本物化到安装副本
//        [--pack <dir>] [--installed <dir>]
//
// Exit: 0 一致 / 1 漂移 / 2 用法错误。
//
// Why `--fix` and not `facet install tide-guide`: the tide-guide pack is a
// FIRST-PARTY pack — the market has no such id, and `installPack` resolves the
// market only. Both were measured (`packs/tide-guide/README.md`):
//   facet install tide-guide          → Agent not found
//   facet install ./packs/tide-guide  → Agent not found
// Its real distribution path is "ship in facet's dist/guides → facet connect
// materializes SKILL.md". That path also only writes SKILL.md, so references/
// would never land; --fix is the offline materializer that keeps the whole
// tree in sync until a facet release carries the new pack.
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_PACK = path.join(REPO, "packs", "tide-guide");
export const FIX_HINT = "node scripts/check-tide-skill-sync.mjs --fix";

/** The repair command for the exact pack/installed dirs checked, not the defaults. */
export function fixHintFor({ packDir = DEFAULT_PACK, installedDir = path.join(homedir(), ".claude", "skills") } = {}) {
  const parts = [FIX_HINT];
  if (path.resolve(packDir) !== path.resolve(DEFAULT_PACK)) parts.push(`--pack ${JSON.stringify(packDir)}`);
  if (path.resolve(installedDir) !== path.resolve(path.join(homedir(), ".claude", "skills"))) {
    parts.push(`--installed ${JSON.stringify(installedDir)}`);
  }
  return parts.join(" ");
}

/** `--name value` from an argv slice; the flag may also be `--name=value`. */
export function argValue(argv, name, fallback = null) {
  const eq = argv.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? fallback : (argv[i + 1] ?? fallback);
}

/** YAML frontmatter `metadata.version` (falls back to a top-level version). */
export function frontmatterVersion(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(text ?? ""));
  if (!m) return null;
  const body = m[1];
  const meta = /^metadata:[ \t]*\r?\n((?:[ \t]+.*(?:\r?\n|$))*)/m.exec(body);
  const v = /^[ \t]*version:[ \t]*"?([^"\r\n#]+?)"?[ \t]*$/m.exec(meta ? meta[1] : body);
  return v ? v[1].trim() : null;
}

/** YAML frontmatter `name:` — the identity the harness indexes the skill by. */
export function frontmatterName(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(String(text ?? ""));
  if (!m) return null;
  const n = /^name:[ \t]*"?(.+?)"?[ \t]*$/m.exec(m[1]);
  return n ? n[1].trim() : null;
}

export function sha256(file) {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/** Every regular file under `dir`, as sorted POSIX-style relative paths. */
export function walkFiles(dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  const visit = (rel) => {
    for (const entry of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const next = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) visit(next);
      else if (entry.isFile()) out.push(next);
    }
  };
  visit("");
  return out.sort();
}

/** The pack's declared skills, or the directories on disk when there is no manifest. */
export function packSkills(packDir) {
  const manifestFile = path.join(packDir, "manifest.json");
  if (existsSync(manifestFile)) {
    try {
      const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
      if (Array.isArray(manifest.skills) && manifest.skills.length) {
        return {
          version: String(manifest.version ?? ""),
          skills: manifest.skills.map((s) => String(s?.name ?? "")).filter(Boolean),
        };
      }
      return { version: String(manifest.version ?? ""), skills: [] };
    } catch {
      return { version: "", skills: [], error: `manifest 不是合法 JSON：${manifestFile}` };
    }
  }
  const skillsDir = path.join(packDir, "skills");
  const skills = existsSync(skillsDir)
    ? readdirSync(skillsDir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort()
    : [];
  return { version: "", skills };
}

/**
 * Compare one skill dir. Pure over the two paths (no writes), so a test can hand
 * it a fixture it made one byte different.
 */
export function diffSkill({ name, packDir, installedDir, packVersion = null }) {
  const src = path.join(packDir, "skills", name);
  const dst = path.join(installedDir, name);
  const violations = [];
  if (!existsSync(src)) {
    return [{ skill: name, kind: "source-missing", file: `skills/${name}`, detail: "pack 源里没有这个技能目录" }];
  }
  const srcFiles = walkFiles(src);
  const dstFiles = walkFiles(dst);
  for (const file of srcFiles) if (!dstFiles.includes(file)) {
    violations.push({ skill: name, kind: "missing", file, detail: `安装副本缺文件 ${name}/${file}` });
  }
  for (const file of dstFiles) if (!srcFiles.includes(file)) {
    violations.push({ skill: name, kind: "extra", file, detail: `安装副本多出文件 ${name}/${file}（源里没有）` });
  }
  for (const file of srcFiles) {
    if (!dstFiles.includes(file)) continue;
    const a = sha256(path.join(src, file));
    const b = sha256(path.join(dst, file));
    if (a !== b) {
      violations.push({
        skill: name,
        kind: "content",
        file,
        detail: `${name}/${file} 内容不同（src ${a.slice(0, 8)} / 装 ${b.slice(0, 8)}）`,
        srcHash: a,
        dstHash: b,
      });
    }
  }
  // Version identity: manifest == every SKILL.md frontmatter == installed copy.
  const srcSkill = path.join(src, "SKILL.md");
  const dstSkill = path.join(dst, "SKILL.md");
  const srcVersion = existsSync(srcSkill) ? frontmatterVersion(readFileSync(srcSkill, "utf8")) : null;
  const dstVersion = existsSync(dstSkill) ? frontmatterVersion(readFileSync(dstSkill, "utf8")) : null;
  if (existsSync(srcSkill)) {
    const declared = frontmatterName(readFileSync(srcSkill, "utf8"));
    if (declared && declared !== name) {
      violations.push({ skill: name, kind: "name", file: "SKILL.md", detail: `frontmatter name=${declared} 与目录名 ${name} 不一致` });
    }
  }
  if (packVersion && srcVersion && srcVersion !== packVersion) {
    violations.push({
      skill: name,
      kind: "version",
      file: "SKILL.md",
      detail: `SKILL.md version ${srcVersion} 与 manifest ${packVersion} 不一致（四处版本必须同源）`,
    });
  }
  if (existsSync(dstSkill) && srcVersion !== dstVersion) {
    violations.push({
      skill: name,
      kind: "version",
      file: "SKILL.md",
      detail: `${name} 版本漂移：源 ${srcVersion ?? "?"} / 装 ${dstVersion ?? "?"}`,
      srcVersion,
      dstVersion,
    });
  }
  return violations;
}

export function checkSync({ packDir = DEFAULT_PACK, installedDir = path.join(homedir(), ".claude", "skills") } = {}) {
  const { version, skills, error } = packSkills(packDir);
  if (error) return { ok: false, packDir, installedDir, packVersion: version, skills: [], violations: [{ skill: null, kind: "manifest", file: "manifest.json", detail: error }] };
  const violations = [];
  for (const name of skills) violations.push(...diffSkill({ name, packDir, installedDir, packVersion: version }));
  return { ok: violations.length === 0, packDir, installedDir, packVersion: version, skills, violations };
}

/** Materialize the pack's skill trees onto the installed copies (offline "reinstall"). */
export function applyFix({ packDir = DEFAULT_PACK, installedDir = path.join(homedir(), ".claude", "skills") } = {}) {
  const { skills } = packSkills(packDir);
  const actions = [];
  for (const name of skills) {
    const src = path.join(packDir, "skills", name);
    const dst = path.join(installedDir, name);
    if (!existsSync(src)) continue;
    const srcFiles = walkFiles(src);
    const dstFiles = walkFiles(dst);
    for (const file of srcFiles) {
      const from = path.join(src, file);
      const to = path.join(dst, file);
      const existed = existsSync(to);
      if (existed && sha256(from) === sha256(to)) continue;
      mkdirSync(path.dirname(to), { recursive: true });
      writeFileSync(to, readFileSync(from));
      chmodSync(to, statSync(from).mode & 0o777);
      actions.push({ skill: name, file, action: existed ? "updated" : "written" });
    }
    // A file the source no longer has must go, or the trees never converge.
    for (const file of dstFiles) {
      if (srcFiles.includes(file)) continue;
      rmSync(path.join(dst, file), { force: true });
      actions.push({ skill: name, file, action: "removed" });
    }
  }
  return actions;
}

function main(argv) {
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log([
      "用法: node scripts/check-tide-skill-sync.mjs [--json] [--fix]",
      "         [--pack <tide-guide 目录>] [--installed <skills 目录>]",
      "",
      "  逐文件（SHA-256）与 frontmatter version 比对 pack 正本和安装副本；",
      "  漂移时打印修复命令并以 1 退出。--fix 把正本物化到安装副本（离线重装）。",
      `  默认 pack：${DEFAULT_PACK}`,
      "  默认安装副本：~/.claude/skills",
      "  升级 CLI 后刷全部已装 harness 与 ~/.agents/skills：facet skills sync --json",
    ].join("\n"));
    return 0;
  }
  const packDir = path.resolve(argValue(argv, "pack", DEFAULT_PACK));
  const installedDir = path.resolve(argValue(argv, "installed", path.join(homedir(), ".claude", "skills")));
  const json = argv.includes("--json");
  if (!existsSync(packDir)) {
    console.error(`check-tide-skill-sync: pack 目录不存在：${packDir}`);
    return 2;
  }
  const packLabel = path.basename(packDir);
  const fixHint = fixHintFor({ packDir, installedDir });

  let result = checkSync({ packDir, installedDir });
  let fixed = null;
  if (!result.ok && argv.includes("--fix")) {
    fixed = applyFix({ packDir, installedDir });
    result = checkSync({ packDir, installedDir });
  }

  if (json) {
    console.log(JSON.stringify({
      ok: result.ok,
      pack: packDir,
      installed: installedDir,
      packVersion: result.packVersion,
      skills: result.skills,
      fix: result.ok ? null : fixHint,
      fixed,
      violations: result.violations,
    }, null, 2));
    return result.ok ? 0 : 1;
  }

  if (result.ok) {
    console.log(`✓ ${packLabel} 安装副本与 pack 正本一致（${result.skills.length} 技能 · version ${result.packVersion || "?"} · ${installedDir}）`);
    if (fixed?.length) console.log(`  已物化 ${fixed.length} 个文件（重装完成）`);
    return 0;
  }
  console.log(`✗ ${packLabel} 漂移 ${result.violations.length} 项（pack ${result.packVersion || "?"} → ${installedDir}）`);
  for (const v of result.violations) console.log(`  ${v.skill ?? "-"}  ${v.kind}  ${v.detail}`);
  if (fixed?.length) console.log(`  已物化 ${fixed.length} 个文件；仍未一致，见上`);
  console.log(`修复：${fixHint}`);
  console.log("     （第一方 guide pack 随 facet 的 dist/guides 分发；`facet install tide-guide` 对它返回 Agent not found，");
  console.log("      发版后等价路径是 `facet connect` 或 `facet skills sync`——全量刷已装 harness 与 ~/.agents/skills；");
  console.log("      未发版前用本脚本 --fix 物化源树）");
  return 1;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) process.exit(main(process.argv.slice(2)));
