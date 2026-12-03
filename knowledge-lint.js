// Thin host wrapper — implementation lives in fd-knowledge.
import fs from "node:fs";
import path from "node:path";
import "./knowledge-package.js";
import { lintBundle, formatReport } from "@finddatatechnology/fd-knowledge/core/knowledge-lint.js";

export * from "@finddatatechnology/fd-knowledge/core/knowledge-lint.js";

// Host CLI entry (`npm run knowledge:lint [dir]`).
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  const args = process.argv.slice(2);
  const maxIdx = args.indexOf("--max-warnings");
  const maxWarnings = maxIdx >= 0 ? Number(args[maxIdx + 1]) : Infinity;
  const json = args.includes("--json");
  const dir = args.find((a, i) => !a.startsWith("--") && (maxIdx < 0 || i !== maxIdx + 1)) ||
    process.env.KNOWLEDGE_DIR ||
    path.join(process.env.PLATFORM_DATA_DIR || ".", "knowledge");
  const result = lintBundle(dir);
  if (json) console.log(JSON.stringify(result, null, 2));
  else console.log(formatReport(result));
  process.exit(result.errorCount > 0 || result.warningCount > maxWarnings ? 1 : 0);
}
