// 技能树的内容寻址缓存（execution-plane-decoupling 任务 2.5 / 契约 C1）。
//
// 问题很具体：会话级能力挂载让同一份能力在 N 个会话里各写一遍。10 个会话用同一个
// 能力 = 10 份 SKILL.md 副本，磁盘与冷启动时间都乘以 N，而这 N 份字节完全相同。
//
// 做法：技能树按「内容」寻址——cache key = 名字 + 正文 + frontmatter + 辅助文件的摘要，
// 第一次写到 `<homeRoot>/exports/<name>@<key>/`，之后每个会话的目录里放**硬链**，
// 不再复制字节。同一个 key 在磁盘上只存在一份，inode 也就一份（判据：两个会话树里
// 的 SKILL.md inode 相同）。
//
// 边界（写死在代码里）：
//   - 缓存的是**只读制品**。硬链共享 inode，所以链接后的文件置 0444：谁想就地改写会
//     失败，而不是把别的会话的能力一起改掉。要换内容就换 key。
//   - 缓存目录本身不做淘汰（那是调度层/GC 的事），这里只保证「构建一次、原子可见」。
//   - 构建走 `writeSkillTree`（与 dsh home 同一个写入器），所以缓存里的字节和直接物化
//     出来的字节逐字节一致——缓存不是另一套格式。
import { createHash } from "node:crypto";
import {
  chmodSync, copyFileSync, linkSync, lstatSync, mkdirSync, readdirSync,
  readlinkSync, renameSync, rmSync, symlinkSync,
} from "node:fs";
import path from "node:path";
import { writeSkillTree } from "../skill-materialize.js";
import { EXPORTS_NAMESPACE } from "./home-namespaces.js";

// 缓存根目录名（在 ACP home 下，与会话树 `sessions/` 平级）。
export const SKILL_CACHE_DIRNAME = EXPORTS_NAMESPACE;

// 硬链失败时退回复制：跨设备（EXDEV）、文件系统不支持硬链（EPERM/EOPNOTSUPP）、
// 权限受限（EACCES）。退回复制仍然正确，只是回到「一份字节一份盘」的老代价。
const HARDLINK_FALLBACK = new Set(["EXDEV", "EPERM", "EACCES", "ENOSYS", "EOPNOTSUPP", "EMLINK"]);

function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

// 一个技能树的缓存坐标。必须把**影响落盘字节**的东西都算进来：名字（目录名）、
// 正文、frontmatter（会被重新渲染进 SKILL.md）、辅助文件（名字 + 内容）。
// 不取 mtime/mode：同一份内容在不同机器上算出的 key 必须相同。
export function skillCacheKey(skillName, tree) {
  const body = typeof tree?.body === "string" ? tree.body : null;
  if (body === null) return null; // 缺正文算不出坐标，交回调用方报错
  const files = tree?.files && typeof tree.files === "object"
    ? Object.keys(tree.files).sort().map((name) => [name, sha256(String(tree.files[name]))])
    : [];
  const fm = tree?.frontmatter && typeof tree?.frontmatter === "object" ? tree.frontmatter : null;
  return sha256(JSON.stringify({
    name: String(skillName),
    body: sha256(body),
    description: typeof tree?.description === "string" ? sha256(tree.description) : null,
    frontmatter: fm === null ? null : sha256(JSON.stringify(fm)),
    files,
  }));
}

// 条目目录名是 `<name>@<key>`：name 只是给人看的坐标前缀，key 才是身份。
// name 来自能力声明的技能名（已是会话树里的目录名），这里再挡一次路径分隔符，
// 防止一个带 `/` 或 `..` 的名字把条目写出缓存根。
const SAFE_SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/;

export function skillCacheEntryDir({ cacheRoot, skillName, key }) {
  if (!cacheRoot) throw new Error("skillCacheEntryDir requires cacheRoot");
  if (typeof key !== "string" || !/^[0-9a-f]{64}$/.test(key)) {
    throw new Error(`SKILL_CACHE_KEY_INVALID: ${JSON.stringify(String(key).slice(0, 80))}`);
  }
  if (!SAFE_SKILL_NAME.test(String(skillName ?? ""))) {
    throw new Error(`SKILL_CACHE_NAME_INVALID: ${JSON.stringify(String(skillName).slice(0, 80))}`);
  }
  return path.join(cacheRoot, `${skillName}@${key}`);
}

