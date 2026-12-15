// facet-runtime 包判据（acceptance: runtime-package-curates-the-shared-face）。
//
// 导出清单不手写：本测试从全仓真实 import 点重算「两侧消费方实际用到的符号
// 并集」，再逐条断言包导出了它。手写清单只能证明我抄对了自己的记忆；重算能
// 让「新消费者用了一个包里没有的符号」当场变红。
//
// 空转守卫（criterion-must-fire）：扫描若坏掉（正则失配 / 路径算错），
// 「每个符号都存在」会因零个符号而平凡为真。故断言每个模块都真有外部消费者、
// 并集总量不低于实测下界——扫描见零即红。

import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
// 本包自身绝不能算消费方：包里的 re-export 行会把并集变成「包里有什么就算
// 消费什么」的自证循环。只跳本包目录，别跳整个 packages/——别的包正是真消费方。
const SELF = path.dirname(HERE);

// 共享面七模块（change facet-own-repo 1.1）：facet 与 paas 两侧都要。
const SHARED = {
  "wave-ledger": "lib/wave-ledger.js",
  "tide-task-card": "server/tide-task-card.js",
  "tide-gate": "server/tide-gate.js",
  "tide-task-fields": "server/tide-task-fields.js",
  "turn-claim": "lib/turn-claim.js",
  session: "server/session.js",
  "logto-auth": "server/logto-auth.js",
};
const BY_PATH = Object.fromEntries(Object.entries(SHARED).map(([k, v]) => [v, k]));

const SKIP_DIRS = new Set(["node_modules", ".git", "openspec", "tmp", ".pi", ".claude", "dist", "data"]);

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function exportedNames(absFile) {
  const src = readFileSync(absFile, "utf8");
  const names = new Set();
  for (const m of src.matchAll(/export\s+(?:async\s+)?(?:function|const|let|class|var)\s+([A-Za-z_$][\w$]*)/g)) names.add(m[1]);
  for (const m of src.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of m[1].split(",")) {
      const t = part.trim();
      if (!t) continue;
      const [local, as] = t.split(/\s+as\s+/);
      names.add((as || local).trim());
    }
  }
  return names;
}

// import/export 子句 → 具名符号 + namespace 绑定
function clauseOf(clause) {
  const names = []; // {name, isDefault}
  const ns = [];
  const c = clause.trim();
  const brace = c.indexOf("{");
  const head = (brace === -1 ? c : c.slice(0, brace)).trim();
  for (const part of head.split(",")) {
    const t = part.trim();
    if (!t) continue;
    if (/^\*\s+as\s+/.test(t)) ns.push(t.replace(/^\*\s+as\s+/, "").trim());
    else if (/^[A-Za-z_$][\w$]*$/.test(t)) names.push({ name: "default", isDefault: true });
  }
  if (brace !== -1) {
    const body = c.slice(brace + 1, c.lastIndexOf("}"));
    for (const part of body.split(",")) {
      const t = part.trim();
      if (!t) continue;
      const local = t.split(/\s+as\s+/)[0].trim();
      if (/^[A-Za-z_$][\w$]*$/.test(local)) names.push({ name: local, isDefault: false });
    }
  }
  return { names, ns };
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name) || entry.name.startsWith("dist")) continue;
    const p = path.join(dir, entry.name);
    if (p === SELF) continue;
    if (entry.isDirectory()) walk(p, out);
    else if (/\.(m?js|cjs|tsx?)$/.test(entry.name)) out.push(p);
  }
  return out;
}

