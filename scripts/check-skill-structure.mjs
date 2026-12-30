#!/usr/bin/env node
// Gate: tide/facet SKILL.md 的七条结构骨架 —— 「openspec 级 skill」的可执行判据。
//
// 七条规则（每条固定 code，判不过逐条点名）：
//   ENTRY_SELFCHECK    环境自检段（第 0 步 / 入口自检 / project check）+ 至少一条只读探测命令
//   INPUT_CONTRACT     输入契约：参数缺省怎么推断 + 歧义时怎么办
//   HANDLE_STATES      ≥2 个 state → 动作分支（`- **If X:**` / `- If X:` / `- 若X：`），且至少一条分支的动作部分落到可执行动作（反引号命令 / exit N / 大写错误码 / 裸 CLI）——纯散文不算，失败散文不算
//   OUTPUT_CONTRACT    完成后向用户报告什么（显式输出块，或收尾验证回环：重跑指令 + 确认状态变化）
//   GUARDRAILS         不做清单节（guardrails / 纪律 / 红线 / 禁止）
//   ENTRY_TYPES        入口分型：模糊进入 vs 明确点名
//   REFERENCE_DANGLING 正文提到的 references/<x>.md 必须相对技能目录（或仓库根）真实存在
//
// 退出码三态：0 = 全绿或仅白名单内债 · 1 = 白名单外结构违规 / ratchet 破线 · 2 = 判不出（无 pack / 无 SKILL.md / 参数坏）
//
// Ratchet：scripts/skill-structure-baseline.json 记录存量债（file → codes）。闸对白名单内条目只报告不计红；
// 白名单 MUST 与当期真实红**完全相等**（不虚报不掩盖）：白名单外的红 → UNLISTED_DEBT；白名单里已不存在的
// 红 → BASELINE_STALE；条目数/代码数超过 genesis 上限 → BASELINE_GREW。只减不增。
//
// 用法：
//   node scripts/check-skill-structure.mjs --pack packs/tide-guide [--pack packs/facet-guide] [--strict] [--json]
//   node scripts/check-skill-structure.mjs --only tide-status
//   node scripts/check-skill-structure.mjs --reference-dir ~/.claude/skills --reference-match openspec-
import { readFileSync, existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, "..");
export const DEFAULT_BASELINE = path.join(HERE, "skill-structure-baseline.json");

// `--only <skill>` 不配 `--pack` 时的默认判域：本闸声明的两个 guide pack。
// 为什么要有默认值：proposal「闸接入」节承诺 1.2/1.3 的验收就是
// `node scripts/check-skill-structure.mjs --only <skill>`（不带 --pack）；
// 只认显式 --pack 会让那个被承诺的调用形态 rc=2（判不出），验收命令写对了却不成立。
export const DEFAULT_PACKS = Object.freeze(["packs/tide-guide", "packs/facet-guide"]);

export const CODES = Object.freeze([
  "ENTRY_SELFCHECK",
  "INPUT_CONTRACT",
  "HANDLE_STATES",
  "OUTPUT_CONTRACT",
  "GUARDRAILS",
  "ENTRY_TYPES",
  "REFERENCE_DANGLING",
]);

export const CODE_HINTS = Object.freeze({
  ENTRY_SELFCHECK: "缺环境自检：开头写「第 0 步：入口自检」类只读探测（含 root:null 是合法回答）",
  INPUT_CONTRACT: "缺输入契约：参数缺省怎么推断、歧义/多个候选时必须提示",
  HANDLE_STATES: "缺状态分支：≥2 个 state → 动作对（- **If blocked:** …），失败散文不算",
  HANDLE_STATES_PROSE: "状态分支全是散文：至少一条分支的「动作」部分要落到可执行动作（反引号命令 / exit N / 大写错误码）",
  OUTPUT_CONTRACT: "缺成功输出契约：完成后向用户报什么（或用「重跑指令 + 确认状态变化」收尾闭环）",
  GUARDRAILS: "缺 guardrails 节：明确的不做清单（纪律 / 红线 / 禁止 / Don't）",
  ENTRY_TYPES: "缺入口分型：模糊进入 vs 明确点名，两条路径各自怎么走",
  REFERENCE_DANGLING: "引用悬空：正文提到的 references/<x>.md 必须相对技能目录（或仓库根）真实存在",
});

