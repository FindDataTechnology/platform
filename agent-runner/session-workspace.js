// 会话级能力挂载（Overlay Loader）—— execution-plane-decoupling P1 / 契约 C1。
//
// 分层前提：能力是**制品**（带 digest），会话是**调度单元**，harness 是**声明式制品**（harness/1，
// 见 lib/harness-artifact.js）——按会话以 ACP 拉起、release 即销毁；warm 池只是可缩到 0 的缓存
// （agent-runner/session-plane/pool.js 的 shrinkToTarget / reapIdle）。
// 一个 ACP 进程（按会话拉起后）本来就支持多会话（`session/new {cwd}`，每会话独立子进程与 transcript），
// 所以「把能力挂到一个正在运转的 ACP 进程上」不需要每 agent 一套进程，也不需要重写
// materializer：同一份 `materializeAcpWorkspace` 换一个 workspace 根即可。
//
// 这个模块只做三件事：
//   1. 给一个会话算一个独占的 workspace 目录（`<homeRoot>/sessions/<sid>`）；
//   2. 把该会话声明的能力（persona/skills/modules/mcp）物化进这个目录，并把
//      **能力 digest** 写成可核对的记录（`.facet-ability.json`）—— 同 pid 的两个会话
//      挂不同 digest 是 A1 场景的判据；
//   3. 只回收自己这棵子树（`dispose`），绝不碰别人的会话目录。
//
// 反目标（写死在代码里，避免以后又走回每 agent 一套进程的巨石路径）：
//   - 不在这里 spawn 任何进程；进程与槽位归 manager 的 warm pool（缓存，可缩到 0）；
//   - 不做能力缓存淘汰策略（那是调度层的事），只保证「同 digest 复用、不同 digest 各自成树」。
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { acpLandingFor, materializeAcpWorkspace } from "./compose-acp.js";
import { SKILL_CACHE_DIRNAME } from "./skill-cache.js";

export const SESSION_ABILITY_FILE = ".facet-ability.json";

// 会话 id 直接变成路径的一段：只接受安全字符集，`..`、"//" 一律拒绝。
const SAFE_SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export function isSafeSessionId(sessionId) {
  const id = String(sessionId ?? "");
  if (!SAFE_SESSION_ID.test(id)) return false;
  if (id.includes("..") || id.includes("/") || id.includes("\\")) return false;
  return true;
}

function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

// 一个能力的 digest = 名字 + 正文的规范化摘要。正文取材料，不取 mtime/mode，
// 这样同一份能力在不同机器上算出的 digest 相同（可以当制品坐标用）。
export function skillDigest(skillPath, skillContents) {
  const raw = skillContents?.[skillPath];
  const tree = typeof raw === "string" ? { body: raw } : raw;
  const body = typeof tree?.body === "string" ? tree.body : null;
  if (body === null) return null; // 缺内容不能算出「像样的」digest，交回调用方报错
  const files = tree?.files && typeof tree.files === "object"
    ? Object.keys(tree.files).sort().map((name) => [name, sha256(String(tree.files[name]))])
    : [];
  return sha256(JSON.stringify({ body: sha256(body), files }));
}

// 一个会话整体能力的 digest：按声明的 skills 排序后取 (name, digest, persona) 的摘要。
// persona 参与摘要 —— 换 persona 也是换能力，不能因为技能没动就复用旧树。
export function abilityDigest({ skills = [], skillContents = {}, persona = null } = {}) {
  const rows = [...skills].map(String).sort().map((skillPath) => {
    const name = skillPath.split("/").pop();
    return [skillPath, name, skillDigest(skillPath, skillContents)];
  });
  return sha256(JSON.stringify({ persona: persona == null ? null : sha256(String(persona)), skills: rows }));
}

export function sessionWorkspaceDir({ homeRoot, sessionId }) {
  if (!homeRoot) throw new Error("sessionWorkspaceDir requires homeRoot");
  if (!isSafeSessionId(sessionId)) {
    const err = new Error(`SESSION_ID_UNSAFE: ${JSON.stringify(String(sessionId).slice(0, 80))} cannot address a session workspace`);
    err.code = "SESSION_ID_UNSAFE";
    throw err;
  }
  return path.join(homeRoot, "sessions", String(sessionId));
}

function abilityRecord(workspace) {
  try {
    const raw = JSON.parse(readFileSync(path.join(workspace, SESSION_ABILITY_FILE), "utf8"));
    if (raw && typeof raw === "object" && typeof raw.digest === "string") return raw;
  } catch { /* 没有记录 = 没有可复用的树 */ }
  return null;
}

