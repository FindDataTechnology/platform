// facet sprint (facet-sprint/1): live-gap work packets for parallel ACP sessions.
//
// A sprint is not another historical change ledger: it is a planning record built
// from the live gap scanner (blueprint stories + active openspec changes), split
// into independent packets. `facet sprint run` gives each packet its own git
// worktree and persistent ACP session; `facet sprint integrate` merges verified
// branches through one serial integration worktree.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { load as loadYaml } from "js-yaml";
import { quotaContinueConfig, QUOTA_CONTINUE_PROMPT, quotaNoticeOf, quotaNoticeInText } from "../scripts/lib/quota-continue.mjs";

export const SPRINT_SCHEMA = "facet-sprint/1";

export function sprintStoreDir(env = process.env) {
  const raw = typeof env.FACET_SPRINT_DIR === "string" ? env.FACET_SPRINT_DIR.trim() : "";
  return raw ? path.resolve(raw) : path.join(os.homedir(), ".facet", "sprint");
}

export function sprintRecordPath(sprintId, { dir = null, env = process.env } = {}) {
  const id = String(sprintId ?? "").trim();
  if (!id || /[\\/]/.test(id) || id === "." || id === "..") {
    throw Object.assign(new Error("invalid sprint id: " + sprintId), { code: "SPRINT_ID_INVALID" });
  }
  return path.join(dir ? path.resolve(dir) : sprintStoreDir(env), id + ".json");
}

export function makeSprintId(now = Date.now()) {
  const d = new Date(now);
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  return `sprint-${stamp}`;
}

export function saveSprintRecord(record, { dir = null, env = process.env } = {}) {
  const file = sprintRecordPath(record.sprintId, { dir, env });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
  return file;
}

export function readSprintRecord(sprintId, { dir = null, env = process.env } = {}) {
  try {
    const file = sprintRecordPath(sprintId, { dir, env });
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && parsed.schema === SPRINT_SCHEMA ? parsed : null;
  } catch {
    return null;
  }
}

export function readSprintFile(file) {
  const parsed = JSON.parse(fs.readFileSync(path.resolve(file), "utf8"));
  if (!parsed || parsed.schema !== SPRINT_SCHEMA) {
    throw Object.assign(new Error("not a facet-sprint/1 record: " + file), { code: "SPRINT_FILE_INVALID" });
  }
  return parsed;
}

export function listSprintRecords({ dir = null, env = process.env } = {}) {
  const root = dir ? path.resolve(dir) : sprintStoreDir(env);
  let names = [];
  try { names = fs.readdirSync(root).filter((f) => f.endsWith(".json")); } catch { return []; }
  const out = [];
  for (const name of names.sort().reverse()) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(root, name), "utf8"));
      if (parsed?.schema === SPRINT_SCHEMA) out.push(parsed);
    } catch { /* ignore corrupt/partial files */ }
  }
  return out;
}

export function loadBlueprintIndex(repoRoot) {
  const root = path.join(path.resolve(repoRoot), "product-blueprints");
  const index = new Map();
  let files = [];
  try { files = fs.readdirSync(root).filter((f) => f.endsWith(".yaml")).sort(); } catch { return index; }
  for (const name of files) {
    const bpId = name.replace(/\.yaml$/, "");
    let doc;
    try { doc = loadYaml(fs.readFileSync(path.join(root, name), "utf8")); } catch { continue; }
    if (!doc || typeof doc !== "object" || doc.schema !== "product-blueprint/v1") continue;
    const stories = new Map();
    for (const story of Array.isArray(doc.user_stories) ? doc.user_stories : []) {
      if (story && typeof story.id === "string") stories.set(story.id, story);
    }
    index.set(bpId, { id: bpId, title: typeof doc.title === "string" ? doc.title : null, file: `product-blueprints/${name}`, stories });
  }
  return index;
}

export function storyForCandidate(candidate, blueprintIndex) {
  const bpId = candidate?.metadata?.blueprint;
  const storyId = candidate?.metadata?.storyId;
  if (!bpId || !storyId) return null;
  return blueprintIndex?.get(bpId)?.stories?.get(storyId) ?? null;
}

