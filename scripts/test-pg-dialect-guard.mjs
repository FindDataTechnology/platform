#!/usr/bin/env node
// @ts-check
/**
 * PG 方言守门（pg-dialect-guard）
 *
 * 背景：平台运行时同时跑 SQLite（本地/测试夹具）与 PostgreSQL（server / paas）。
 * 两者对同一句 SQL 的容忍度不同，SQLite 专有写法在 PG 上会**运行时**报错，
 * 而单测多数只在 SQLite 下跑过，于是缺陷会静默穿过测试直达生产。本轮真实
 * 踩到的两例：
 *   - `WHERE ... IS NOT excluded.provider`（IS NOT <expr> 是 SQLite 扩展）
 *     → PG `syntax error at or near "excluded"`，connector 角色映射整体不可用；
 *   - `IFNULL(a,'')` → PG `function ifnull(...) does not exist`，
 *     persona 同目标去抖被静默关掉。
 * 与其逐个事后修，这里把已知会炸的写法做成静态闸门：新增即失败。
 *
 * 只检查**会在 PG 上真正执行**的 SQL 面（db.js / lib / server 的 prepared
 * statement）。`db.exec(...)` 里的 DDL 在 PG 下是 no-op（PG schema 由
 * scripts/platform-pg-migrate.sql 基线 DDL 拥有，见 lib/platform-store.js 注释），
 * 因此 DDL 里的 AUTOINCREMENT / CREATE TRIGGER / strftime 不在本闸门范围。
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCAN_DIRS = ["lib", "server"];
const SCAN_FILES = ["db.js"];
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "coverage"]);

/**
 * 规则：每条给出「为什么在 PG 上炸」+「该怎么写」。正则只匹配真会进
 * prepared statement 的写法，避免把注释/文档字符串里的示例也算进去
 * （命中行若以 // 或 * 开头会被跳过）。
 */
const RULES = [
  {
    id: "ifnull",
    re: /\bIFNULL\s*\(/i,
    why: "IFNULL is a SQLite extension; PG raises `function ifnull(...) does not exist`",
    fix: "use COALESCE(...) — valid on both backends",
  },
  {
    id: "is-not-expr",
    // Case-SENSITIVE on purpose: SQL keywords are uppercase in this repo, while
    // English prose ("is not a string") and JS identifiers are lowercase — a
    // case-insensitive rule matches hundreds of message strings.
    re: /\bIS\s+NOT\s+(?!NULL\b|TRUE\b|FALSE\b|UNKNOWN\b|DISTINCT\b|DEFERRED\b|VALID\b|JSON\b)[A-Za-z_"'?$]/,
    why: "`IS NOT <expr>` is a SQLite extension; PG only accepts `IS DISTINCT FROM <expr>`",
    fix: "branch on the backend: `IS DISTINCT FROM` on PG, `IS NOT` on SQLite (see db.js setConnectorRoleMapping)",
  },
  {
    id: "insert-or-replace",
    re: /\bINSERT\s+OR\s+REPLACE\b/i,
    why: "`INSERT OR REPLACE` is SQLite-only; PG has no such clause (it is not normalized by lib/platform-store.js)",
    fix: "`INSERT ... ON CONFLICT (...) DO UPDATE SET ...` on PG, `INSERT OR REPLACE` on the SQLite branch",
  },
];

/** 已确认安全的例外，必须写明原因；收紧条件比放宽更安全。 */
const ALLOW = [
  {
    rule: "is-not-expr",
    file: "server/routes/fleets-db.js",
    match: "IS NOT OLD.",
    reason:
      "inside the SQLite `CREATE TRIGGER fleets_audit_after_update` DDL passed to db.exec(), which is a no-op on PG (platform-store.js) — the PG trigger, with IS DISTINCT FROM, lives in scripts/platform-pg-migrate.sql",
  },
  {
    rule: "insert-or-replace",
    file: "db.js",
    match: "INSERT OR REPLACE INTO knowledge_links",
    reason: "inside the `isPgHandle(db) ? ... : ...` SQLite branch — PG arm uses ON CONFLICT DO UPDATE",
  },
  {
    rule: "insert-or-replace",
    file: "server/archive/export.js",
    match: "INSERT OR REPLACE",
    reason: "writes the archive SQLite file passed in as `db`, never the platform handle (only caller is test-archive-export-and-audit.mjs)",
  },
];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (/\.(m?js|cjs|ts)$/.test(name)) out.push(full);
  }
  return out;
}

function scanFile(relPath, text) {
  const hits = [];
  const lines = text.split("\n");
  lines.forEach((line, idx) => {
    const trimmed = line.trim();
    if (trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("/*")) return;
    for (const rule of RULES) {
      if (!rule.re.test(line)) continue;
      const allowed = ALLOW.some(
        (a) => a.rule === rule.id && a.file === relPath && line.includes(a.match),
      );
      if (allowed) continue;
      hits.push({ relPath, line: idx + 1, rule: rule.id, code: trimmed.slice(0, 160) });
    }
  });
  return hits;
}

test("platform SQL surface holds no SQLite-only dialect that breaks on PG", () => {
  const files = [
    ...SCAN_FILES.map((f) => join(ROOT, f)).filter((f) => statSync(f).isFile()),
    ...SCAN_DIRS.flatMap((d) => {
      const p = join(ROOT, d);
      return statSync(p).isDirectory() ? walk(p) : [];
    }),
  ];
  const hits = files.flatMap((full) => scanFile(relative(ROOT, full), readFileSync(full, "utf8")));
  assert.deepEqual(
    hits.map(
      (h) =>
        `${h.relPath}:${h.line} [${h.rule}] ${h.code} — ${
          RULES.find((r) => r.id === h.rule)?.fix ?? ""
        }`,
    ),
    [],
    `SQLite-only SQL found on a code path that also runs on PostgreSQL:\n${hits
      .map((h) => `  ${h.relPath}:${h.line} [${h.rule}] ${h.code}\n    why: ${RULES.find((r) => r.id === h.rule)?.why}\n    fix: ${RULES.find((r) => r.id === h.rule)?.fix}`)
      .join("\n")}`,
  );
});

test("guard covers the files it claims to (no silent empty scan)", () => {
  assert.ok(statSync(join(ROOT, "db.js")).isFile());
  const sample = scanFile("lib/__probe__.js", "const q = db.prepare(`SELECT IFNULL(a,'') FROM t`);");
  assert.equal(sample.length, 1, "probe must trip the ifnull rule");
  const probe2 = scanFile(
    "db.js",
    "db.prepare(`UPDATE t SET a = 1 WHERE t.p IS NOT excluded.p`);",
  );
  assert.equal(probe2.length, 1, "probe must trip the is-not-expr rule");
  const ok = scanFile(
    "db.js",
    "db.prepare(`UPDATE t SET a = 1 WHERE t.p IS NOT DISTINCT FROM excluded.p`);",
  );
  assert.equal(ok.length, 0, "IS NOT DISTINCT FROM must stay allowed");
});
