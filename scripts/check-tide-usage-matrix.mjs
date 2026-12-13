#!/usr/bin/env node
// Gate: harness-usage matrix coverage + red-line self-test.
// Derives the legal harness set from code (LOCAL_ACP_HARNESSES + CHAT_DEFAULT_HARNESS + acp alias),
// checks matrix coverage, doubao startup window, fable red line, and every SKILL.md reference.
//
// rc=0 all pass · rc=1 a check failed (named) · rc=2 could not derive harness names
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const VERBOSE = process.argv.includes("--verbose");

// ── Extraction: CHAT_DEFAULT_HARNESS from facet.js ─────────────────────────
export function extractChatDefaultHarness(src) {
  const m = src.match(/const\s+CHAT_DEFAULT_HARNESS\s*=\s*"([^"]+)"/);
  return m ? m[1] : null;
}

// ── Extraction: acp fallback alias from facet.js ───────────────────────────
export function extractAcpHarnessFallback(src) {
  const m = src.match(/acpHarnesses\s*=\s*new\s+Set\(\["([^"]+)"/);
  return m ? m[1] : null;
}

// ── Derive harness names ────────────────────────────────────────────────────
export async function deriveHarnessNames(root) {
  const acpPath = path.join(root, "server", "acp-local-harnesses.js");
  const facetPath = path.join(root, "facet", "cli", "facet.js");

  let acpMod;
  try { acpMod = await import(pathToFileURL(acpPath).href); }
  catch (e) { return { error: `cannot import the ACP harness catalog from ${acpPath}: ${e.message}` }; }
  // 2026-12-14: the module derives spawn specs from lib/harness-catalog.json
  // (the hand table is gone — user: 「这应该是 facet 的机制」). The catalog's
  // ACP harness ids are the legal set.
  const acpNames = acpMod.availableLocalHarnesses
    ? acpMod.availableLocalHarnesses()
    : Object.keys(acpMod.LOCAL_ACP_HARNESSES ?? {});

  let facetSrc;
  try { facetSrc = readFileSync(facetPath, "utf8"); }
  catch (e) { return { error: `cannot read ${facetPath}: ${e.message}` }; }
  const chatDefault = extractChatDefaultHarness(facetSrc);
  if (!chatDefault) return { error: `cannot extract CHAT_DEFAULT_HARNESS from ${facetPath}` };
  const acpFallback = extractAcpHarnessFallback(facetSrc);
  if (!acpFallback) return { error: `cannot extract acp alias from ${facetPath}` };

  const names = new Set([chatDefault, acpFallback, ...acpNames]);
  return { names: [...names] };
}

// ── Checks ──────────────────────────────────────────────────────────────────
export function checkMatrixCoverage(matrix, names) {
  const problems = [];
  for (const name of names) {
    const re = new RegExp(`\\|\\s*\`${name}\`\\s*\\|`);
    if (!re.test(matrix)) problems.push(`matrix row missing for "${name}"`);
  }
  return problems;
}

export function checkDoubaoStartupWindow(matrix) {
  return matrix.includes("ACP_STARTUP_TIMEOUT_MS=120000")
    ? [] : ["doubao template missing ACP_STARTUP_TIMEOUT_MS=120000"];
}

export function checkFableRedLine(matrix) {
  return matrix.includes("fable 禁止用于 worker")
    ? [] : ["fable red-line sentence missing"];
}

export function checkSkillReferences(skillsDir) {
  const problems = [];
  for (const skill of ["tide-ask", "tide-dispatch", "tide-harness-usage", "tide-merge", "tide-onboard", "tide-pack-change", "tide-status"]) {
    const file = path.join(skillsDir, skill, "SKILL.md");
    let content;
    try { content = readFileSync(file, "utf8"); }
    catch { problems.push(`${skill}: SKILL.md not found`); continue; }
    if (!content.includes("harness-matrix.md")) problems.push(`${skill}: missing harness-matrix.md reference`);
  }
  return problems;
}

export function checkUsageInternals(root) {
  const file = path.join(root, "packs", "tide-guide", "skills", "tide-harness-usage", "references", "usage-internals.md");
  let content;
  try { content = readFileSync(file, "utf8"); }
  catch { return ["usage-internals.md not found"]; }
  const terms = ["退出码", "--fleet", "--repos", "--pack", "--dry-run", "--harness"];
  const missing = terms.filter(t => !content.includes(t));
  return missing.length ? [`usage-internals.md missing terms: ${missing.join(", ")}`] : [];
}

// ── Main check ──────────────────────────────────────────────────────────────
async function checkRoot(root) {
  const derived = await deriveHarnessNames(root);
  if (derived.error) { console.error(derived.error); return 2; }
  const names = derived.names;

  const matrixPath = path.join(root, "packs", "tide-guide", "skills", "tide-dispatch", "references", "harness-matrix.md");
  let matrix;
  try { matrix = readFileSync(matrixPath, "utf8"); }
  catch { console.error(`cannot read matrix: ${matrixPath}`); return 2; }

  const skillsDir = path.join(root, "packs", "tide-guide", "skills");

  let rc = 0;
  const allProblems = [];

  for (const name of names) {
    const re = new RegExp(`\\|\\s*\`${name}\`\\s*\\|`);
    const ok = re.test(matrix);
    console.log(`${ok ? "ok  " : "FAIL"} matrix row for "${name}"`);
    if (!ok) { rc = 1; allProblems.push(`matrix row missing for "${name}"`); }
  }
  console.log(`[derived] ${names.join(", ")} (from LOCAL_ACP_HARNESSES + CHAT_DEFAULT_HARNESS + acp alias)`);

  const dwProblems = checkDoubaoStartupWindow(matrix);
  if (dwProblems.length) { rc = 1; allProblems.push(...dwProblems); console.log(`FAIL ${dwProblems[0]}`); }
  else console.log(`ok   doubao template has ACP_STARTUP_TIMEOUT_MS=120000`);

  const flProblems = checkFableRedLine(matrix);
  if (flProblems.length) { rc = 1; allProblems.push(...flProblems); console.log(`FAIL ${flProblems[0]}`); }
  else console.log(`ok   fable red line present`);

  const srProblems = checkSkillReferences(skillsDir);
  for (const p of srProblems) { rc = 1; allProblems.push(p); console.log(`FAIL ${p}`); }
  if (!srProblems.length) console.log(`ok   all 7 skills reference harness-matrix.md`);

  const uiProblems = checkUsageInternals(root);
  for (const p of uiProblems) { rc = 1; allProblems.push(p); console.log(`FAIL ${p}`); }
  if (!uiProblems.length) console.log(`ok   usage-internals.md has all 6 required terms`);

  if (rc > 0) console.error(`\n[gate] rc=1: ${allProblems.length} problem(s)`);
  else console.log(`\n[gate] rc=0: all checks passed`);
  return rc;
}

// ── Self-test ───────────────────────────────────────────────────────────────
function makeSkillsDir(withStatusPointer = true) {
  const d = mkdtempSync(path.join(tmpdir(), "tide-skills-"));
  const skills = ["tide-ask", "tide-dispatch", "tide-harness-usage", "tide-merge", "tide-onboard", "tide-pack-change", "tide-status"];
  for (const s of skills) {
    mkdirSync(path.join(d, s));
    let content = `# ${s}\n内部判定见 references/xxx.md。harness 选择与陷阱见同包 tide-dispatch 的 harness-matrix.md（agent 用）。\n`;
    if (s === "tide-status" && !withStatusPointer) {
      content = content.replace("harness-matrix.md", "harness-matrix-xxx.md");
    }
    writeFileSync(path.join(d, s, "SKILL.md"), content);
  }
  return d;
}

function makeFixture(matrixContent, facetContent, acpContent) {
  const d = mkdtempSync(path.join(tmpdir(), "tide-fixture-"));
  writeFileSync(path.join(d, "facet.js"), facetContent);
  writeFileSync(path.join(d, "acp.js"), acpContent);
  const matrixDir = path.join(d, "matrix");
  mkdirSync(matrixDir);
  writeFileSync(path.join(matrixDir, "harness-matrix.md"), matrixContent);
  return d;
}

export function extractNamesFromFixture(facet, acp) {
  const chatDefault = extractChatDefaultHarness(facet);
  if (!chatDefault) return null;
  const acpFallback = extractAcpHarnessFallback(facet);
  if (!acpFallback) return null;
  // Extract top-level keys of LOCAL_ACP_HARNESSES = Object.freeze({...})
  const startIdx = acp.indexOf("LOCAL_ACP_HARNESSES");
  if (startIdx < 0) return null;
  const openBrace = acp.indexOf("{", startIdx);
  if (openBrace < 0) return null;
  let depth = 0;
  let closeBrace = -1;
  for (let i = openBrace; i < acp.length; i++) {
    if (acp[i] === "{") depth++;
    else if (acp[i] === "}") { depth--; if (depth === 0) { closeBrace = i; break; } }
  }
  if (closeBrace < 0) return null;
  const body = acp.slice(openBrace + 1, closeBrace);
  const acpKeys = [...body.matchAll(/^\s*(\w+)\s*:/gm)].map((m) => m[1]);
  return [...new Set([chatDefault, acpFallback, ...acpKeys])];
}

function runGateOnFixture(fixtureDir, skillsDir) {
  const facet = readFileSync(path.join(fixtureDir, "facet.js"), "utf8");
  const acp = readFileSync(path.join(fixtureDir, "acp.js"), "utf8");
  const matrix = readFileSync(path.join(fixtureDir, "matrix", "harness-matrix.md"), "utf8");
  const names = extractNamesFromFixture(facet, acp);
  if (!names) return { rc: 2 };
  // Same judge as the real tree — no parallel copy of the rules.
  const problems = [
    ...checkMatrixCoverage(matrix, names),
    ...checkDoubaoStartupWindow(matrix),
    ...checkFableRedLine(matrix),
    ...checkSkillReferences(skillsDir),
  ];
  return { rc: problems.length ? 1 : 0 };
}

async function selfTest() {
  const matrixBase = `# harness 与模型：实测矩阵（agent 用）
## 一、facet chat --harness 的合法值

| 名 | 实质 | 凭证来源 |
|---|---|---|
| \`dsh\` | 内建会话线 | facet provider |
| \`acp\` | 别名 | 同 claude |
| \`claude\` | claude agent | claude settings |
| \`doubao\` | doubao acp serve | 豆包登录 |

## 三、豆包模板
ACP_STARTUP_TIMEOUT_MS=120000 facet chat --harness doubao ...

## 六、模型红线
- **fable 禁止用于 worker 回合**：其他会话已把它用满。
`;

  const facetJs = `const CHAT_DEFAULT_HARNESS = "dsh";\nlet acpHarnesses = new Set(["acp", "claude"]);\nacpHarnesses = new Set(["acp", ...Object.keys(LOCAL_ACP_HARNESSES)]);\n`;
  const acpLocal = `export const LOCAL_ACP_HARNESSES = Object.freeze({\n  doubao: {},\n  claude: {},\n});\n`;

  let bad = 0;
  const skillsWithPtr = makeSkillsDir(true);
  const skillsNoPtr = makeSkillsDir(false);

  const cases = [
    ["baseline-green", matrixBase, facetJs, acpLocal, skillsWithPtr, 0],
    ["delete-doubao-row", matrixBase.replace("| `doubao` | doubao acp serve | 豆包登录 |", ""), facetJs, acpLocal, skillsWithPtr, 1],
    ["delete-startup-window", matrixBase.replace("ACP_STARTUP_TIMEOUT_MS=120000 facet chat", "facet chat"), facetJs, acpLocal, skillsWithPtr, 1],
    ["delete-fable-red-line", matrixBase.replace("fable 禁止用于 worker 回合", ""), facetJs, acpLocal, skillsWithPtr, 1],
    ["delete-skill-pointer", matrixBase, facetJs, acpLocal, skillsNoPtr, 1],
    ["inject-third-acp-harness", matrixBase, facetJs, `export const LOCAL_ACP_HARNESSES = Object.freeze({\n  doubao: {},\n  claude: {},\n  kimi: {},\n});\n`, skillsWithPtr, 1],
  ];

  for (const [name, matrixContent, facetContent, acpContent, skillsDir, want] of cases) {
    const fixture = makeFixture(matrixContent, facetContent, acpContent);
    const r = runGateOnFixture(fixture, skillsDir);
    const ok = r.rc === want;
    if (!ok) bad++;
    console.log(`${ok ? "ok  " : "FAIL"} self-test ${name}: rc=${r.rc} (want ${want})`);
  }

  // baseline run against real tree
  const real = await checkRoot(ROOT);
  if (bad || real !== 0) {
    console.error(`\nself-test failed (fixtures=${bad}, real-tree rc=${real})`);
    return 1;
  }
  console.log("\nself-test passed (6 fixtures + real tree)");
  return 0;
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  if (process.argv.includes("--self-test")) selfTest().then((rc) => process.exit(rc));
  else checkRoot(ROOT).then((rc) => process.exit(rc));
}