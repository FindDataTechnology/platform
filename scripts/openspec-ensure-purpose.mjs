#!/usr/bin/env node
// ── openspec-ensure-purpose ──────────────────────────────────────────────────
// 归档前把 `## Purpose` 补进 change 的 delta spec。
//
// 机制缺陷（2026-12-23 实测）：`openspec archive` 对新建 capability 的 main
// spec 默认写占位 `TBD - created by archiving change <id>. Update Purpose after
// archive.`；merge gate 的 openspec 探针（`openspec validate <change> --strict`）
// 恰好把该占位判 ERROR → 任何没写 Purpose 的新 capability 的 merge 卡必然
// blocked（tide-landing-truthful 14:16、tide-merge-queue-preview-ci 14:30 各卡
// 3h+，重试每次同因）。openspec 自己的 buildSpecSkeleton() 在 delta 的
// `specs/<cap>/spec.md` 里带 `## Purpose` 时直接沿用（#1413），所以归档前由
// steward 脚本调本工具补齐即可让 archive 写出有署名的 Purpose。
//
// 用法：node scripts/openspec-ensure-purpose.mjs --root <repo> --change <id>
// 退出码：0 = 补齐或已具备；1 = 找不到 change 目录 / 无法写出。
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const PURPOSE_PLACEHOLDER_PREFIX = "TBD - created by archiving change ";
const PLACEHOLDER_RE = /TBD - created by archiving change |^\s*(?:TBD|TODO)\b/m;
const PURPOSE_HEADING_RE = /^ {0,3}##\s+Purpose\s*$/m;