// ── 文本判定用的模式（全部以真实技能校准，见 openspec/changes/equip-skill-structure-gate/notes）──
const RE = Object.freeze({
  selfcheckAnchor: /第\s*0\s*步|入口自检|环境自检|先自检|先体检|project\s+check|check\s+for\s+context|preflight/i,
  probe: /(openspec\s+(list|context|status|show|validate)|tide\s+(status|list|show|dispatch|admit)|facet\s+(doctor|tide|chat|harness|key|provider)|command\s+-v|which\s+[A-Za-z0-9_.\-/]+|--version)/,
  inputAnchor: /^\s*(?:#{1,6}\s+|\*\*|>\s*)?\s*(input|输入|参数|调用形式)\b/i,
  defaultHint: /(if\s+omitted|omitted|missing|if\s+no\b|not\s+provided|缺省|省略|未提供|可选|optional|infer|推断|default)/i,
  // 「prompt / 确认 / 多个」单独出现太常见（`--prompt` 是 flag 名、确认是日常词），只认真正在说歧义的词。
  ambiguityHint: /(ambiguous|ambiguity|歧义|vague|模糊|多个候选|ask\s+the\s+user|ask\s+them|询问用户|澄清)/i,
  branchBullet: /^\s*[-*]\s+(?:\*\*)?(if|when|若|如果|当)\b/i,
  outputAnchor: /(output|输出|报告|收尾|ending|summary|总结|交付)/i,
  outputAnchorExclude: /(真实输出|本机实测|实测输出|示例|样例|example|sample)/i,
  outputDirective: /(after\s+(completing|finishing|all)|when\s+(done|complete|finished)|完成后|做完|结束时|summari[sz]e|report|报告|向用户|tell\s+the\s+user|show\s+the\s+user|列出|汇总)/i,
  outputOn: /(output\s+on\s+(success|completion)|输出契约|完成后报告)/i,
  verifyLoop: /(rerun|re-run|重跑|再跑)/i,
  verifyJudge: /(confirm|verify|确认|核实|检查)/i,
  guardrailsAnchor: /(guardrails?|纪律|红线|硬约束|禁止|不许|不做清单|don'?t\b)/i,
  vagueEntry: /(vague|模糊|不明确|没说清|auto[- ]?select(ed)?|没点名|judged\s+yourself)/i,
  explicitEntry: /(explicit|明确|点名|显式|named\s+(the|this)\s+(skill|workflow)|user\s+named|specific\s+request)/i,
  // 分支「动作」部分的可执行信号：反引号命令/代码、exit N、大写常量/错误码、裸 CLI 调用。
  branchExec: [/`[^`]+`/, /\bexit\s+\d/, /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/, /(?:^|[\s（(])(?:tide|facet|npx|git|npm|node|openspec|doubao|command)\s+\S/],
  // 正文里提到的 references/<x>.md（含 ../<skill>/references/<x>.md 形态）。
  referenceMention: /(?:\.\.\/)?[A-Za-z0-9_.\-/]*references\/[A-Za-z0-9_.\-]+\.md/g,
});

// ── 行/节解析 ───────────────────────────────────────────────────────────────
export function splitLines(markdown) {
  return markdown.replace(/\r\n/g, "\n").split("\n");
}

export function headingLevel(line) {
  const m = line.match(/^(#{1,6})\s+\S/);
  return m ? m[1].length : 0;
}

export function isAnchorLine(line) {
  if (headingLevel(line)) return true;
  return /^\s*\*\*[^*]{2,80}\*\*\s*[:：]?\s*$/.test(line);
}

function stripMd(line) {
  return line.replace(/^#{1,6}\s*/, "").replace(/\*\*/g, "").trim();
}

/** 取锚点之后的一段（标题按层级止于同级/更高级；粗体引导行止于下一个标题或粗体行）。 */
export function windowAfter(lines, index, { maxLines = 25 } = {}) {
  const baseLevel = headingLevel(lines[index]);
  const out = [];
  for (let i = index + 1; i < lines.length && out.length < maxLines; i += 1) {
    const level = headingLevel(lines[i]);
    if (baseLevel) {
      if (level && level <= baseLevel) break;
    } else if (level || isAnchorLine(lines[i])) {
      break;
    }
    out.push(lines[i]);
  }
  return out;
}

function ok() {
  return { pass: true };
}
function bad(reason) {
  return { pass: false, reason };
}

// ── 七条规则（纯函数：markdown 行 → 判定）────────────────────────────────────
export function checkEntrySelfcheck(lines) {
  for (let i = 0; i < lines.length; i += 1) {
    if (!RE.selfcheckAnchor.test(lines[i])) continue;
    const probeWindow = [lines[i], ...windowAfter(lines, i, { maxLines: 30 })];
    if (probeWindow.some((line) => RE.probe.test(line))) return ok();
  }
  // 校准第 2 条：没有「第 0 步」字样时，前 20 行内的只读探测命令也算（facet 用 `facet doctor` 形态）。
  if (lines.slice(0, 20).some((line) => RE.probe.test(line))) return ok();
  return bad(CODE_HINTS.ENTRY_SELFCHECK);
}

export function checkInputContract(lines) {
  for (let i = 0; i < lines.length; i += 1) {
    if (!RE.inputAnchor.test(lines[i])) continue;
    const window = [lines[i], ...windowAfter(lines, i, { maxLines: 22 })].join("\n");
    if (RE.defaultHint.test(window) && RE.ambiguityHint.test(window)) return ok();
  }
  // 无显式 Input 段时，允许一整段同时写明缺省与歧义（±3 行窗口）。
  for (let i = 0; i < lines.length; i += 1) {
    const window = lines.slice(Math.max(0, i - 1), i + 3).join("\n");
    if (RE.defaultHint.test(window) && RE.ambiguityHint.test(window)) return ok();
  }
  return bad(CODE_HINTS.INPUT_CONTRACT);
}

export function countStateBranches(lines) {
  return lines.filter((line) => RE.branchBullet.test(line)).length;
}

/** 分支行「动作」部分：`- **If X:** 动作` 取粗体之后的正文；`- If X: 动作` 取冒号后的正文。 */
export function branchAction(line) {
  const bold = line.match(/^\s*[-*]\s+\*\*(.+?)\*\*\s*[:：]?\s*(.*)$/);
  if (bold) return bold[2];
  const plain = line.match(/^\s*[-*]\s+(?:\*\*)?(?:if|when|若|如果|当)[^:：]*[:：]\s*(.*)$/i);
  return plain ? plain[1] : "";
}

/** 至少一条状态分支落到可执行动作（反引号命令 / exit N / 大写错误码 / 裸 CLI）——散文不算。 */
export function countExecutableBranches(lines) {
  return lines.filter((line) => RE.branchBullet.test(line)).filter(branchIsExecutable).length;
}

function branchIsExecutable(line) {
  const action = branchAction(line);
  if (RE.branchExec.some((pattern) => pattern.test(action))) return true;
  // 条件本身是可执行读数（`If exit 0` / `If admit exit 2`）也算：分支给的是按读数分流的具体判据。
  return /\bexit\s+\d\b/.test(line);
}

export function checkHandleStates(lines) {
  const branches = countStateBranches(lines);
  if (branches < 2) return bad(`${CODE_HINTS.HANDLE_STATES}（当期 ${branches} 条）`);
  const executable = countExecutableBranches(lines);
  if (executable < 1) return bad(`${CODE_HINTS.HANDLE_STATES_PROSE}（${branches} 条分支，0 条可执行）`);
  return ok();
}

/** 正文提到的 references/<x>.md 逐个解析：相对技能目录或仓库根存在才算数。无 ctx 时判不出，不报红。 */
export function danglingReferences(lines, ctx = {}) {
  const skillDir = ctx.skillDir;
  if (!skillDir) return [];
  const mentions = [];
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    for (const m of line.matchAll(RE.referenceMention)) mentions.push(m[0]);
  }
  const dangling = [];
  for (const mention of new Set(mentions)) {
    const fromSkill = path.resolve(skillDir, mention);
    const fromRepo = path.resolve(ctx.repoRoot ?? REPO_ROOT, mention);
    if (!existsSync(fromSkill) && !existsSync(fromRepo)) dangling.push(mention);
  }
  return dangling;
}

export function checkReferenceDangling(lines, ctx) {
  const dangling = danglingReferences(lines, ctx);
  if (dangling.length) return bad(`${CODE_HINTS.REFERENCE_DANGLING}（${dangling.join("、")}）`);
  return ok();
}

export function checkOutputContract(lines) {
  for (let i = 0; i < lines.length; i += 1) {
    if (!isAnchorLine(lines[i])) continue;
    const title = stripMd(lines[i]);
    if (!RE.outputAnchor.test(title)) continue;
    if (RE.outputAnchorExclude.test(title)) continue;
    const body = windowAfter(lines, i, { maxLines: 25 });
    const hasDirective = RE.outputOn.test(title) || body.some((line) => RE.outputDirective.test(line));
    const bulletCount = body.filter((line) => /^\s*[-*]\s+\S/.test(line)).length;
    const hasTemplate = body.some((line) => /^\s*```/.test(line)) || bulletCount >= 2;
    if (hasDirective && hasTemplate) return ok();
  }
  // 收尾验证回环：每步做完重跑指令并确认状态变化（openspec apply 的隐含输出契约形态）。
  for (let i = 0; i < lines.length; i += 1) {
    if (!RE.verifyLoop.test(lines[i])) continue;
    const window = lines.slice(i, i + 4).join("\n");
    if (RE.verifyJudge.test(window) && /(progress|状态|state|变化|done|完成)/i.test(window)) return ok();
  }
  return bad(CODE_HINTS.OUTPUT_CONTRACT);
}

export function checkGuardrails(lines) {
  for (let i = 0; i < lines.length; i += 1) {
    if (!isAnchorLine(lines[i])) continue;
    if (!RE.guardrailsAnchor.test(stripMd(lines[i]))) continue;
    const body = windowAfter(lines, i, { maxLines: 30 });
    if (body.some((line) => /^\s*[-*]\s+\S/.test(line))) return ok();
  }
  return bad(CODE_HINTS.GUARDRAILS);
}

export function checkEntryTypes(lines) {
  for (let i = 0; i < lines.length; i += 1) {
    const window = lines.slice(i, i + 40).join("\n");
    if (RE.vagueEntry.test(window) && RE.explicitEntry.test(window)) return ok();
  }
  return bad(CODE_HINTS.ENTRY_TYPES);
}

const RULES = Object.freeze({
  ENTRY_SELFCHECK: checkEntrySelfcheck,
  INPUT_CONTRACT: checkInputContract,
  HANDLE_STATES: checkHandleStates,
  OUTPUT_CONTRACT: checkOutputContract,
  GUARDRAILS: checkGuardrails,
  ENTRY_TYPES: checkEntryTypes,
  REFERENCE_DANGLING: checkReferenceDangling,
});

/** 判一份 SKILL.md 的骨架。ctx 可带 { skillDir, repoRoot } 供 REFERENCE_DANGLING 解析；无 ctx 时该条不判红。 */
export function judgeSkillStructure(markdown, ctx = {}) {
  const lines = splitLines(markdown);
  const codes = [];
  const reasons = {};
  for (const code of CODES) {
    const verdict = RULES[code](lines, ctx);
    if (!verdict.pass) {
      codes.push(code);
      reasons[code] = verdict.reason;
    }
  }
  return { codes, reasons };
}

// ── 文件发现 ────────────────────────────────────────────────────────────────
function walkSkillFiles(dir, depth = 0) {
  if (depth > 4) return [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const found = [];
  for (const entry of entries) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const full = path.join(dir, entry.name);
    let isDir = entry.isDirectory();
    let isFile = entry.isFile();
    if (entry.isSymbolicLink()) {
      try {
        const stat = statSync(full);
        isDir = stat.isDirectory();
        isFile = stat.isFile();
      } catch {
        continue;
      }
    }
    if (isDir) {
      found.push(...walkSkillFiles(full, depth + 1));
    } else if (isFile && entry.name === "SKILL.md" && depth > 0) {
      found.push(full);
    }
  }
  return found;
}

export function findSkillFiles(target) {
  if (!existsSync(target)) return { error: `not found: ${target}` };
  const stat = statSync(target);
  if (stat.isFile()) return { files: path.basename(target) === "SKILL.md" ? [target] : [] };
  const skillsDir = path.join(target, "skills");
  const base = existsSync(skillsDir) && statSync(skillsDir).isDirectory() ? skillsDir : target;
  const files = walkSkillFiles(base).sort();
  if (!files.length) return { error: `no SKILL.md under ${target}` };
  return { files };
}

export function readSkillName(file) {
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return { name: path.basename(path.dirname(file)), text: "" };
  }
  const frontmatter = text.match(/^---\n([\s\S]*?)\n---/);
  const nameLine = frontmatter && frontmatter[1].match(/^name:\s*(\S+)\s*$/m);
  return { name: nameLine ? nameLine[1] : path.basename(path.dirname(file)), text };
}

