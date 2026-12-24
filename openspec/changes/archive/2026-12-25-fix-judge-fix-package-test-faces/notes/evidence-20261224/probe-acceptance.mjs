// Verifier acceptance probe (real code path, real CI log of run 49508400227).
// Usage: node openspec/changes/fix-judge-fix-package-test-faces/notes/evidence-20261224/probe-acceptance.mjs [logPath]
import fs from "node:fs";
import {
  failingFilesFromLog,
  judgeFixFaces,
  planJudgeFixes,
  renderJudgeFixFiles,
} from "../../../../../scripts/lib/judge-fix.mjs";
import { fileInWhitelist } from "../../../../../server/tide-convergence.js";

const logPath = process.argv[2] ?? "/tmp/judge-fix-real-log-49508400227.txt";
const log = fs.readFileSync(logPath, "utf8");
const lines = log.split("\n");
const authoritative = lines
  .filter((l) => /· (?:FAIL|TIMEOUT) /.test(l))
  .map((l) => l.replace(/^.*· (?:FAIL|TIMEOUT) /, "").trim())
  .sort();
const COARSE = [".github/workflows/", "e2e/", "scripts/", "test/"];

const files = failingFilesFromLog(log);
const [fix] = planJudgeFixes(
  [{ workflow: "CI", path: ".github/workflows/ci.yml", runId: "49508400227", jobs: ["unit (shard 5/8)"], failingFiles: files }],
  { date: "20261215" },
);
const faces = judgeFixFaces(fix);
const rendered = renderJudgeFixFiles(fix, { snapshotSha: "abc123" });
const filesLine = rendered["tasks.yaml"].split("\n").find((l) => l.trim().startsWith("files:")) ?? "";

const checks = [];
const ok = (name, cond, detail) => checks.push({ name, pass: !!cond, detail });
ok("1.1 real-log failingFilesFromLog == authoritative · FAIL summary set",
  JSON.stringify(files) === JSON.stringify(authoritative), { files, authoritative });
ok("1.1 derived faces include fd-payments/test/",
  faces.includes("fd-payments/test/"), { faces });
ok("1.3 fileInWhitelist(fd-payments/test/credential-boundary.test.mjs, faces) === true",
  fileInWhitelist("fd-payments/test/credential-boundary.test.mjs", faces) === true, {});
ok("1.3 red control: same file vs four coarse faces === false",
  fileInWhitelist("fd-payments/test/credential-boundary.test.mjs", COARSE) === false, {});
ok("1.3 faces only widen: gateway/facet-proxy.test.mjs still refused",
  fileInWhitelist("gateway/facet-proxy.test.mjs", faces) === false, {});
const fallbackFix = planJudgeFixes(
  [{ workflow: "CI", path: ".github/workflows/ci.yml", runId: "1", jobs: [], logText: "no path here\n✖ failing tests:" }],
  { date: "20261215" },
)[0];
const fallbackFaces = judgeFixFaces(fallbackFix);
ok("1.2 fallback: empty failingFiles + exactly 4 coarse faces (no empty face)",
  fallbackFix.failingFiles.length === 0 &&
    JSON.stringify(fallbackFaces) === JSON.stringify([...COARSE].sort()) &&
    !fallbackFaces.includes(""), { fallbackFaces });
ok("1.1 rendered tasks.yaml files: line carries derived package face",
  filesLine.includes('"fd-payments/test/"') && filesLine.includes('"fd-payments/test/credential-boundary.test.mjs"'),
  { filesLine });

for (const c of checks) console.log(`${c.pass ? "PASS" : "FAIL"} ${c.name}${c.pass ? "" : " :: " + JSON.stringify(c.detail)}`);
const failed = checks.filter((c) => !c.pass).length;
console.log(`PROBE: ${checks.length - failed} pass / ${failed} fail (log=${logPath}, ${log.length} bytes)`);
console.log(`faces: ${JSON.stringify(faces)}`);
console.log(`filesLine: ${filesLine.trim()}`);
process.exit(failed ? 1 : 0);
