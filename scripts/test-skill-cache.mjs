#!/usr/bin/env node
// execution-plane-decoupling 任务 2.5 的判据脚本：技能树内容寻址缓存 + 只读硬链。
//
// 判的是什么：
//   1. 同一份技能在两个会话里只落一份字节 —— 两棵会话树里的 SKILL.md 是同一个 inode；
//   2. 缓存坐标是内容的函数 —— 正文 / frontmatter / 辅助文件 / 名字任一项变了就换 key；
//   3. 链接后的文件只读 —— 就地改写必须失败（硬链共享 inode，静默改写会串台）；
//   4. 缓存条目按 `exports/<name>@<digest>` 落盘，第二次命中不重建；
//   5. 平台命名空间（sessions/、exports/）不被 orphanHomes 当成「孤儿 agent home」。
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  skillCacheEntryDir,
  skillCacheKey,
  landSkillFromCache,
  SKILL_CACHE_DIRNAME,
} from "../agent-runner/skill-cache.js";
import { EXPORTS_NAMESPACE, SESSIONS_NAMESPACE } from "../agent-runner/home-namespaces.js";
import { openSessionAbility } from "../agent-runner/session-workspace.js";
import { orphanHomes } from "../agent-runner/orphan-homes.js";

const checks = [];
const check = (name, fn) => checks.push({ name, fn });
const log = { log() {}, warn() {}, error: console.error };

const ROOT = mkdtempSync(path.join(tmpdir(), "skill-cache-"));

const TREE = {
  body: "# alpha-skill\n\nalpha body\n",
  description: "alpha skill",
  frontmatter: { name: "alpha-skill", description: "alpha skill" },
  files: { "scripts/run.sh": "#!/bin/sh\necho alpha\n", "ref/notes.md": "notes v1" },
};

const entryFor = (skills) => ({
  name: "agent-cache",
  metadata: { persona: "p", skills, mcpServers: [], workspace: { enabled: false } },
});

check("缓存坐标是内容的函数：正文/frontmatter/辅助文件/名字任一变化都换 key", () => {
  const base = skillCacheKey("alpha-skill", TREE);
  assert.match(base, /^[0-9a-f]{64}$/);
  assert.equal(skillCacheKey("alpha-skill", { ...TREE }), base, "same content must hash the same");
  assert.notEqual(skillCacheKey("alpha-skill", { ...TREE, body: TREE.body + "x" }), base, "body change → new key");
  assert.notEqual(
    skillCacheKey("alpha-skill", { ...TREE, frontmatter: { ...TREE.frontmatter, description: "changed" } }),
    base, "frontmatter change → new key",
  );
  assert.notEqual(
    skillCacheKey("alpha-skill", { ...TREE, files: { ...TREE.files, "ref/notes.md": "notes v2" } }),
    base, "aux file content change → new key",
  );
  assert.notEqual(skillCacheKey("beta-skill", TREE), base, "name change → new key");
  assert.equal(skillCacheKey("alpha-skill", { description: "no body" }), null, "missing body has no key");
  // 坐标校验：未知 key / 不安全名字被拒
  assert.throws(() => skillCacheEntryDir({ cacheRoot: ROOT, skillName: "alpha-skill", key: "not-a-key" }), /SKILL_CACHE_KEY_INVALID/);
  assert.throws(() => skillCacheEntryDir({ cacheRoot: ROOT, skillName: "../escape", key: base }), /SKILL_CACHE_NAME_INVALID/);
  assert.equal(
    skillCacheEntryDir({ cacheRoot: "/cache", skillName: "alpha-skill", key: base }),
    path.join("/cache", `alpha-skill@${base}`),
  );
});