export function toRepoPath(file) {
  const rel = path.relative(REPO_ROOT, file);
  return rel.startsWith("..") ? file : rel.split(path.sep).join("/");
}

// ── Ratchet 白名单 ──────────────────────────────────────────────────────────
export function loadBaseline(file) {
  if (!existsSync(file)) return { exists: false, file, entries: {}, maxEntries: null, maxCodes: null };
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    return { error: `baseline is not valid JSON (${file}): ${error.message}` };
  }
  const entries = parsed.entries && typeof parsed.entries === "object" ? parsed.entries : null;
  if (!entries) return { error: `baseline has no "entries" map (${file})` };
  const maxEntries = Number.isInteger(parsed?.ratchet?.maxEntries) ? parsed.ratchet.maxEntries : null;
  const maxCodes = Number.isInteger(parsed?.ratchet?.maxCodes) ? parsed.ratchet.maxCodes : null;
  if (maxEntries === null || maxCodes === null) {
    return { error: `baseline is missing ratchet.maxEntries / ratchet.maxCodes (${file})` };
  }
  return { exists: true, file, entries, maxEntries, maxCodes };
}

/**
 * 白名单对账：白名单必须与当期真实红**完全相等**。
 * - unlisted：白名单外的新红（不得进白名单）
 * - staleEntries / staleCodes：白名单里已经不存在（或已消失）的债（虚报，压白名单数）
 * - grew：条目数或代码数超过 genesis 上限（BASELINE_GREW）
 */