export function selectSprintCandidates(candidates = [], limit = 18) {
  const max = Math.max(0, Number(limit) || 0);
  const groups = new Map();
  for (const candidate of Array.isArray(candidates) ? candidates : []) {
    const key = String(candidate?.metadata?.blueprint ?? candidate?.metadata?.changeId ?? candidate?.id ?? "other");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(candidate);
  }
  const keys = [...groups.keys()];
  const queues = keys.map((k) => groups.get(k).slice());
  const out = [];
  let progress = true;
  while (out.length < max && progress) {
    progress = false;
    for (let i = 0; i < queues.length && out.length < max; i += 1) {
      if (queues[i].length) {
        out.push(queues[i].shift());
        progress = true;
      }
    }
  }
  return out;
}

function objectiveOf(candidate, story) {
  if (story) {
    const parts = [];
    if (story.as_a) parts.push(`作为 ${story.as_a}`);
    if (story.i_want) parts.push(`我希望 ${story.i_want}`);
    if (story.so_that) parts.push(`以便 ${story.so_that}`);
    if (parts.length) return parts.join("，") + "。";
  }
  return candidate?.title ?? candidate?.id ?? "";
}

function acceptanceOf(story) {
  const raw = Array.isArray(story?.acceptance) ? story.acceptance : [];
  return raw.map((item, i) => {
    if (typeof item === "string") return { id: `A${i + 1}`, text: item };
    return {
      id: String(item?.id ?? `A${i + 1}`),
      given: item?.given ?? null,
      when: item?.when ?? null,
      expect: item?.then ?? null,
      ...(item?.text ? { text: item.text } : {}),
    };
  });
}

function packetIdFor(index) {
  return `pkt-${String(index + 1).padStart(3, "0")}`;
}

export function buildSprintPlan({
  repoRoot,
  candidates = [],
  blueprintIndex = new Map(),
  limit = 18,
  capacity = 18,
  sprintId = makeSprintId(),
  baseSha = null,
  now = Date.now(),
  scanStats = null,
  filters = null,
  worktreeRoot = null,
}) {
  const root = path.resolve(repoRoot);
  const selected = selectSprintCandidates(candidates, limit);
  const packets = selected.map((candidate, i) => {
    const bpId = candidate?.metadata?.blueprint ?? null;
    const storyId = candidate?.metadata?.storyId ?? null;
    const story = storyForCandidate(candidate, blueprintIndex);
    const id = packetIdFor(i);
    return {
      id,
      candidateId: candidate.id,
      title: candidate.title ?? candidate.id,
      source: candidate?.metadata?.source ?? (String(candidate.id).startsWith("change:") ? "active_change" : "blueprint_story"),
      blueprint: bpId,
      storyId,
      changeId: candidate?.metadata?.changeId ?? null,
      objective: objectiveOf(candidate, story),
      evidence: Array.isArray(candidate.evidence) ? candidate.evidence : [],
      scope: Array.isArray(candidate.scope) ? candidate.scope : [],
      acceptance: acceptanceOf(story),
      status: "queued",
      attempts: 0,
      sessionId: null,
      branch: `sprint/${sprintId}/${id}`,
      worktree: worktreeRoot ? path.join(worktreeRoot, "workbenches", id) : null,
      commitSha: null,
      changedFiles: [],
      summary: null,
      lastError: null,
      resultMarker: null,
      startedAt: null,
      finishedAt: null,
    };
  });
  const estimatedCapacity = Math.max(1, Math.min(18, Number(capacity) || 18));
  return {
    schema: SPRINT_SCHEMA,
    sprintId,
    repoRoot: root,
    baseSha,
    createdAt: now,
    updatedAt: now,
    status: packets.length ? "planned" : "empty",
    capacity: estimatedCapacity,
    worktreeRoot,
    filters: filters ?? null,
    scanStats: scanStats ?? null,
    stats: summarizeSprintPackets(packets),
    packets,
  };
}

export function summarizeSprintPackets(packets = []) {
  const byStatus = {};
  for (const p of Array.isArray(packets) ? packets : []) {
    const s = String(p?.status ?? "unknown");
    byStatus[s] = (byStatus[s] || 0) + 1;
  }
  return { total: Array.isArray(packets) ? packets.length : 0, byStatus };
}

export function refreshSprintStats(sprint) {
  sprint.stats = summarizeSprintPackets(sprint.packets);
  sprint.updatedAt = Date.now();
  return sprint;
}