check("同 ability 两个会话：SKILL.md 与辅助文件是同一 inode，缓存只建一次", () => {
  const homeRoot = path.join(ROOT, "two-sessions");
  const skillPath = "packs/p1/alpha-skill";
  const first = openSessionAbility({
    homeRoot, sessionId: "sess-a", entry: entryFor([skillPath]), skillContents: { [skillPath]: TREE }, harnessName: "claude-code", log,
  });
  const second = openSessionAbility({
    homeRoot, sessionId: "sess-b", entry: entryFor([skillPath]), skillContents: { [skillPath]: TREE }, harnessName: "claude-code", log,
  });

  assert.equal(first.record.skillCache.builds, 1, "first session builds the cache entry");
  assert.equal(first.record.skillCache.hits, 0);
  assert.equal(second.record.skillCache.builds, 0, "second session must not rebuild");
  assert.equal(second.record.skillCache.hits, 1);
  assert.equal(second.record.skillCache.entries[0].key, first.record.skillCache.entries[0].key);
  assert.equal(second.record.skillCache.copied, 0, "hardlinks only — no copy fallback");

  const entryDir = path.join(homeRoot, SKILL_CACHE_DIRNAME, `alpha-skill@${first.record.skillCache.entries[0].key}`);
  assert.equal(SKILL_CACHE_DIRNAME, EXPORTS_NAMESPACE);
  assert.ok(existsSync(path.join(entryDir, "SKILL.md")), `cache entry must exist at ${entryDir}`);

  for (const file of ["SKILL.md", "scripts/run.sh", "ref/notes.md"]) {
    const pa = path.join(first.workspace, ".claude", "skills", "alpha-skill", file);
    const pb = path.join(second.workspace, ".claude", "skills", "alpha-skill", file);
    const pc = path.join(entryDir, file);
    assert.ok(existsSync(pa) && existsSync(pb), `${file} lands in both sessions`);
    assert.equal(statSync(pa).ino, statSync(pb).ino, `${file}: the two sessions share one inode`);
    assert.equal(statSync(pa).ino, statSync(pc).ino, `${file}: session file is the cache inode`);
    assert.ok(statSync(pa).nlink >= 3, `${file}: at least cache + 2 sessions link to it`);
    assert.equal(readFileSync(pa, "utf8"), readFileSync(pb, "utf8"));
  }
  assert.ok(readFileSync(path.join(first.workspace, ".claude", "skills", "alpha-skill", "SKILL.md"), "utf8").includes("alpha body"));
});

check("链接后的技能只读：就地改写必须失败", () => {
  const homeRoot = path.join(ROOT, "readonly");
  const skillPath = "packs/p1/alpha-skill";
  const opened = openSessionAbility({
    homeRoot, sessionId: "sess-ro", entry: entryFor([skillPath]), skillContents: { [skillPath]: TREE }, harnessName: "claude-code", log,
  });
  const skillFile = path.join(opened.workspace, ".claude", "skills", "alpha-skill", "SKILL.md");
  assert.equal(statSync(skillFile).mode & 0o222, 0, "skill file must not carry write bits");
  assert.throws(() => writeFileSync(skillFile, "tampered"), (err) => ["EACCES", "EPERM"].includes(err.code));
  assert.equal(readFileSync(skillFile, "utf8").includes("alpha body"), true, "content intact after failed write");
});

check("换内容 = 换条目：旧条目留在缓存里，新会话挂到新 inode；dispose 后重新命中缓存", () => {
  const homeRoot = path.join(ROOT, "reuse");
  const skillPath = "packs/p1/alpha-skill";
  const changed = { ...TREE, body: "# alpha-skill\n\nv2 body\n" };
  const v1 = openSessionAbility({
    homeRoot, sessionId: "s-old", entry: entryFor([skillPath]), skillContents: { [skillPath]: TREE }, harnessName: "claude-code", log,
  });
  const v2 = openSessionAbility({
    homeRoot, sessionId: "s-new", entry: entryFor([skillPath]), skillContents: { [skillPath]: changed }, harnessName: "claude-code", log,
  });
  assert.equal(v1.record.skillCache.builds, 1);
  assert.equal(v2.record.skillCache.builds, 1, "a different body is a different entry");
  assert.notEqual(v1.record.skillCache.entries[0].key, v2.record.skillCache.entries[0].key);
  const f1 = path.join(v1.workspace, ".claude", "skills", "alpha-skill", "SKILL.md");
  const f2 = path.join(v2.workspace, ".claude", "skills", "alpha-skill", "SKILL.md");
  assert.notEqual(statSync(f1).ino, statSync(f2).ino);
  assert.ok(readFileSync(f1, "utf8").includes("alpha body"), "v1 stays intact");
  assert.ok(readFileSync(f2, "utf8").includes("v2 body"), "v2 landed");
  assert.ok(existsSync(path.join(homeRoot, SKILL_CACHE_DIRNAME, `alpha-skill@${v1.record.skillCache.entries[0].key}`)), "old entry kept");

  // 回收会话树之后，缓存条目仍在；再开同一会话就是 hit，不再 build
  v2.dispose();
  assert.equal(existsSync(v2.workspace), false);
  assert.ok(existsSync(path.join(homeRoot, SKILL_CACHE_DIRNAME, `alpha-skill@${v2.record.skillCache.entries[0].key}`)));
  const again = openSessionAbility({
    homeRoot, sessionId: "s-new", entry: entryFor([skillPath]), skillContents: { [skillPath]: changed }, harnessName: "claude-code", log,
  });
  assert.equal(again.record.skillCache.builds, 0);
  assert.equal(again.record.skillCache.hits, 1);
  assert.ok(readFileSync(path.join(again.workspace, ".claude", "skills", "alpha-skill", "SKILL.md"), "utf8").includes("v2 body"));
});