// 把缓存条目里的文件树硬链到 `dir`。返回 {linked, copied, symlinked}。
// 目标目录里已有的同名内容会被覆盖：会话树整棵是平台产物，没有人在里面手写。
function cloneTree(srcDir, dstDir) {
  const stats = { linked: 0, copied: 0, symlinked: 0 };
  mkdirSync(dstDir, { recursive: true });
  for (const name of readdirSync(srcDir)) {
    const src = path.join(srcDir, name);
    const dst = path.join(dstDir, name);
    const st = lstatSync(src);
    if (st.isDirectory()) {
      const sub = cloneTree(src, dst);
      stats.linked += sub.linked;
      stats.copied += sub.copied;
      stats.symlinked += sub.symlinked;
      continue;
    }
    rmSync(dst, { force: true });
    if (st.isSymbolicLink()) {
      try {
        symlinkSync(readlinkSync(src), dst);
        stats.symlinked += 1;
      } catch {
        copyFileSync(src, dst);
        stats.copied += 1;
      }
      continue;
    }
    try {
      linkSync(src, dst);
      stats.linked += 1;
    } catch (err) {
      if (!HARDLINK_FALLBACK.has(err?.code)) throw err;
      copyFileSync(src, dst);
      stats.copied += 1;
    }
  }
  return stats;
}

// 只读化：技能树是制品，硬链共享 inode —— 就地改写会连带改掉别的会话。
// 置 0444 让这种写失败（拿到的 EACCES 是显式的），而不是静默串台。
function freezeTree(dir) {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = lstatSync(p);
    if (st.isDirectory()) { freezeTree(p); continue; }
    if (st.isFile() && (st.mode & 0o222) !== 0) chmodSync(p, 0o444);
  }
}

// 缓存条目构建：先在同层的 .tmp 里写完整，再 rename 成正式 key。
// rename 是原子的，所以并发的第二个构建者要么看到成品、要么自己的 tmp 被丢——
// 任何时刻别的会话都不会读到写了一半的技能树。
function buildEntry({ cacheRoot, key, skillName, tree }) {
  const entry = skillCacheEntryDir({ cacheRoot, skillName, key });
  mkdirSync(path.dirname(entry), { recursive: true });
  const tmp = path.join(cacheRoot, ".tmp", `${key}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(tmp, { recursive: true });
  try {
    writeSkillTree(tmp, {
      name: skillName,
      description: tree.description,
      content: tree.body,
      frontmatter: tree.frontmatter,
      files: tree.files,
    });
    try {
      renameSync(tmp, entry);
      return entry;
    } catch (err) {
      // 另一个构建者先落地了：content-addressed，内容必然相同，用它的就行。
      if (lstatSync(entry, { throwIfNoEntry: false }) !== undefined) return entry;
      throw err;
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// 把一个技能落进会话树：命中缓存就硬链，没命中就先建缓存再硬链。
// 返回 {dir, key, cache: "hit"|"built", linked, copied, symlinked}。
export function landSkillFromCache({ cacheRoot, skillName, dir, tree, log = console }) {
  const key = skillCacheKey(skillName, tree);
  if (key === null) {
    throw new Error(`skill content unavailable for ${skillName} (no body)`);
  }
  const entry = skillCacheEntryDir({ cacheRoot, skillName, key });
  let cache = "hit";
  if (lstatSync(entry, { throwIfNoEntry: false }) === undefined) {
    buildEntry({ cacheRoot, key, skillName, tree });
    cache = "built";
  }
  mkdirSync(dir, { recursive: true });
  const stats = cloneTree(entry, dir);
  freezeTree(dir);
  if (stats.copied > 0 && log?.warn) {
    log.warn(`[agent-runner] skill '${skillName}' fell back to copy (${stats.copied} file(s)): hardlink unavailable on ${cacheRoot}`);
  }
  return { dir, key, cache, ...stats };
}
