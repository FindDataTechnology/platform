#!/usr/bin/env node
// ── resume-draft: 按目标 JD 草拟简历 CLI（career us-a-resume-draft）──
//
// 用法：
//   node scripts/resume-draft.mjs draft --materials <file> --jd <file> --out-dir <dir> [--name <slug>] [--role <岗位>] [--now <iso>] [--json]
//
// 规则全在 lib/resume-draft.js（纯函数）：只用已确认素材、按 JD 关键词重排、每段挂素材 id、
// 对不上的 JD 关键词列「待补充清单」。本脚本只做参数解析、读写文件与「独立文件不覆盖旧版」的落盘：
// 输出文件名 resume-<slug>.md；若已存在则依次尝试 resume-<slug>-v2.md、-v3.md…，
// 以 O_EXCL（flag: "wx"）原子占位，绝不覆盖旧版。
//
// --materials 素材库 JSON：{ materials: [...] } 或数组；每项须 id，只有 confirmed:true（或
//             status:"confirmed"）且未删除的素材会被使用。
// --jd        目标 JD：纯文本或 JSON { title, company, text, keywords?, city? }。
// --out-dir   输出目录（默认 JOBSEEKER_RESUME_DIR 或 ~/job）。
// 退出码：0 = 已生成；1 = 校验/业务错误；2 = 用法或 IO 错误。
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { ResumeDraftError, buildResumeDraft, normalizeJd } from "../lib/resume-draft.js";

const USAGE = `用法: node scripts/resume-draft.mjs draft --materials <file> --jd <file> --out-dir <dir> [--name <slug>] [--role <岗位>] [--now <iso>] [--json]
选项:
  --materials  素材库 JSON 文件（{ materials: [...] } 或数组；只用已确认且未删除的素材）
  --jd         目标 JD 文件（纯文本，或 JSON { title, company, text, keywords? }）
  --out-dir    输出目录（默认 JOBSEEKER_RESUME_DIR 或 ~/job）
  --name       输出文件名 slug（默认取 JD 岗位/标题；文件名 resume-<slug>.md）
  --role       目标岗位（覆盖 JD 的 role/title，写进「求职意向」）
  --now        生成时间（ISO，写进文首与 JSON）
  --json       输出结构化 JSON
退出码: 0 = 已生成；1 = 校验/业务错误；2 = 用法或 IO 错误
`;

class UsageError extends Error {
  constructor(message, code = "USAGE") {
    super(message);
    this.code = code;
  }
}

function parseArgs(argv) {
  const args = {
    command: null,
    materials: null,
    jd: null,
    outDir: null,
    name: null,
    role: null,
    now: null,
    json: false,
    help: false,
  };
  const valueFlags = new Map([
    ["--materials", "materials"],
    ["--jd", "jd"],
    ["--out-dir", "outDir"],
    ["--name", "name"],
    ["--role", "role"],
    ["--now", "now"],
  ]);
  const takeValue = (tok, i) => {
    if (tok.includes("=")) return { value: tok.slice(tok.indexOf("=") + 1), next: i };
    const value = argv[i + 1];
    if (value === undefined || String(value).startsWith("--")) throw new UsageError(`${tok} 缺少值`);
    return { value, next: i + 1 };
  };
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === "-h" || tok === "--help") {
      args.help = true;
      continue;
    }
    if (tok === "--json") {
      args.json = true;
      continue;
    }
    const eq = tok.indexOf("=");
    const name = eq >= 0 ? tok.slice(0, eq) : tok;
    if (valueFlags.has(name)) {
      const key = valueFlags.get(name);
      const { value, next } = takeValue(tok, i);
      i = next;
      args[key] = value;
      continue;
    }
    if (tok.startsWith("--")) throw new UsageError(`未知参数: ${tok}`);
    if (args.command === null) args.command = tok;
    else throw new UsageError(`多余参数: ${tok}`);
  }
  return args;
}

function sha256Hex(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function defaultOutDir() {
  if (process.env.JOBSEEKER_RESUME_DIR) return path.resolve(process.env.JOBSEEKER_RESUME_DIR);
  return path.join(homedir(), "job");
}

export function slugify(value) {
  const slug = String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9\u3400-\u9fff]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return slug || "target";
}

function readTextFile(file, label) {
  try {
    return readFileSync(file, "utf8");
  } catch (err) {
    throw new UsageError(`读不到${label} ${file}：${err?.message ?? err}`, "INPUT_IO");
  }
}

function readMaterials(file) {
  const raw = readTextFile(file, "素材库");
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new UsageError(`素材库不是合法 JSON ${file}：${err?.message ?? err}`, "INPUT_PARSE");
  }
}