check("landSkillFromCache 直接调用：build → hit，返回结构自证", () => {
  const cacheRoot = path.join(ROOT, "direct-cache");
  const dirA = path.join(ROOT, "direct-a");
  const dirB = path.join(ROOT, "direct-b");
  const one = landSkillFromCache({ cacheRoot, skillName: "alpha-skill", dir: dirA, tree: TREE, log });
  const two = landSkillFromCache({ cacheRoot, skillName: "alpha-skill", dir: dirB, tree: TREE, log });
  assert.equal(one.cache, "built");
  assert.equal(two.cache, "hit");
  assert.ok(two.linked >= 3, `expected ≥3 linked files, got ${two.linked}`);
  assert.equal(two.copied, 0);
  assert.equal(statSync(path.join(dirA, "SKILL.md")).ino, statSync(path.join(dirB, "SKILL.md")).ino);
  assert.throws(() => landSkillFromCache({ cacheRoot, skillName: "alpha-skill", dir: dirA, tree: { description: "x" }, log }), /no body/);
  try { chmodSync(path.join(dirA, "SKILL.md"), 0o644); } catch { /* best effort cleanup */ }
});

check("orphanHomes 不把平台命名空间（sessions/、exports/）当成孤儿 agent home", () => {
  const homeRoot = path.join(ROOT, "orphans");
  const skillPath = "packs/p1/alpha-skill";
  openSessionAbility({
    homeRoot, sessionId: "s-live", entry: entryFor([skillPath]), skillContents: { [skillPath]: TREE }, harnessName: "claude-code", log,
  });
  assert.ok(existsSync(path.join(homeRoot, SESSIONS_NAMESPACE, "s-live")));
  assert.ok(existsSync(path.join(homeRoot, EXPORTS_NAMESPACE)));
  // 一个真的孤儿 home（老形态 <homeRoot>/<agentKey>）
  const realOrphan = path.join(homeRoot, "stale-agent");
  mkdirSync(realOrphan, { recursive: true });
  const orphans = orphanHomes({ homeRoot, servedKeys: [], retained: [] });
  const keys = orphans.map((o) => o.key);
  assert.equal(keys.includes(SESSIONS_NAMESPACE), false, `sessions/ must not be an orphan home: ${keys}`);
  assert.equal(keys.includes(EXPORTS_NAMESPACE), false, `exports/ must not be an orphan home: ${keys}`);
  assert.ok(keys.includes("stale-agent"), `a real orphan agent home is still reported: ${keys}`);
});

let failed = 0;
for (const { name, fn } of checks) {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`not ok - ${name}\n  ${err?.stack || err}`);
  }
}
try { rmSync(ROOT, { recursive: true, force: true }); } catch { /* best effort */ }
if (failed > 0) {
  console.error(`\n${failed}/${checks.length} checks failed`);
  process.exit(1);
}
console.log(`\n${checks.length}/${checks.length} checks passed`);