export function evaluateAgainstBaseline({ findingsByFile, baseline, scannedFiles }) {
  const entries = baseline.entries ?? {};
  const entryFiles = Object.keys(entries);
  const unlisted = [];
  const staleEntries = [];
  const staleCodes = [];

  for (const [file, codes] of findingsByFile) {
    const listed = entries[file];
    if (!Array.isArray(listed)) {
      for (const code of codes) unlisted.push({ file, code });
      continue;
    }
    for (const code of codes) {
      if (!listed.includes(code)) unlisted.push({ file, code });
    }
  }

  for (const file of entryFiles) {
    const codes = findingsByFile.get(file);
    if (!codes) {
      const scanned = scannedFiles.has(file);
      const onDisk = existsSync(path.join(REPO_ROOT, file));
      if (scanned || !onDisk) staleEntries.push(file);
      continue;
    }
    for (const code of entries[file]) {
      if (!codes.includes(code)) staleCodes.push({ file, code });
    }
  }

  const codeCount = entryFiles.reduce((sum, file) => sum + (entries[file]?.length ?? 0), 0);
  const inScopeFiles = entryFiles.filter((file) => scannedFiles.has(file));
  const inScopeCodes = inScopeFiles.reduce((sum, file) => sum + (entries[file]?.length ?? 0), 0);
  const grew =
    entryFiles.length > (baseline.maxEntries ?? 0) || codeCount > (baseline.maxCodes ?? 0);

  return {
    entries: entryFiles.length,
    codes: codeCount,
    inScope: { entries: inScopeFiles.length, codes: inScopeCodes },
    maxEntries: baseline.maxEntries,
    maxCodes: baseline.maxCodes,
    unlisted,
    staleEntries,
    staleCodes,
    grew,
  };
}

