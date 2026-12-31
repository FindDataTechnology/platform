#!/usr/bin/env node
// ── recruiter-path: 招聘方选择招聘方式指南 CLI（career us-h-recruiter-choose-path）──
//
// 用法：
//   node scripts/recruiter-path.mjs guide --intent <collect-resumes|verifiable-hiring> [选项]
//
// 选项：
//   --intent <意图>    collect-resumes（只是想把岗位发出去收简历）
//                      verifiable-hiring（要求可核的录用依据）
//   --what <招什么>    要招的岗位/事项（可选，原样回显，不替你编）
//   --habit <习惯方式> 你习惯的招聘方式（可选，原样回显）
//   --out <file>       把 JSON 报告原子写入文件（留证）
//   --json             输出 JSON 报告
//   --help             显示用法
//
// 退出码：0 = 已给出建议；2 = 用法 / 未知意图 / IO 错误。
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import {
  RecruiterPathError,
  formatRecruiterGuideText,
  guideRecruiter,
} from "../lib/recruiter-path-guide.js";

const USAGE = `用法: node scripts/recruiter-path.mjs guide --intent <collect-resumes|verifiable-hiring> [选项]
选项:
  --intent <意图>    collect-resumes（只是想把岗位发出去收简历）
                     verifiable-hiring（要求可核的录用依据）
  --what <招什么>    要招的岗位/事项（可选）
  --habit <习惯方式> 你习惯的招聘方式（可选）
  --out <file>       原子写入 JSON 报告
  --json             输出 JSON 报告
退出码: 0 = 已给出建议；2 = 用法 / 未知意图 / IO 错误
`;

class UsageError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function parseArgs(argv) {
  const flags = {
    command: null,
    intent: null,
    what: null,
    habit: null,
    ask: null,
    out: null,
    json: false,
    help: false,
  };
  const named = ["--intent", "--what", "--habit", "--ask", "--out"];
  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === "-h" || tok === "--help") {
      flags.help = true;
      continue;
    }
    if (tok === "--json") {
      flags.json = true;
      continue;
    }
    const flag = named.find((f) => tok === f || tok.startsWith(`${f}=`));
    if (flag) {
      let value;
      if (tok.includes("=")) {
        value = tok.slice(tok.indexOf("=") + 1);
      } else {
        value = argv[i + 1];
        if (value === undefined || String(value).startsWith("--")) {
          throw new UsageError("USAGE", `${flag} 缺少值`);
        }
        i += 1;
      }
      if (!String(value).trim()) throw new UsageError("USAGE", `${flag} 缺少值`);
      flags[flag.slice(2)] = value;
      continue;
    }
    if (tok.startsWith("--")) throw new UsageError("USAGE", `未知参数: ${tok}`);
    if (flags.command) throw new UsageError("USAGE", `多余参数: ${tok}`);
    flags.command = tok;
  }
  if (flags.help) return flags;
  if (flags.command !== "guide") {
    throw new UsageError("USAGE", `未知子命令: ${flags.command ?? "(空)"}（只支持 guide）`);
  }
  return flags;
}

function writeJsonAtomic(outPath, payload) {
  const resolved = path.resolve(outPath);
  mkdirSync(path.dirname(resolved), { recursive: true });
  const tmp = `${resolved}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  renameSync(tmp, resolved);
  return resolved;
}

function main() {
  let flags;
  try {
    flags = parseArgs(process.argv.slice(2));
  } catch (err) {
    const code = err instanceof UsageError ? err.code : "USAGE";
    process.stderr.write(
      `${JSON.stringify({ ok: false, error: { code, message: err?.message ?? String(err) } })}\n`,
    );
    return 2;
  }
  if (flags.help) {
    process.stdout.write(USAGE);
    return 0;
  }
  try {
    const report = guideRecruiter({
      intent: flags.intent,
      whatToHire: flags.what,
      habit: flags.habit,
      ask: flags.ask,
    });
    if (flags.out) {
      report.out = path.resolve(flags.out);
      writeJsonAtomic(report.out, report);
    }
    if (flags.json) process.stdout.write(`${JSON.stringify(report)}\n`);
    else process.stdout.write(formatRecruiterGuideText(report));
    return 0;
  } catch (err) {
    const body = {
      ok: false,
      error: {
        code: err instanceof RecruiterPathError ? err.code : "RECRUITER_PATH_ERROR",
        message: err?.message ?? String(err),
        ...(Array.isArray(err?.allowed) ? { allowed: err.allowed } : {}),
      },
    };
    process.stderr.write(`${JSON.stringify(body)}\n`);
    return 2;
  }
}

const isMain = (() => {
  try {
    return (
      process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
    );
  } catch {
    return false;
  }
})();

if (isMain) process.exit(main());