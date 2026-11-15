// ── A store override must be set BEFORE the module that binds it is evaluated ─
//
// The hazard is ESM import hoisting. `task-engine.js` and its four siblings read
// their on-disk location from an env var at MODULE EVALUATION:
//
//     const TASK_STORAGE_DIR = storeDir("cron-store", process.env.CRON_STORAGE_PATH);
//
// so a test that writes
//
//     import * as engine from "../task-engine.js";   // ← evaluated here
//     process.env.CRON_STORAGE_PATH = tmpRoot;       // ← always one step late
//
// gets no throwaway store at all: the store resolves to the CWD default, which
// inside this repo is the gitignored `cron-store/jobs.json`. Three consequences,
// each with its own blindfold — measured 2026-11-15 on three cron test files:
//
//   1. the file is gitignored, so `git status` stays clean and nobody sees it;
//   2. every test file shares that one store, so an assertion can pass because of
//      state another file left behind — the only visible fingerprint is the
//      engine logging a *growing* "Loaded N task(s) from storage";
//   3. the correct shape already existed in a sibling file, explained in a
//      comment — and a comment is not a check, so the other three drifted.
//
// This file is that check, written as a unit test so it rides the lane and the
// CI shards without any wiring. Its analysis is deliberately textual (no module
// loading): importing the module to observe where it wrote would itself be the
// side effect we are preventing.
//
// Adding an ENV_BINDERS row is only legitimate after reading the module and
// confirming the bind is at module scope rather than inside a function; `at`
// records that reading so the next person does not redo it.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { unitFiles } from "./unit-shard.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const ENV_BINDERS = [
  { env: "CRON_STORAGE_PATH", module: "task-engine.js", at: "task-engine.js:20 — `const TASK_STORAGE_DIR = storeDir(...)`" },
  { env: "DB_PATH", module: "db.js", at: "db.js:20 — `const DEFAULT_DB_PATH = process.env.DB_PATH ? … : …`" },
  { env: "SESSIONS_STORE_DIR", module: "chat-history.js", at: "chat-history.js:32 — `let SESSIONS_DIR = storeDir(...)`" },
  { env: "LLM_PROVIDERS_STORE", module: "llm-providers.js", at: "llm-providers.js:41 — `const STORE_PATH = storeDir(...)`" },
  { env: "LLM_DEFAULT_STORE", module: "llm-providers.js", at: "llm-providers.js:42 — `const DEFAULT_PATH = storeDir(...)`" },
  { env: "MCP_PREFLIGHT_FILE", module: "mcp-preflight.js", at: "mcp-preflight.js:31 — `const STATE_FILE = process.env.MCP_PREFLIGHT_FILE || …`" },
  { env: "PLATFORM_DATA_DIR", module: "paths.js", at: 'paths.js:17 — `export const PLATFORM_DATA_DIR = process.env.PLATFORM_DATA_DIR || ""`' },
];

/** Static `import … from "mod"` spans (multi-line aware); dynamic `import()` is not static. */
function staticImportsOf(source) {
  const lines = source.split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/^\s*import\s/.test(line)) continue;
    if (/^\s*import\s*\(/.test(line)) continue; // dynamic import — the correct shape
    const start = i + 1;
    let text = line;
    // A statement ends when it carries `from "x"`, or is a bare `import "x"`.
    while (!/from\s*["'][^"']+["']/.test(text) && !/^\s*import\s*["'][^"']+["']/.test(text)) {
      i += 1;
      if (i >= lines.length) break;
      text += "\n" + lines[i];
    }
    const m = text.match(/from\s*["']([^"']+)["']/) || text.match(/^\s*import\s*["']([^"']+)["']/);
    if (m) out.push({ module: path.basename(m[1]), line: start });
  }
  return out;
}

/** `process.env.X = …` assignments with their 1-based line. */
function envAssignments(source) {
  const out = [];
  source.split("\n").forEach((line, i) => {
    const m = line.match(/process\.env\.([A-Z_][A-Z_0-9]*)\s*=/);
    if (m) out.push({ env: m[1], line: i + 1 });
  });
  return out;
}

/** (env, module) pairs whose override is assigned AFTER the module was statically imported. */
function violationsIn(source) {
  const imports = staticImportsOf(source);
  const assigns = envAssignments(source);
  const hits = [];
  for (const row of ENV_BINDERS) {
    const imp = imports.find((s) => s.module === row.module);
    if (!imp) continue;
    for (const a of assigns) {
      if (a.env !== row.env) continue;
      if (a.line > imp.line) hits.push({ ...row, importLine: imp.line, assignLine: a.line });
    }
  }
  return hits;
}

test("no unit file overrides a store after statically importing the module that binds it", () => {
  const files = unitFiles(REPO);
  // A scan that enumerated nothing would "pass" while proving nothing.
  assert.ok(files.length > 100, `枚举到的单测文件只剩 ${files.length} 个——扫错树不能读成「没有缺陷」`);
  const problems = [];
  for (const rel of files) {
    const abs = path.join(REPO, rel);
    if (!fs.existsSync(abs)) continue;
    for (const h of violationsIn(fs.readFileSync(abs, "utf8"))) {
      problems.push(
        `${rel}: ${h.env} 在第 ${h.assignLine} 行赋值，但 "${h.module}" 在第 ${h.importLine} 行已被静态导入\n` +
          `  绑定点：${h.at}\n` +
          `  修法：删掉静态 import，改成赋值之后的 \`const x = await import("…/${h.module}")\``,
      );
    }
  }
  assert.deepEqual(problems, [], `store 覆盖晚于绑定模块求值：\n${problems.join("\n")}`);
});

// ── the detector must be able to go red, or it is indistinguishable from absent ──

test("the detector reds on the real defect shape (static import, then override)", () => {
  const hits = violationsIn(
    [
      'import * as engine from "../task-engine.js";',
      'process.env.CRON_STORAGE_PATH = "/tmp/throwaway";',
      "void engine;",
    ].join("\n"),
  );
  assert.equal(hits.length, 1);
  assert.equal(hits[0].importLine, 1);
  assert.equal(hits[0].assignLine, 2);
});

test("the detector reds on a multi-line static import too", () => {
  const hits = violationsIn(
    ["import {", "  a,", "  b,", '} from "../task-engine.js";', 'process.env.CRON_STORAGE_PATH = "/tmp/x";'].join("\n"),
  );
  assert.equal(hits.length, 1);
});

test("the correct shape — assign, then dynamic import — is not flagged", () => {
  const hits = violationsIn(
    ['process.env.CRON_STORAGE_PATH = "/tmp/throwaway";', 'const engine = await import("../task-engine.js");'].join("\n"),
  );
  assert.deepEqual(hits, []);
});

test("a file that never overrides the env is not flagged", () => {
  assert.deepEqual(violationsIn('import * as engine from "../task-engine.js";\nvoid engine;'), []);
});

test("importing a different module before the override is not flagged", () => {
  const hits = violationsIn(
    ['import * as cron from "../cron.js";', 'process.env.CRON_STORAGE_PATH = "/tmp/x";'].join("\n"),
  );
  assert.deepEqual(hits, []);
});

test("the same defect on another binder (DB_PATH → db.js) is caught", () => {
  const hits = violationsIn(['import db from "../db.js";', 'process.env.DB_PATH = "/tmp/x/app.db";'].join("\n"));
  assert.equal(hits.length, 1);
  assert.equal(hits[0].module, "db.js");
});