export function buildPacketPrompt(packet, { sprint = null } = {}) {
  const lines = [];
  lines.push(`你是 Tide Fast Sprint 的一个执行会话，负责工作包 ${packet.id}。`);
  lines.push("");
  lines.push(`目标：${packet.title}`);
  if (packet.objective && packet.objective !== packet.title) lines.push(`用户故事：${packet.objective}`);
  if (sprint?.baseSha) lines.push(`仓库基线：${sprint.baseSha}`);
  lines.push("");
  lines.push("来源证据：");
  for (const e of packet.evidence ?? []) lines.push(`- ${e}`);
  if ((packet.acceptance ?? []).length) {
    lines.push("");
    lines.push("验收场景（来自蓝图）：");
    for (const a of packet.acceptance) {
      const parts = [];
      if (a.given) parts.push(`Given ${a.given}`);
      if (a.when) parts.push(`When ${a.when}`);
      if (a.expect) parts.push(`Then ${a.expect}`);
      lines.push(`- ${a.id}: ${parts.length ? parts.join("；") : (a.text ?? "")}`);
    }
  }
  lines.push("");
  lines.push("工作约束：");
  lines.push("- 只修改当前工作树中的代码与必要测试；不要 git push，不要切分支，不要合并。");
  lines.push("- 不要为了过关修改 product-blueprints/*.yaml 或历史归档来把故事标成 verified。");
  lines.push("- 先读相关实现/测试，做最小必要修改，并运行能跑的相关测试。");
  lines.push("- 如果缺少外部环境、凭据或真实依赖而无法完成，不要伪造完成；如实说明阻塞。");
  lines.push("");
  lines.push("结束时在文本末尾单独写一行：`SPRINT_RESULT: DONE` 或 `SPRINT_RESULT: BLOCKED`，并给出改动摘要与跑过的验证命令。");
  return lines.join("\n");
}

export function parseSprintResult(text) {
  const raw = String(text ?? "");
  const m = raw.match(/SPRINT_RESULT:\s*(DONE|BLOCKED)\b/i);
  const marker = m ? m[1].toUpperCase() : null;
  const summary = raw.replace(/\s+/g, " ").trim().slice(-600);
  return { marker, summary };
}

function quotaOfTurn(out) {
  if (!out) return null;
  if (out.result && typeof out.result === "object" && out.result.ok !== false) return quotaNoticeOf(out.result);
  return quotaNoticeInText([out.stderr, out.stdout, out.result?.text].filter(Boolean).join("\n"));
}

/**
 * Run one packet session, re-sending "继续" in the SAME ACP session when a quota
 * notice is returned. Pure-ish: turn/sleep/log are injectable for tests.
 */
export async function runSessionWithQuotaContinue({
  turn,
  prompt,
  sessionId = null,
  config = quotaContinueConfig(process.env),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log = () => {},
} = {}) {
  if (typeof turn !== "function") throw new Error("turn function is required");
  let sid = sessionId || null;
  let continues = 0;
  let out = await turn(prompt, { resume: sid });
  sid = out?.result?.sessionId || sid;
  let notice = quotaOfTurn(out);
  while (notice && continues < (Number(config?.max) || 0)) {
    if (Number(config?.delayMs) > 0) await sleep(Number(config.delayMs));
    continues += 1;
    log(`quota notice (${notice}) → same-session continue ${continues}/${config.max}`);
    out = await turn(QUOTA_CONTINUE_PROMPT, { resume: sid });
    sid = out?.result?.sessionId || sid;
    notice = quotaOfTurn(out);
  }
  return { ...out, sessionId: sid, quotaContinues: continues, quotaExhausted: Boolean(notice), quotaNotice: notice };
}

export function sprintBranchOf(sprintId, packetId) {
  return `sprint/${sprintId}/${packetId}`;
}

export function sprintIntegrationBranch(sprintId) {
  return `sprint/${sprintId}/integration`;
}

export function shortHash(text, len = 6) {
  return createHash("sha1").update(String(text ?? "")).digest("hex").slice(0, len);
}

export default {
  SPRINT_SCHEMA,
  buildSprintPlan,
  buildPacketPrompt,
  parseSprintResult,
  runSessionWithQuotaContinue,
  selectSprintCandidates,
  loadBlueprintIndex,
  readSprintRecord,
  saveSprintRecord,
  listSprintRecords,
  summarizeSprintPackets,
};