// ── 参数 ────────────────────────────────────────────────────────────────────
export function parseArgs(argv) {
  const opts = {
    packs: [],
    only: [],
    json: false,
    strict: false,
    dryRun: false,
    help: false,
    baseline: DEFAULT_BASELINE,
    referenceDir: null,
    referenceMatch: null,
  };
  const take = (i, flag) => {
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`${flag} needs a value`);
    return value;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--pack") {
      opts.packs.push(take(i, arg));
      i += 1;
    } else if (arg === "--only") {
      opts.only.push(take(i, arg));
      i += 1;
    } else if (arg === "--baseline") {
      opts.baseline = take(i, arg);
      i += 1;
    } else if (arg === "--reference-dir") {
      opts.referenceDir = take(i, arg);
      i += 1;
    } else if (arg === "--reference-match") {
      opts.referenceMatch = take(i, arg);
      i += 1;
    } else if (arg === "--json") {
      opts.json = true;
    } else if (arg === "--strict") {
      opts.strict = true;
    } else if (arg === "--dry-run") {
      opts.dryRun = true;
    } else if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return opts;
}

// ── 主判定 ──────────────────────────────────────────────────────────────────
function judgeFiles(files, { only }) {
  const skills = [];
  const findings = [];
  const findingsByFile = new Map();
  const scannedFiles = new Set();

  for (const file of files) {
    const { name, text } = readSkillName(file);
    if (only.length && !only.includes(name) && !only.includes(path.basename(path.dirname(file)))) continue;
    const rel = toRepoPath(file);
    scannedFiles.add(rel);
    const { codes, reasons } = judgeSkillStructure(text, { skillDir: path.dirname(file), repoRoot: REPO_ROOT });
    skills.push({ name, file: rel, codes, clean: codes.length === 0 });
    if (codes.length) findingsByFile.set(rel, codes);
    for (const code of codes) findings.push({ file: rel, skill: name, code, reason: reasons[code] });
  }
  return { skills, findings, findingsByFile, scannedFiles };
}

