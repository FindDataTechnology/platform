// story-proposals — story proposal inbox for product blueprints.
//
// `blueprint-coauthoring` channel ③ (agent 提议): the proposer role scans code
// and domains for gaps and files a "story proposal" into an inbox for review.
// Writing a proposal MUST NOT touch product-blueprints/*.yaml. Only when the
// owner approves a proposal does this module append the story to the target
// blueprint (and bump version / updated / history so the blueprint stays
// strict-valid). A rejection records the decision and leaves the blueprint
// byte-identical.
//
// Ledger: product-blueprints/story-proposals.json (`story-proposals/1`).
// No third-party imports — this module runs in a bare checkout (no
// node_modules), just like lib/blueprint-rules.js which it reuses for story
// shape validation.

import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { validateStory } from "./blueprint-rules.js";

export const STORY_PROPOSALS_SCHEMA = "story-proposals/1";
export const STORY_PROPOSAL_STATUSES = Object.freeze(["pending", "approved", "rejected"]);
export const STORY_PROPOSALS_REL = "product-blueprints/story-proposals.json";

function proposalError(code, message, details) {
  const err = new Error(message);
  err.code = code;
  if (details !== undefined) err.details = details;
  return err;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date);
}

function nonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0;
}

function stableStringify(value) {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (isPlainObject(value)) {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function toDate(now) {
  const d = now instanceof Date ? now : new Date(now ?? Date.now());
  if (Number.isNaN(d.getTime())) throw proposalError("STORY_PROPOSAL_TIME_INVALID", `无效时间：${now}`);
  return d;
}

function isoDatePart(d) {
  // `updated` / history date are calendar dates in the author's local zone.
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Where the inbox ledger lives. Env override keeps tests/temp repos isolated. */
export function resolveStoryProposalsFile({ root = null, env = process.env, file = null } = {}) {
  if (nonEmptyString(file)) return path.resolve(file);
  const fromEnv = env?.FACET_STORY_PROPOSALS_FILE || env?.TIDE_STORY_PROPOSALS_FILE;
  if (nonEmptyString(fromEnv)) return path.resolve(fromEnv.trim());
  if (!nonEmptyString(root)) {
    throw proposalError("STORY_PROPOSAL_ROOT_REQUIRED", "需要 root 或明确的提案箱文件路径");
  }
  return path.join(path.resolve(root), STORY_PROPOSALS_REL);
}

function inferRootFromFile(file) {
  const dir = path.dirname(path.resolve(file));
  if (path.basename(dir) === "product-blueprints") return path.dirname(dir);
  return null;
}

function resolveRoot({ root = null, file = null } = {}) {
  if (nonEmptyString(root)) return path.resolve(root);
  if (nonEmptyString(file)) {
    const inferred = inferRootFromFile(file);
    if (inferred) return inferred;
  }
  return null;
}

function blueprintRelPathForProduct(product) {
  const raw = String(product ?? "").trim();
  if (!raw) return null;
  const stem = raw
    .replace(/^product-blueprints[\\/]/, "")
    .replace(/\.ya?ml$/, "");
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(stem)) return null;
  return { product: stem, blueprint: `product-blueprints/${stem}.yaml` };
}

export function readStoryProposalLedger(file) {
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (err) {
    if (err?.code === "ENOENT") {
      return { schema: STORY_PROPOSALS_SCHEMA, updatedAt: null, proposals: {} };
    }
    throw err;
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw proposalError("STORY_PROPOSAL_LEDGER_INVALID", `提案箱文件不是合法 JSON：${file}（${err.message}）`);
  }
  if (!isPlainObject(parsed)) {
    throw proposalError("STORY_PROPOSAL_LEDGER_INVALID", `提案箱文件顶层必须是对象：${file}`);
  }
  if (parsed.schema !== STORY_PROPOSALS_SCHEMA) {
    throw proposalError(
      "STORY_PROPOSAL_LEDGER_INVALID",
      `提案箱 schema 不是 ${STORY_PROPOSALS_SCHEMA}：${String(parsed.schema)}（${file}）`,
    );
  }
  if (parsed.proposals !== undefined && !isPlainObject(parsed.proposals)) {
    throw proposalError("STORY_PROPOSAL_LEDGER_INVALID", `提案箱 proposals 必须是对象映射：${file}`);
  }
  return {
    schema: STORY_PROPOSALS_SCHEMA,
    updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : null,
    proposals: parsed.proposals ?? {},
  };
}

function writeStoryProposalLedger(file, ledger) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(ledger, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, file);
}

function writeFileAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  fs.writeFileSync(tmp, content, "utf8");
  fs.renameSync(tmp, file);
}

