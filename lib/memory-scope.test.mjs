// memory-scope 红绿对照 —— 数据表 + 纯解析（真文件系统，不 mock）
//
// 挡的形态：岗位没映射（隔离开了但没人拿到范围）、未知岗位回落成空（判不出
// 方向≠不给资料）、回滚开关返回了个假对象（字节等价不成立）、白名单写死一个
// 真实库里不存在的域（判据在真实数据上触发不了——永远滤不出东西还永远绿）。
//
// Run: node --test lib/memory-scope.test.mjs

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";

const { scopeForRole, loadScopeMap, SCOPE_MAP_PATH, MEMORY_SCOPE_ENV_FLAG } = await import("./memory-scope.js");
const { TIDE_PERMISSION_ROLES } = await import("../server/tide-topology.js");

const REPO = path.resolve(import.meta.dirname, "..");
const map = loadScopeMap({ root: REPO });

test("数据表在场，且七岗位全部有映射（唯一真源=topology 的岗位表）", () => {
  assert.ok(map, `${SCOPE_MAP_PATH} 应存在`);
  for (const role of TIDE_PERMISSION_ROLES) {
    const scope = scopeForRole(role, { map, env: {} });
    assert.equal(scope.known, true, `${role} 应有映射`);
    assert.equal(scope.project, `d/tide-coding-roles/${role}`, `${role} member project 形状`);
    assert.ok(scope.knowledgePaths.length > 0, `${role} 应有知识域（known 岗位不许空）`);
    for (const g of scope.sharedGrants) {
      assert.equal(g.kind, "pack");
      assert.ok(["r", "rw"].includes(g.mode), `${role} grant mode 只认 r/rw，实测 ${g.mode}`);
    }
  }
});

test("--role 短词与 pack agent id 解析同一条目（不靠调用方拼前缀）", () => {
  for (const short of ["implementer", "reviewer", "verifier", "steward", "proposer", "dispatcher", "operator"]) {
    assert.deepEqual(scopeForRole(short, { map, env: {} }), scopeForRole(`tide-${short}`, { map, env: {} }), short);
  }
});

test("未知 role 回落全库（known:false、knowledgePaths 空=不过滤），不回落空资料", () => {
  const scope = scopeForRole("tide-astronaut", { map, env: {} });
  assert.equal(scope.known, false);
  assert.equal(scope.project, null);
  assert.deepEqual(scope.knowledgePaths, []);
  assert.deepEqual(scope.sharedGrants, []);
});

test(`回滚开关 ${MEMORY_SCOPE_ENV_FLAG}=0 返回 null（调用侧字节等价的前提）`, () => {
  assert.equal(scopeForRole("tide-implementer", { map, env: { [MEMORY_SCOPE_ENV_FLAG]: "0" } }), null);
  assert.equal(scopeForRole("tide-astronaut", { map, env: { [MEMORY_SCOPE_ENV_FLAG]: "0" } }), null);
  // 其他值不触发回滚——只有字面 "0" 是开关。
  assert.equal(scopeForRole("tide-implementer", { map, env: { [MEMORY_SCOPE_ENV_FLAG]: "1" } }).known, true);
});

test("数据表缺位 → null（未声明不等于炸）；坏 JSON / 缺 roles → 抛", () => {
  const empty = mkdtempSync(path.join(tmpdir(), "scope-empty-"));
  try {
    assert.equal(loadScopeMap({ root: empty }), null);
    mkdirSync(path.join(empty, "fleet-packs/tide/tide-coding-roles"), { recursive: true });
    writeFileSync(path.join(empty, SCOPE_MAP_PATH), "{oops");
    assert.throws(() => loadScopeMap({ root: empty }));
    writeFileSync(path.join(empty, SCOPE_MAP_PATH), "{}");
    assert.throws(() => loadScopeMap({ root: empty }));
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

// ── 负例（criterion-must-fire-on-real-data）：白名单不许写死不存在的域 ──────
// 真库里每条前缀至少命中一个 .md；命中不了 = 该岗位永远滤不出东西，
// 判据在真实数据上触发不了却每次都绿。
function workspaceLibraries() {
  // 与 lib/context-priming.js 的 resolveLibraries 同形：facts/、docs/ 是仓相邻兄弟。
  return ["facts", "docs"].map((name) => ({ name, root: path.resolve(REPO, "..", name) }));
}

function mdFilesUnder(root) {
  const out = [];
  const stack = [root];
  while (stack.length > 0 && out.length < 20000) {
    const dir = stack.pop();
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!ent.name.startsWith(".")) stack.push(full);
      } else if (ent.isFile() && ent.name.toLowerCase().endsWith(".md")) {
        out.push(full);
      }
    }
  }
  return out;
}

const libraries = workspaceLibraries();
const workspacePresent = libraries.every((lib) => existsSync(lib.root));

test(
  "真实库负例：每条 knowledgePath 前缀在 facts/ 或 docs/ 至少命中一个真实文件",
  { skip: workspacePresent ? false : "workspace-only: 无 ../facts 与 ../docs 兄弟树（单仓检出），本负例未验到" },
  () => {
    const real = [];
    for (const lib of libraries) {
      for (const full of mdFilesUnder(lib.root)) {
        real.push(`${lib.name}/${path.relative(lib.root, full).split(path.sep).join("/")}`);
      }
    }
    assert.ok(real.length > 0, "真实库应有 .md 文件");
    const dead = [];
    for (const [role, entry] of Object.entries(map.roles)) {
      for (const prefix of entry.knowledgePaths ?? []) {
        if (!real.some((source) => source.startsWith(prefix))) dead.push(`${role}: ${prefix}`);
      }
    }
    assert.deepEqual(dead, [], `白名单里写死了真实库不存在的域：\n${dead.join("\n")}`);
  },
);