function referenceFiles(dir, match) {
  if (!existsSync(dir)) return { error: `not found: ${dir}` };
  const files = readdirSync(dir, { withFileTypes: true })
    // 安装副本常是符号链接：Dirent.isDirectory() 对 symlink 为 false，按 stat 判。
    .filter((entry) => {
      try {
        return statSync(path.join(dir, entry.name)).isDirectory();
      } catch {
        return false;
      }
    })
    .filter((entry) => (match ? entry.name.includes(match) : true))
    .map((entry) => path.join(dir, entry.name, "SKILL.md"))
    .filter((file) => existsSync(file))
    .sort();
  if (!files.length) return { error: `no SKILL.md under ${dir}${match ? ` matching ${match}` : ""}` };
  return { files };
}

/** 跑一次闸，返回 { rc, report }；report 可序列化成 --json。 */
export function runGate(rawOpts = {}) {
  const opts = {
    packs: [],
    only: [],
    json: false,
    strict: false,
    dryRun: false,
    baseline: DEFAULT_BASELINE,
    referenceDir: null,
    referenceMatch: null,
    ...rawOpts,
  };
  const report = {
    schema: "tide-skill-structure/v1",
    mode: opts.referenceDir ? "reference" : "packs",
    strict: opts.strict,
    dryRun: opts.dryRun,
    packs: opts.packs,
    summary: { skills: 0, clean: 0, debtFiles: 0, findings: 0, unlisted: 0, stale: 0, ratchetGrew: false },
    skills: [],
    findings: [],
    baseline: null,
    reference: null,
    rc: 0,
    errors: [],
  };

  let files = [];
  if (opts.referenceDir) {
    const found = referenceFiles(opts.referenceDir, opts.referenceMatch);
    if (found.error) return { rc: 2, report: { ...report, rc: 2, errors: [found.error] } };
    files = found.files;
  } else {
    // `--only` 本身就是判域声明：没给 --pack 时落到两个 guide pack，而不是「判不出」。
    const packs = opts.packs.length ? opts.packs : opts.only.length ? [...DEFAULT_PACKS] : [];
    if (!packs.length) {
      return {
        rc: 2,
        report: { ...report, rc: 2, errors: ["no target: pass --pack <dir>, --only <skill>, or --reference-dir <dir>"] },
      };
    }
    report.packs = packs;
    for (const pack of packs) {
      const found = findSkillFiles(pack);
      if (found.error) return { rc: 2, report: { ...report, rc: 2, errors: [found.error] } };
      files.push(...found.files);
    }
  }

  const { skills, findings, findingsByFile, scannedFiles } = judgeFiles(files, { only: opts.only });
  if (!skills.length) {
    return {
      rc: 2,
      report: { ...report, rc: 2, errors: [`no SKILL.md matched ${opts.only.length ? `--only ${opts.only.join(",")}` : "the given targets"}`] },
    };
  }

  report.skills = skills;
  report.findings = findings;
  report.summary.skills = skills.length;
  report.summary.findings = findings.length;
  report.summary.debtFiles = findingsByFile.size;
  report.summary.clean = skills.filter((skill) => skill.clean).length;

  if (opts.referenceDir) {
    const clean = report.summary.clean;
    const minClean = Math.max(1, Math.ceil(skills.length * 0.8));
    const underfit = clean < minClean;
    report.reference = { dir: opts.referenceDir, match: opts.referenceMatch, files: skills.length, clean, minClean, underfit };
    report.rc = underfit && !opts.dryRun ? 1 : 0;
    return { rc: report.rc, report };
  }

  const baseline = loadBaseline(opts.baseline);
  if (baseline.error) {
    return { rc: 2, report: { ...report, rc: 2, errors: [baseline.error] } };
  }
  const evaluation = evaluateAgainstBaseline({ findingsByFile, baseline, scannedFiles });
  report.baseline = { path: toRepoPath(path.resolve(opts.baseline)), exists: baseline.exists, ...evaluation };
  report.summary.unlisted = evaluation.unlisted.length;
  report.summary.stale = evaluation.staleEntries.length + evaluation.staleCodes.length;
  report.summary.ratchetGrew = evaluation.grew;

  const blocking = opts.strict ? findings.length : evaluation.unlisted.length;
  const ratchetBroken = evaluation.grew || evaluation.staleEntries.length + evaluation.staleCodes.length > 0;
  report.summary.blocking = blocking;
  report.rc = blocking || ratchetBroken ? 1 : 0;
  if (opts.dryRun) report.rc = 0;
  return { rc: report.rc, report };
}

