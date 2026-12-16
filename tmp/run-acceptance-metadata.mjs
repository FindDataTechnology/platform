// Reviewer acceptance: drive the REAL gate probe (buildOpenSpecProbe → real
// `openspec validate --strict --json`) over the four spec Scenarios' fixtures.
import { buildOpenSpecProbe } from "./tide-verify-metadata.XD8N0p/server/tide-gate-probes.js";

const TMP = new URL(".", import.meta.url).pathname;
const ARCHIVE = `${TMP}tide-verify-metadata.XD8N0p`;

const fixtures = buildOpenSpecProbe({ root: ARCHIVE });
const realTree = buildOpenSpecProbe({ root: ARCHIVE });

const cases = [
  ["S1 s1-missing-schema", fixtures, "s1-missing-schema",
    (v) => v.status === "fail" && v.reason === "缺少或无效的元数据字段：schema — 请在 .openspec.yaml 中补全后重试"],
  ["S2 s2-missing-created", fixtures, "s2-missing-created",
    (v) => v.status === "fail" && /No deltas found/i.test(String(v.reason ?? "")) && !/元数据/.test(String(v.reason ?? ""))],
  ["S3 s3-bad-created", fixtures, "s3-bad-created",
    (v) => v.status === "fail" && v.reason === "缺少或无效的元数据字段：created (YYYY-MM-DD 格式) — 请在 .openspec.yaml 中补全后重试"],
  ["S4 s4-valid-metadata", fixtures, "s4-valid-metadata",
    (v) => v.status === "pass"],
  // S4 through the real change itself (real metadata + real delta in the delivered tree)
  ["S4 real change openspec-change-metadata", realTree, "openspec-change-metadata",
    (v) => v.status === "pass"],
];

let failed = 0;
for (const [name, probe, changeId, ok] of cases) {
  const v = await probe({ changeId });
  const pass = ok(v);
  if (!pass) failed++;
  console.log(`${pass ? "PASS" : "FAIL"} ${name} → ${JSON.stringify(v)}`);
}
console.log(failed === 0 ? "ALL SCENARIOS PASS" : `${failed} SCENARIO(S) FAIL`);
process.exit(failed === 0 ? 0 : 1);