// 物化一个会话的能力树。返回 { workspace, digest, skills, reused, record, dispose }。
// `reused: true` 表示同 digest 的树已存在，没有再写一遍（冷启动省时间，行为不变）。
export function openSessionAbility({
  homeRoot,
  sessionId,
  entry,
  skillContents = {},
  harnessName,
  memoryDiscipline = null,
  skillCacheRoot = null,
  log = console,
} = {}) {
  const workspace = sessionWorkspaceDir({ homeRoot, sessionId });
  const descriptor = entry?.metadata ?? {};
  const persona = descriptor.persona || entry?.name || null;
  const skills = (descriptor.skills ?? []).map(String);
  const digest = abilityDigest({ skills, skillContents, persona });

  // 技能树按内容寻址（任务 2.5）：同 homeRoot 下的会话共用 `<homeRoot>/ability-cache`，
  // 同内容的技能只落一份字节，其余会话是硬链；显式传 skillCacheRoot 可覆盖（测试用）。
  const cacheRoot = skillCacheRoot ?? path.join(homeRoot, SKILL_CACHE_DIRNAME);

  const existing = abilityRecord(workspace);
  if (existing && existing.digest === digest && existing.harness === harnessName) {
    return {
      workspace,
      digest,
      skills: existing.skills ?? [],
      reused: true,
      record: existing,
      dispose: () => disposeSessionWorkspace(workspace),
    };
  }

  // 同一个会话目录换成另一份能力时，先把这个平台的树清掉：materializer 只删
  // 自己 manifest 里登记过的子目录，能力被移除后残留的旧技能目录会继续被 harness
  // 读到——那正是「声明了 A 却跑成 B」这一类静默偏差。
  // 会话目录整棵都是平台产物（没有任何人在这里手写），所以换能力时整棵重建是安全的。
  if (existing && existing.digest !== digest) rmSync(workspace, { recursive: true, force: true });

  const spec = materializeAcpWorkspace({
    homeRoot,
    agentKey: sessionId,
    workspaceDir: workspace,
    entry,
    skillContents,
    harnessName,
    memoryDiscipline,
    skillCacheRoot: cacheRoot,
    log,
  });

  const landed = [];
  const landing = acpLandingFor(harnessName);
  const skillsDir = spec?.layout && landing?.skillsDir ? path.join(workspace, landing.skillsDir) : null;
  for (const skillPath of skills) {
    const name = skillPath.split("/").pop();
    landed.push({ name, digest: skillDigest(skillPath, skillContents) });
  }
  // 规格要求 `.facet-skills.json` 写 `{name,digest}`（契约 C1 的落点证据）：
  // materializer 写完名字数组后由这里升级成带 digest 的记录，清点仍按名字读。
  if (skillsDir && landed.length > 0) {
    mkdirSync(skillsDir, { recursive: true });
    writeFileSync(path.join(skillsDir, ".facet-skills.json"), JSON.stringify(landed, null, 2));
  }
  const record = {
    version: 1,
    sessionId: String(sessionId),
    harness: harnessName ?? null,
    digest,
    persona: persona == null ? null : sha256(String(persona)),
    skills: landed,
    skillsDir,
    contextLanding: spec?.contextLanding ?? null,
    skillCache: spec?.skillCache ?? null,
    materializedAt: new Date().toISOString(),
  };
  mkdirSync(workspace, { recursive: true });
  writeFileSync(path.join(workspace, SESSION_ABILITY_FILE), JSON.stringify(record, null, 2));

  return {
    workspace,
    digest,
    skills: landed,
    reused: false,
    record,
    dispose: () => disposeSessionWorkspace(workspace),
  };
}

// 只回收 `<homeRoot>/sessions/<sid>` 这一棵子树；`ws/` 下按 agentKey 的老树不在管辖内。
export function disposeSessionWorkspace(workspace) {
  if (!workspace || !path.isAbsolute(workspace)) return false;
  if (path.basename(path.dirname(workspace)) !== "sessions") return false;
  rmSync(workspace, { recursive: true, force: true });
  return true;
}

// 核对一棵已物化的树是不是仍然是它声称的那份能力（A1 判据：同 pid 两个会话各自的 digest 必须自证）。
export function assertSessionAbility({ workspace, expectDigest }) {
  const record = abilityRecord(workspace);
  if (!record) {
    const err = new Error(`SESSION_ABILITY_MISSING: ${workspace} carries no ${SESSION_ABILITY_FILE}`);
    err.code = "SESSION_ABILITY_MISSING";
    throw err;
  }
  if (expectDigest && record.digest !== expectDigest) {
    const err = new Error(`SESSION_ABILITY_MISMATCH: ${workspace} is ${record.digest}, expected ${expectDigest}`);
    err.code = "SESSION_ABILITY_MISMATCH";
    throw err;
  }
  return record;
}