function readJd(file) {
  const raw = readTextFile(file, "目标 JD").trim();
  if (!raw) throw new UsageError(`目标 JD 为空：${file}`, "INPUT_INVALID");
  if (raw.startsWith("{") || raw.startsWith("[")) {
    try {
      return JSON.parse(raw);
    } catch (err) {
      throw new UsageError(`目标 JD JSON 解析失败 ${file}：${err?.message ?? err}`, "INPUT_PARSE");
    }
  }
  return raw;
}

/**
 * 把草稿写成独立新文件（绝不覆盖旧版）：先试 resume-<slug>.md，存在则 -v2、-v3…
 * 用 flag "wx" 占位，EEXIST 时继续下一个版本号。
 */
export function writeNewVersion(outDir, slug, markdown, { maxVersions = 999 } = {}) {
  mkdirSync(outDir, { recursive: true });
  const base = `resume-${slug}`;
  for (let version = 1; version <= maxVersions; version += 1) {
    const fileName = version === 1 ? `${base}.md` : `${base}-v${version}.md`;
    const file = path.join(outDir, fileName);
    try {
      writeFileSync(file, markdown, { encoding: "utf8", flag: "wx" });
      return { file, fileName, version };
    } catch (err) {
      if (err?.code === "EEXIST") continue;
      throw new UsageError(`写入失败 ${file}：${err?.message ?? err}`, "WRITE_IO");
    }
  }
  throw new UsageError(`版本号耗尽（${maxVersions}）：${path.join(outDir, base)}-v*.md 都已存在`, "VERSION_EXHAUSTED");
}

function runDraft(args) {
  if (!args.materials || !args.jd) throw new UsageError("draft 需要 --materials <file> --jd <file>");
  const materials = readMaterials(args.materials);
  const jdInput = readJd(args.jd);
  const jd = normalizeJd(jdInput);
  const outDir = path.resolve(args.outDir || defaultOutDir());
  const slug = slugify(args.name || args.role || jd.role || jd.title || "target");

  const draft = buildResumeDraft({
    materials,
    jd,
    now: args.now ?? undefined,
    role: args.role ?? undefined,
  });
  const { file, fileName, version } = writeNewVersion(outDir, slug, draft.markdown);
  const digest = sha256Hex(draft.markdown);

  const report = {
    ok: true,
    command: "draft",
    schema: draft.schema,
    file,
    fileName,
    version,
    sha256: digest,
    bytes: Buffer.byteLength(draft.markdown, "utf8"),
    now: draft.now,
    jd: draft.jd,
    keywords: draft.keywords,
    matchedKeywords: draft.matchedKeywords,
    unmatchedKeywords: draft.unmatchedKeywords,
    pendingSupplement: draft.pendingSupplement,
    materials: draft.materials,
    trace: draft.trace,
  };

  if (args.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    const lines = [
      `resume-draft: 已生成 ${file}（v${version}，${report.bytes} bytes）`,
      `  目标 JD：${draft.jd.company ? `${draft.jd.company} · ` : ""}${draft.jd.role || draft.jd.title || "未命名 JD"}`,
      `  素材：已用 ${draft.materials.used.length} 条；排除未确认 ${draft.materials.counts.unconfirmed} 条 / 已删除 ${draft.materials.counts.deleted} 条`,
      `  JD 关键词：${draft.keywords.length ? draft.keywords.join("、") : "（无）"}`,
      `  待补充清单：${draft.pendingSupplement.length ? draft.pendingSupplement.map((p) => p.keyword).join("、") : "（无）"}`,
    ];
    process.stdout.write(`${lines.join("\n")}\n`);
  }
  return report;
}

function run(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(USAGE);
    return;
  }
  if (args.command === null) throw new UsageError("缺少命令（draft）");
  if (args.command !== "draft") throw new UsageError(`未知命令: ${args.command}`);
  runDraft(args);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    run(process.argv.slice(2));
  } catch (err) {
    const jsonMode = process.argv.includes("--json");
    const usage = err instanceof UsageError;
    process.exitCode = usage ? 2 : 1;
    const code = err?.code ?? (usage ? "USAGE" : err instanceof ResumeDraftError ? "RESUME_DRAFT_ERROR" : "ERROR");
    const message = String(err?.message ?? err);
    if (jsonMode) {
      process.stderr.write(`${JSON.stringify({ ok: false, error: { code, message } })}\n`);
    } else {
      process.stderr.write(`resume-draft: ${message}\n`);
    }
  }
}