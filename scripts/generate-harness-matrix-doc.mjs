#!/usr/bin/env node
// ── Generate docs/ecosystem/harness-compat-matrix.md (matrix D4b) ───────────
//
// The matrix lives in lib/harness-compat.mjs. The document is a RENDER of it —
// never a second copy of the facts. That is the whole point: prose that says
// "qwen writes modelProviders.openai" while the code writes something else is
// worse than no doc at all, and the 13-target surface has exactly that drift
// built in.
//
//   node scripts/generate-harness-matrix-doc.mjs           # rewrite the doc
//   node scripts/generate-harness-matrix-doc.mjs --check   # verify, exit 1 on drift
//   node scripts/generate-harness-matrix-doc.mjs --stdout  # print, write nothing
//
// --check is the CI gate: it fails when the file is missing, or when its bytes
// differ from what the data source renders. `--check` never writes, so a red
// build cannot "fix itself" and hide the drift it was supposed to report.
//
// Why a script mode and not a workflow step in this change: .github/workflows
// is outside this run's file allow-list. The command is the contract; wiring it
// into ci.yml is one line once that file is in scope (tracked in tasks.md 5.2).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { renderMatrixMarkdown, HARNESS_COMPAT_TARGETS, MODEL_KEY_TARGETS } from "../lib/harness-compat.mjs";
import { isEntrypoint } from "./lib/entrypoint.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Where the generated document lives (absolute; also the --check target). */
export const DOC_PATH = path.join(REPO, "docs", "ecosystem", "harness-compat-matrix.md");

/** Current rendered text — the single definition of "what the doc should say". */
export function renderDoc() {
  return renderMatrixMarkdown();
}

/**
 * Compare the file on disk with the render.
 * @returns {{ ok: boolean, reason: "match"|"missing"|"drift", path: string, detail?: string }}
 */
export function checkDoc(docPath = DOC_PATH) {
  const want = renderDoc();
  if (!existsSync(docPath)) return { ok: false, reason: "missing", path: docPath };
  const got = readFileSync(docPath, "utf8");
  if (got === want) return { ok: true, reason: "match", path: docPath };
  const gotLines = got.split("\n");
  const wantLines = want.split("\n");
  const at = wantLines.findIndex((line, i) => gotLines[i] !== line);
  const line = at < 0 ? Math.min(gotLines.length, wantLines.length) + 1 : at + 1;
  return {
    ok: false,
    reason: "drift",
    path: docPath,
    detail: `first difference at line ${line}\n  want: ${JSON.stringify(wantLines[line - 1] ?? "<eof>")}\n  got:  ${JSON.stringify(gotLines[line - 1] ?? "<eof>")}`,
  };
}

function main(argv) {
  const flags = new Set(argv);
  if (flags.has("--help") || flags.has("-h")) {
    console.log("用法：node scripts/generate-harness-matrix-doc.mjs [--check|--stdout]");
    console.log("  （无参数）  重写 docs/ecosystem/harness-compat-matrix.md");
    console.log("  --check    只校验：文档缺失或与 lib/harness-compat.mjs 不一致 → 退出 1");
    console.log("  --stdout   打到 stdout，不落盘");
    return 0;
  }
  if (flags.has("--stdout")) {
    process.stdout.write(renderDoc());
    return 0;
  }
  if (flags.has("--check")) {
    const r = checkDoc();
    if (r.ok) {
      console.log(`✓ 文档与数据源一致：${path.relative(REPO, r.path)}（${HARNESS_COMPAT_TARGETS.length} 目标 / ${MODEL_KEY_TARGETS.length} 写模型键）`);
      return 0;
    }
    if (r.reason === "missing") {
      console.error(`✗ 文档不存在：${path.relative(REPO, r.path)}`);
      console.error("  修：node scripts/generate-harness-matrix-doc.mjs");
      return 1;
    }
    console.error(`✗ 文档与 lib/harness-compat.mjs 不一致（${path.relative(REPO, r.path)}）`);
    if (r.detail) console.error(`  ${r.detail}`);
    console.error("  修：node scripts/generate-harness-matrix-doc.mjs（手改文档会被这条判红）");
    return 1;
  }
  const text = renderDoc();
  mkdirSync(path.dirname(DOC_PATH), { recursive: true });
  writeFileSync(DOC_PATH, text, "utf8");
  console.log(`✓ 已生成 ${path.relative(REPO, DOC_PATH)}（${text.split("\n").length} 行，${HARNESS_COMPAT_TARGETS.length} 目标 / ${MODEL_KEY_TARGETS.length} 写模型键）`);
  return 0;
}

if (isEntrypoint(import.meta.url)) process.exit(main(process.argv.slice(2)));