// 并集：模块 → Set(symbol)。只算 7 个模块之外的消费方（模块互相 import 是
// 实现内部耦合，不是共享面需求）。
function computeUnion() {
  const union = Object.fromEntries(Object.keys(SHARED).map((k) => [k, new Set()]));
  const defaults = [];
  const files = walk(REPO);
  for (const abs of files) {
    const rel = path.relative(REPO, abs);
    if (rel === SHARED[BY_PATH[rel]] || BY_PATH[rel]) continue; // 七模块自身
    const src = stripComments(readFileSync(abs, "utf8"));
    const re = /\b(?:import|export)\s+([\s\S]*?)\s+from\s*["']([^"']+)["']/g;
    for (let m = re.exec(src); m; m = re.exec(src)) {
      if (!m[2].startsWith(".")) continue;
      const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[2]));
      const mod = BY_PATH[resolved];
      if (!mod) continue;
      const { names, ns } = clauseOf(m[1]);
      for (const { name, isDefault } of names) {
        if (isDefault) defaults.push(`${rel} → ${m[2]}`);
        else union[mod].add(name);
      }
      if (ns.length) {
        const real = exportedNames(path.join(REPO, resolved));
        for (const binding of ns) {
          const use = new RegExp(`\\b${binding.replace(/\$/g, "\\$")}\\.([A-Za-z_$][\\w$]*)`, "g");
          for (let u = use.exec(src); u; u = use.exec(src)) if (real.has(u[1])) union[mod].add(u[1]);
        }
      }
    }
  }
  return { union, defaults };
}

const { union, defaults } = computeUnion();

test("every symbol a real consumer imports from the seven shared modules is exported by the package", async () => {
  const pkg = await import("./index.js");
  for (const [mod, names] of Object.entries(union)) {
    assert.ok(names.size > 0, `${mod}: 扫描没找到任何外部消费者——扫描器坏了，不是并集为空`);
    for (const name of [...names].sort()) {
      assert.ok(name in pkg, `${mod}.${name} 被真实消费方 import，但包没导出它`);
      assert.notEqual(pkg[name], undefined, `${name} 存在但值是 undefined`);
    }
  }
  const distinct = new Set(Object.values(union).flatMap((s) => [...s]));
  assert.ok(distinct.size >= 95, `并集应覆盖两向消费面，实测只有 ${distinct.size} 个符号——扫描范围可能丢了目录`);
});

test("the shared modules expose no default that the package would have to carry", () => {
  assert.deepEqual(defaults, [], `共享面是具名导出；发现默认 import 消费方：${defaults.join("; ")}`);
});

test("TIDE_GATE_CHECKS has one identity: the package re-exports the definition site", async () => {
  // tide-gate 把 tide-task-fields 的同名冻结数组原样转出。包只导出一个名字，
  // 若哪天两边各定义一份，这里红——消费方就不会拿到两个说不同话的字段集。
  const pkg = await import("./index.js");
  const fields = await import("../../../server/tide-task-fields.js");
  const gate = await import("../../../server/tide-gate.js");
  assert.equal(pkg.TIDE_GATE_CHECKS, fields.TIDE_GATE_CHECKS);
  assert.equal(pkg.TIDE_GATE_CHECKS, gate.TIDE_GATE_CHECKS);
});

test("the package re-exports the root lib/ and server/ only — never facet/ or gateway/", () => {
  // 负例：包只做根 lib/server 的公共面；把 facet/ 或 gateway/ 拉进来等于让
  // 「本体」依赖实现内部，正是本 change 方向要消灭的耦合。
  const sources = ["runtime.js", "index.js"].map((f) => readFileSync(path.join(HERE, f), "utf8"));
  const specifiers = [];
  for (const src of sources) {
    for (const m of src.matchAll(/\b(?:import|export)\s+[\s\S]*?\s+from\s*["']([^"']+)["']/g)) specifiers.push(m[1]);
  }
  assert.ok(specifiers.length >= 7, `包里应有七条 re-export，实测 ${specifiers.length} 条`);
  for (const spec of specifiers) {
    if (!spec.startsWith(".")) continue; // 本包将来依赖第三方包不算越界
    const resolved = path.relative(REPO, path.resolve(HERE, spec)).split(path.sep).join("/");
    assert.ok(
      resolved.startsWith("lib/") || resolved.startsWith("server/") || resolved.startsWith("packages/facet-runtime/"),
      `包只许 re-export 根 lib/ 与 server/，发现 ${spec} → ${resolved}`,
    );
    assert.ok(!/^(facet|gateway)\//.test(resolved), `包不得引 ${resolved}（facet/gateway 边界归 facet-market-boundary）`);
  }
});