function newProposalId(proposals) {
  for (let i = 0; i < 20; i += 1) {
    const id = `sp_${randomBytes(4).toString("hex")}`;
    if (!proposals[id]) return id;
  }
  throw proposalError("STORY_PROPOSAL_ID_EXHAUSTED", "生成提案 id 失败");
}

function assertValidStory(story) {
  if (!isPlainObject(story)) {
    throw proposalError("STORY_PROPOSAL_INVALID", "故事提案的 story 必须是对象");
  }
  const { errors } = validateStory(story);
  if (errors.length > 0) {
    const messages = errors.map((e) => e.message ?? `${e.code}@${e.path}`);
    throw proposalError(
      "STORY_PROPOSAL_INVALID",
      `故事提案不合格：${messages.join("；")}`,
      errors,
    );
  }
  return story;
}

// ── blueprint text helpers (pure; no YAML dependency) ─────────────────────

function isTopLevelKeyLine(line) {
  return /^[A-Za-z_][A-Za-z0-9_-]*\s*:/.test(line) || /^(?:---|\.\.\.)\s*$/.test(line);
}

function unquoteYamlScalar(raw) {
  const s = String(raw ?? "").trim();
  if (s.length >= 2 && ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"')))) {
    const inner = s.slice(1, -1);
    return s.startsWith("'") ? inner.replace(/''/g, "'") : inner.replace(/\\"/g, '"');
  }
  return s.replace(/\s+#.*$/, "").trim();
}

/** Story ids already declared under `user_stories:` (top-level items only). */
export function blueprintStoryIds(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  const ids = [];
  let inStories = false;
  let itemIndent = null;
  for (const line of lines) {
    if (!inStories) {
      if (/^user_stories\s*:/.test(line)) inStories = true;
      continue;
    }
    if (isTopLevelKeyLine(line)) break;
    const m = line.match(/^(\s*)-\s+id\s*:\s*(.+?)\s*$/);
    if (!m) continue;
    if (itemIndent === null) itemIndent = m[1].length;
    if (m[1].length === itemIndent) ids.push(unquoteYamlScalar(m[2]));
  }
  return ids;
}

function yamlScalar(value) {
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  if (value === null || value === undefined) return "null";
  const s = String(value);
  if (s.includes("\n") || s.includes("\r")) return JSON.stringify(s);
  const plainOk =
    s.length > 0 &&
    !/^\s|\s$/.test(s) &&
    !/^[-?:,[\]{}#&*!|>'"%@`]/.test(s) &&
    !/:\s/.test(s) &&
    !/\s#/.test(s) &&
    !/[\t]/.test(s) &&
    !/^(?:true|false|null|~|yes|no|on|off)$/i.test(s) &&
    !/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$/.test(s) &&
    !/^\d{4}-\d{2}-\d{2}/.test(s);
  if (plainOk) return s;
  return `'${s.replace(/'/g, "''")}'`;
}

function emitKeyValue(key, val, indent) {
  const pad = " ".repeat(indent);
  if (val === undefined) return [];
  if (Array.isArray(val)) {
    if (val.length === 0) return [`${pad}${key}: []`];
    const out = [`${pad}${key}:`];
    for (const item of val) {
      if (isPlainObject(item)) out.push(...emitObjectAsSeqItem(item, indent));
      else out.push(`${pad}- ${yamlScalar(item)}`);
    }
    return out;
  }
  if (isPlainObject(val)) {
    const keys = Object.keys(val).filter((k) => val[k] !== undefined);
    if (keys.length === 0) return [`${pad}${key}: {}`];
    const out = [`${pad}${key}:`];
    for (const k of keys) out.push(...emitKeyValue(k, val[k], indent + 2));
    return out;
  }
  return [`${pad}${key}: ${yamlScalar(val)}`];
}

function emitObjectAsSeqItem(obj, indent) {
  const pad = " ".repeat(indent);
  const keys = Object.keys(obj).filter((k) => obj[k] !== undefined);
  if (keys.length === 0) return [`${pad}- {}`];
  const out = [];
  keys.forEach((k, i) => {
    const child = emitKeyValue(k, obj[k], indent + 2);
    if (i === 0) {
      out.push(`${pad}- ${child[0].slice(indent + 2)}`);
      out.push(...child.slice(1));
    } else {
      out.push(...child);
    }
  });
  return out;
}

/** Render one story using the same block style as existing blueprints. */
export function storyToYamlLines(story, itemIndent = 0) {
  const ordered = {};
  const preferred = ["id", "title", "as_a", "i_want", "so_that", "status", "lifecycle", "superseded_by", "roles", "domains", "links", "acceptance"];
  for (const k of preferred) {
    if (story[k] !== undefined) ordered[k] = story[k];
  }
  for (const k of Object.keys(story)) {
    if (!(k in ordered) && story[k] !== undefined) ordered[k] = story[k];
  }
  return emitObjectAsSeqItem(ordered, itemIndent);
}

/**
 * Pure: return a blueprint text with `story` appended to `user_stories`, plus
 * version bump, updated date and a new history entry. Everything else stays
 * byte-identical (comments, quoting style, key order).
 */
export function applyStoryToBlueprintText(text, story, { note = "", date = null } = {}) {
  assertValidStory(story);
  const source = String(text ?? "");
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const hadTrailingNewline = /\r?\n$/.test(source);
  const lines = source.split(/\r?\n/);
  if (hadTrailingNewline) lines.pop();

  const storyId = String(story.id).trim();
  if (blueprintStoryIds(source).includes(storyId)) {
    throw proposalError("STORY_PROPOSAL_STORY_EXISTS", `蓝图里已有故事「${storyId}」`);
  }

  // 1) Insert into user_stories block.
  const usIndex = lines.findIndex((line) => /^user_stories\s*:/.test(line));
  if (usIndex === -1) {
    throw proposalError("STORY_PROPOSAL_BLUEPRINT_INVALID", "目标蓝图缺 user_stories 段");
  }
  if (/^user_stories\s*:\s*\[\s*\]\s*(?:#.*)?$/.test(lines[usIndex])) {
    lines[usIndex] = "user_stories:";
  }
  let blockEnd = lines.length;
  for (let i = usIndex + 1; i < lines.length; i += 1) {
    if (isTopLevelKeyLine(lines[i])) { blockEnd = i; break; }
  }
  let itemIndent = 0;
  for (let i = usIndex + 1; i < blockEnd; i += 1) {
    const m = lines[i].match(/^(\s*)-\s+\S/);
    if (m) { itemIndent = m[1].length; break; }
  }
  let insertAt = blockEnd;
  while (insertAt > usIndex + 1 && (lines[insertAt - 1].trim() === "" || /^#/.test(lines[insertAt - 1]))) {
    insertAt -= 1;
  }
  const storyLines = storyToYamlLines(story, itemIndent);
  lines.splice(insertAt, 0, ...storyLines);

  // 2) Bump version.
  const versionIdx = lines.findIndex((line) => /^version\s*:\s*\d+\s*(?:#.*)?$/.test(line));
  if (versionIdx === -1) {
    throw proposalError("STORY_PROPOSAL_BLUEPRINT_INVALID", "目标蓝图缺整数 version 行");
  }
  const versionBefore = Number(lines[versionIdx].match(/^version\s*:\s*(\d+)/)[1]);
  const versionAfter = versionBefore + 1;
  lines[versionIdx] = `version: ${versionAfter}`;

  // 3) Updated date.
  const dateYmd = date ?? isoDatePart(toDate(new Date()));
  const updatedIdx = lines.findIndex((line) => /^updated\s*:/.test(line));
  if (updatedIdx !== -1) {
    lines[updatedIdx] = `updated: ${dateYmd}`;
  } else {
    lines.splice(versionIdx + 1, 0, `updated: ${dateYmd}`);
  }

  // 4) History entry for the new version (current-version history is a hard gate).
  const noteText = String(note ?? "").replace(/\s+/g, " ").trim();
  const historyIdx = lines.findIndex((line) => /^history\s*:\s*(\[\s*\])?\s*(?:#.*)?$/.test(line));
  if (historyIdx === -1) {
    if (lines.length && lines[lines.length - 1].trim() !== "") lines.push("");
    lines.push("history:");
    lines.push(`  - version: ${versionAfter}`);
    lines.push(`    date: '${dateYmd}'`);
    lines.push(`    note: ${yamlScalar(noteText || `批准故事提案 ${storyId}`)}`);
  } else {
    if (/^history\s*:\s*\[\s*\]\s*(?:#.*)?$/.test(lines[historyIdx])) {
      lines[historyIdx] = "history:";
    }
    let histIndent = null;
    for (let i = historyIdx + 1; i < lines.length; i += 1) {
      if (lines[i].trim() === "") continue;
      if (isTopLevelKeyLine(lines[i])) break;
      const m = lines[i].match(/^(\s*)-\s+/);
      if (m) { histIndent = m[1]; break; }
    }
    const indent = histIndent ?? "  ";
    const entry = [
      `${indent}- version: ${versionAfter}`,
      `${indent}  date: '${dateYmd}'`,
      `${indent}  note: ${yamlScalar(noteText || `批准故事提案 ${storyId}`)}`,
    ];
    lines.splice(historyIdx + 1, 0, ...entry);
  }

  const joined = lines.join(eol) + (hadTrailingNewline ? eol : "");
  return { text: joined, versionBefore, versionAfter, storyId };
}

// ── inbox operations ──────────────────────────────────────────────────────

function proposalFingerprint(p) {
  return stableStringify({
    product: p.product,
    story: p.story,
    rationale: p.rationale,
    source: p.source,
    evidence: p.evidence ?? null,
    gap: p.gap ?? null,
  });
}

/**
 * Proposer channel entry: file a story proposal into the inbox. Never touches
 * the blueprint file. Returns `{ proposal, idempotent, file }`; a repeated
 * identical pending proposal for the same story is idempotent (returns the
 * existing record), a conflicting one is rejected.
 */
export function proposeStoryProposal({
  file = null,
  root = null,
  env = process.env,
  product,
  story,
  rationale,
  source = "tide-proposer",
  evidence = null,
  gap = null,
  now = new Date(),
} = {}) {
  const inboxFile = resolveStoryProposalsFile({ root, env, file });
  const rootDir = resolveRoot({ root, file: inboxFile });
  if (!rootDir) throw proposalError("STORY_PROPOSAL_ROOT_REQUIRED", "需要 root 才能定位目标蓝图");

  const target = blueprintRelPathForProduct(product);
  if (!target) throw proposalError("STORY_PROPOSAL_PRODUCT_INVALID", `无效的 product：${String(product ?? "")}`);
  const blueprintAbs = path.join(rootDir, target.blueprint);
  if (!fs.existsSync(blueprintAbs)) {
    throw proposalError("STORY_PROPOSAL_BLUEPRINT_NOT_FOUND", `找不到目标蓝图：${target.blueprint}`);
  }

  if (!nonEmptyString(rationale)) {
    throw proposalError("STORY_PROPOSAL_RATIONALE_MISSING", "故事提案必须写 rationale（发现的缺口/依据），否则不可审阅");
  }
  if (!nonEmptyString(source)) {
    throw proposalError("STORY_PROPOSAL_SOURCE_MISSING", "故事提案必须写 source（谁提的）");
  }
  if (!isPlainObject(story)) {
    throw proposalError("STORY_PROPOSAL_INVALID", "故事提案的 story 必须是对象");
  }
  let normalizedStory;
  try {
    normalizedStory = JSON.parse(JSON.stringify(story));
  } catch {
    throw proposalError("STORY_PROPOSAL_INVALID", "故事提案的 story 必须是可序列化对象");
  }
  if (normalizedStory.status === undefined) normalizedStory.status = "draft";
  assertValidStory(normalizedStory);
  const storyId = String(normalizedStory.id).trim();
  normalizedStory.id = storyId;

  const blueprintText = fs.readFileSync(blueprintAbs, "utf8");
  if (blueprintStoryIds(blueprintText).includes(storyId)) {
    throw proposalError("STORY_PROPOSAL_DUPLICATE", `蓝图 ${target.blueprint} 已有故事「${storyId}」`);
  }

  const ledger = readStoryProposalLedger(inboxFile);
  const candidate = {
    product: target.product,
    story: normalizedStory,
    rationale: rationale.trim(),
    source: source.trim(),
    evidence: evidence ?? null,
    gap: gap ?? null,
  };
  const fingerprint = proposalFingerprint(candidate);
  for (const existing of Object.values(ledger.proposals)) {
    if (!existing || existing.status !== "pending") continue;
    if (existing.product !== target.product) continue;
    if (existing.story?.id !== storyId) continue;
    if (proposalFingerprint(existing) === fingerprint) {
      return { proposal: existing, idempotent: true, file: inboxFile };
    }
    throw proposalError(
      "STORY_PROPOSAL_DUPLICATE",
      `提案箱里已有「${target.product}/${storyId}」的待审提案 ${existing.id}（内容不同，先审/驳再接）`,
    );
  }

  const nowDate = toDate(now);
  const nowIso = nowDate.toISOString();
  const id = newProposalId(ledger.proposals);
  const record = {
    id,
    product: target.product,
    blueprint: target.blueprint,
    story: normalizedStory,
    rationale: candidate.rationale,
    source: candidate.source,
    ...(evidence !== null && evidence !== undefined ? { evidence } : {}),
    ...(gap !== null && gap !== undefined ? { gap } : {}),
    status: "pending",
    createdAt: nowIso,
    updatedAt: nowIso,
    decision: null,
    applied: null,
  };
  ledger.proposals[id] = record;
  ledger.updatedAt = nowIso;
  writeStoryProposalLedger(inboxFile, ledger);
  return { proposal: record, idempotent: false, file: inboxFile };
}

export function listStoryProposals({
  file = null,
  root = null,
  env = process.env,
  status = null,
  product = null,
} = {}) {
  const inboxFile = resolveStoryProposalsFile({ root, env, file });
  const ledger = readStoryProposalLedger(inboxFile);
  return Object.values(ledger.proposals)
    .filter((p) => p && typeof p === "object")
    .filter((p) => !status || p.status === status)
    .filter((p) => !product || p.product === product)
    .sort((a, b) => {
      const at = String(a.createdAt ?? "");
      const bt = String(b.createdAt ?? "");
      if (at !== bt) return bt.localeCompare(at);
      return String(b.id).localeCompare(String(a.id));
    });
}

export function getStoryProposal({ file = null, root = null, env = process.env, id } = {}) {
  const inboxFile = resolveStoryProposalsFile({ root, env, file });
  const ledger = readStoryProposalLedger(inboxFile);
  const record = ledger.proposals[String(id ?? "")];
  if (!record) throw proposalError("STORY_PROPOSAL_NOT_FOUND", `提案箱里没有「${String(id ?? "")}」`);
  return record;
}

function requirePending(record) {
  if (record.status !== "pending") {
    throw proposalError(
      "STORY_PROPOSAL_NOT_PENDING",
      `提案 ${record.id} 状态为 ${record.status}，不能重复批/驳`,
    );
  }
}

function requireActor(by) {
  if (!nonEmptyString(by)) {
    throw proposalError("STORY_PROPOSAL_DECIDER_MISSING", "批/驳必须记录决策人（by）");
  }
  return by.trim();
}

/**
 * Owner approval: the ONLY path that writes a proposed story into the
 * blueprint. Re-validates the story and refuses if the story id already
 * exists; writes are atomic and the ledger records the decision.
 */
export function approveStoryProposal({
  file = null,
  root = null,
  env = process.env,
  id,
  by,
  note = "",
  now = new Date(),
} = {}) {
  const inboxFile = resolveStoryProposalsFile({ root, env, file });
  const rootDir = resolveRoot({ root, file: inboxFile });
  if (!rootDir) throw proposalError("STORY_PROPOSAL_ROOT_REQUIRED", "需要 root 才能定位目标蓝图");
  const ledger = readStoryProposalLedger(inboxFile);
  const record = ledger.proposals[String(id ?? "")];
  if (!record) throw proposalError("STORY_PROPOSAL_NOT_FOUND", `提案箱里没有「${String(id ?? "")}」`);
  requirePending(record);
  const actor = requireActor(by);

  const blueprintAbs = path.join(rootDir, record.blueprint);
  if (!fs.existsSync(blueprintAbs)) {
    throw proposalError("STORY_PROPOSAL_BLUEPRINT_NOT_FOUND", `找不到目标蓝图：${record.blueprint}`);
  }
  assertValidStory(record.story);

  const nowDate = toDate(now);
  const nowIso = nowDate.toISOString();
  const dateYmd = isoDatePart(nowDate);
  const noteText = String(note ?? "").trim();
  const historyNote = noteText
    ? `批准故事提案 ${record.id}：${noteText}`
    : `批准故事提案 ${record.id}（${record.source}）：${record.rationale}`;
  const currentText = fs.readFileSync(blueprintAbs, "utf8");
  const applied = applyStoryToBlueprintText(currentText, record.story, { note: historyNote, date: dateYmd });
  writeFileAtomic(blueprintAbs, applied.text);

  const updatedRecord = {
    ...record,
    status: "approved",
    updatedAt: nowIso,
    decision: { by: actor, at: nowIso, note: noteText },
    applied: {
      blueprint: record.blueprint,
      versionBefore: applied.versionBefore,
      versionAfter: applied.versionAfter,
      at: nowIso,
    },
  };
  ledger.proposals[record.id] = updatedRecord;
  ledger.updatedAt = nowIso;
  writeStoryProposalLedger(inboxFile, ledger);
  return {
    proposal: updatedRecord,
    file: inboxFile,
    blueprint: record.blueprint,
    versionBefore: applied.versionBefore,
    versionAfter: applied.versionAfter,
  };
}

/** Owner rejection: records the decision; blueprint file is never opened for write. */
export function rejectStoryProposal({
  file = null,
  root = null,
  env = process.env,
  id,
  by,
  note = "",
  now = new Date(),
} = {}) {
  const inboxFile = resolveStoryProposalsFile({ root, env, file });
  const ledger = readStoryProposalLedger(inboxFile);
  const record = ledger.proposals[String(id ?? "")];
  if (!record) throw proposalError("STORY_PROPOSAL_NOT_FOUND", `提案箱里没有「${String(id ?? "")}」`);
  requirePending(record);
  const actor = requireActor(by);
  const nowIso = toDate(now).toISOString();
  const updatedRecord = {
    ...record,
    status: "rejected",
    updatedAt: nowIso,
    decision: { by: actor, at: nowIso, note: String(note ?? "").trim() },
  };
  ledger.proposals[record.id] = updatedRecord;
  ledger.updatedAt = nowIso;
  writeStoryProposalLedger(inboxFile, ledger);
  return { proposal: updatedRecord, file: inboxFile };
}