function plain(text) {
  return String(text ?? "")
    .replace(/`/g, "")
    .replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

function clip(text, max = 320) {
  const s = plain(text);
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const lastStop = Math.max(cut.lastIndexOf("。"), cut.lastIndexOf("."), cut.lastIndexOf("；"), cut.lastIndexOf(";"));
  return (lastStop > max * 0.5 ? cut.slice(0, lastStop + 1) : cut).trim();
}

function paragraphs(sectionBody) {
  const lines = String(sectionBody ?? "").replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let buf = [];
  for (const line of lines) {
    if (!line.trim()) {
      if (buf.length > 0) { blocks.push(plain(buf.join("\n"))); buf = []; }
      continue;
    }
    buf.push(line);
  }
  if (buf.length > 0) blocks.push(plain(buf.join("\n")));
  return blocks.filter(Boolean);
}

/** 首段若只是「…：」引语（P3/P4 的 Why 都这样），把下一段并进来，别拿冒号句当 Purpose。 */
function purposeParagraph(sectionBody) {
  const blocks = paragraphs(sectionBody);
  if (blocks.length === 0) return "";
  let out = blocks[0];
  for (let i = 1; i < blocks.length; i += 1) {
    if (!/[：:]\s*$/.test(out) && plain(out).length >= 40) break;
    out = `${out} ${blocks[i]}`;
  }
  return out;
}

/** 从 proposal.md 提取 Purpose 素材：优先 `## Why…` 首段，其次 `## What Changes` 首段。 */
export function purposeFromProposal(text) {
  const src = String(text ?? "").replace(/\r\n?/g, "\n");
  for (const head of [/^##\s+Why[^\n]*$/m, /^##\s+What Changes[^\n]*$/m]) {
    const m = src.match(head);
    if (!m || m.index == null) continue;
    const rest = src.slice(m.index + m[0].length);
    const next = rest.search(/^#{1,2}\s+\S/m);
    const body = next === -1 ? rest : rest.slice(0, next);
    const para = purposeParagraph(body);
    if (para) return clip(para);
  }
  return null;
}

/** delta/main spec 的 Purpose 状态：ok | placeholder | missing */
export function purposeState(specText) {
  const src = String(specText ?? "").replace(/\r\n?/g, "\n");
  const m = src.match(PURPOSE_HEADING_RE);
  if (!m || m.index == null) return "missing";
  const rest = src.slice(m.index + m[0].length);
  const next = rest.search(/^ {0,3}##\s+\S/m);
  const body = (next === -1 ? rest : rest.slice(0, next)).trim();
  if (!body) return "placeholder";
  if (PLACEHOLDER_RE.test(body)) return "placeholder";
  return "ok";
}

/**
 * 把 purpose 写进 spec：已有 `## Purpose` 占位就替换正文，没有就插在首个 H1 后。
 * 已有真 Purpose 原样返回（幂等）。
 */
export function ensurePurposeInSpec(specText, purpose) {
  const src = String(specText ?? "").replace(/\r\n?/g, "\n");
  const state = purposeState(src);
  if (state === "ok") return { text: src, changed: false, state };
  const body = String(purpose ?? "").trim();
  if (!body) throw new Error("ensurePurposeInSpec: purpose is required");
  const m = src.match(PURPOSE_HEADING_RE);
  if (m && m.index != null) {
    const head = src.slice(0, m.index + m[0].length);
    const rest = src.slice(m.index + m[0].length);
    const next = rest.search(/^ {0,3}##\s+\S/m);
    const tail = next === -1 ? "" : rest.slice(next);
    const out = `${head}\n\n${body}\n\n${tail}`.replace(/\n{3,}/g, "\n\n");
    return { text: out, changed: true, state };
  }
  const h1 = src.match(/^#\s+[^\n]*\n/m);
  if (h1 && h1.index === 0) {
    const titleEnd = h1[0].length;
    const out = `${src.slice(0, titleEnd)}\n## Purpose\n\n${body}\n\n${src.slice(titleEnd).trimStart()}`;
    return { text: out, changed: true, state };
  }
  const out = `## Purpose\n\n${body}\n\n${src}`.replace(/\n{3,}/g, "\n\n");
  return { text: out, changed: true, state };
}

/** 对 change 目录下每个 delta spec 补齐 Purpose；返回逐文件结果。 */
export function ensureChangePurpose({ root, changeId }) {
  if (typeof root !== "string" || !root.trim()) throw new Error("ensureChangePurpose: root is required");
  if (typeof changeId !== "string" || !changeId.trim()) throw new Error("ensureChangePurpose: changeId is required");
  const changeDir = path.join(root, "openspec", "changes", changeId);
  if (!existsSync(changeDir)) throw new Error(`change directory missing: ${path.relative(root, changeDir)}`);
  let proposal = "";
  try { proposal = readFileSync(path.join(changeDir, "proposal.md"), "utf8"); } catch { /* optional */ }
  const fromProposal = purposeFromProposal(proposal);
  const specsDir = path.join(changeDir, "specs");
  const results = [];
  const caps = existsSync(specsDir)
    ? readdirSync(specsDir).filter((n) => {
      try { return statSync(path.join(specsDir, n)).isDirectory(); } catch { return false; }
    })
    : [];
  for (const cap of caps) {
    const specPath = path.join(specsDir, cap, "spec.md");
    if (!existsSync(specPath)) continue;
    const rel = path.relative(root, specPath).split(path.sep).join("/");
    const before = readFileSync(specPath, "utf8");
    const state = purposeState(before);
    if (state === "ok") {
      results.push({ file: rel, changed: false, state });
      continue;
    }
    const purpose = fromProposal || clip(`Capability ${cap}，由 OpenSpec change ${changeId} 交付并归档。`);
    const { text, changed } = ensurePurposeInSpec(before, purpose);
    if (changed) writeFileSync(specPath, text);
    results.push({ file: rel, changed, state, purpose });
  }
  return { changeId, changeDir: path.relative(root, changeDir).split(path.sep).join("/"), results };
}

function argOf(argv, name) {
  const i = argv.indexOf(`--${name}`);
  if (i === -1) return null;
  const v = argv[i + 1];
  return v && !v.startsWith("--") ? v : null;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  const argv = process.argv.slice(2);
  const changeId = argOf(argv, "change");
  const root = path.resolve(argOf(argv, "root") || process.cwd());
  if (!changeId) {
    console.error("用法: node scripts/openspec-ensure-purpose.mjs --root <repo> --change <changeId>");
    process.exit(2);
  }
  try {
    const r = ensureChangePurpose({ root, changeId });
    const changed = r.results.filter((x) => x.changed);
    if (changed.length === 0) console.log(`ensure-purpose: ${changeId} 已在 delta spec 带 Purpose（或无需补齐）`);
    for (const x of changed) console.log(`ensure-purpose: + ${x.file}（原状态 ${x.state}）`);
    process.exit(0);
  } catch (err) {
    console.error(`ensure-purpose: ${String(err?.message ?? err)}`);
    process.exit(1);
  }
}