// ── 输出 ────────────────────────────────────────────────────────────────────
export function renderText(report) {
  const lines = [];
  if (report.errors.length) {
    for (const error of report.errors) lines.push(`error: ${error}`);
    return lines.join("\n");
  }
  lines.push(`skill-structure: ${report.mode === "reference" ? `reference ${report.reference.dir}` : report.packs.join(", ")}`);
  for (const skill of report.skills) {
    lines.push(`  ${skill.clean ? "✓" : "✗"} ${skill.name}${skill.clean ? "" : `  ${skill.codes.join(" ")}`}`);
  }
  if (report.findings.length) {
    lines.push("");
    for (const finding of report.findings) lines.push(`  ${finding.file} — ${finding.code}: ${finding.reason}`);
  }
  lines.push("");
  if (report.mode === "reference") {
    const ref = report.reference;
    lines.push(`reference: ${ref.clean}/${ref.files} clean (need >= ${ref.minClean})`);
    if (ref.underfit) lines.push("REFERENCE_UNDERFIT: 参照系达标率低于 80% —— 规则定得过严，应放宽规则而不是改参照系文件");
  } else {
    const base = report.baseline;
    lines.push(`baseline: ${base.entries ?? 0} entries / ${base.codes ?? 0} codes (in scope ${base.inScope?.entries ?? 0}/${base.inScope?.codes ?? 0}; max ${base.maxEntries ?? "-"}/${base.maxCodes ?? "-"}); unlisted ${report.summary.unlisted}, stale ${report.summary.stale}`);
    for (const item of base.unlisted ?? []) lines.push(`  UNLISTED_DEBT: ${item.file} — ${item.code}`);
    for (const file of base.staleEntries ?? []) lines.push(`  BASELINE_STALE: ${file} — 白名单条目已无对应红，必须删掉`);
    for (const item of base.staleCodes ?? []) lines.push(`  BASELINE_STALE: ${item.file} — ${item.code} 已消，必须从条目里删掉`);
    if (base.grew) lines.push(`  BASELINE_GREW: 条目/代码数超过 genesis 上限 ${base.maxEntries}/${base.maxCodes} —— 新债不得进白名单`);
  }
  lines.push(`rc=${report.rc}`);
  return lines.join("\n");
}

// ── CLI ─────────────────────────────────────────────────────────────────────
export function main(argv) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`check-skill-structure: ${error.message}\n`);
    return 2;
  }
  if (opts.help) {
    process.stdout.write(
      [
        "usage: node scripts/check-skill-structure.mjs --pack <dir> [--pack <dir>] [--strict] [--json]",
        "       node scripts/check-skill-structure.mjs --only <skill-name>   (no --pack: defaults to tide-guide + facet-guide)",
        "       node scripts/check-skill-structure.mjs --reference-dir <dir> [--reference-match <substr>]",
        "       --strict 白名单内债也计红 · --json 机器可读 · --dry-run 只报告不动 rc · --baseline <file> 换白名单",
        "rc: 0 all green or only baselined debt · 1 violation outside baseline / ratchet breach · 2 cannot judge",
        "",
      ].join("\n"),
    );
    return 0;
  }
  const { rc, report } = runGate(opts);
  if (report.errors.length) {
    for (const error of report.errors) process.stderr.write(`check-skill-structure: ${error}\n`);
  }
  if (opts.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else if (!report.errors.length) {
    process.stdout.write(`${renderText(report)}\n`);
  }
  return rc;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
