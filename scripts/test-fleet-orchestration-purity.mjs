// Validator-purity guard (add-mixed-fleet-packs, task 1.1 / design D3).
//
// server/fleet-orchestration.js must stay a PURE leaf module — no imports at
// all, no task-engine module anywhere in its (empty) dependency graph. The
// whole template-orchestration design hangs on this: gateway/packs.js imports
// fleet-template.js, which imports the validator; one impure edge and the
// gateway process drags the task engine in. Two pins:
//   1. static — the source itself carries ZERO import statements (and
//      fleet-template.js's import face stays within the gateway-safe
//      whitelist: cron-parser + the pure validator)
//   2. dynamic — the module imports and runs STANDALONE in a bare subprocess
//      (no engine env, no init), proving "pure validation + read-time
//      expansion" is not just a static accident
//
// Run: node --test scripts/test-fleet-orchestration-purity.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const orchestrationSrc = fs.readFileSync(path.join(repoRoot, "server/fleet-orchestration.js"), "utf8");
const templateSrc = fs.readFileSync(path.join(repoRoot, "server/fleet-template.js"), "utf8");

// Every import form an ESM file can carry, line-bounded so a stray word in a
// comment or a multi-line export can never masquerade as one.
const IMPORT_RE = /^\s*(import\s|import\(|export\s+[^\n;]*\bfrom\s)/m;

test("purity: server/fleet-orchestration.js imports NOTHING (pure leaf module)", () => {
  assert.equal(
    IMPORT_RE.test(orchestrationSrc),
    false,
    "server/fleet-orchestration.js grew an import — the validator must stay a zero-import pure module; " +
      "move side-effecting code elsewhere and re-export, never import the engine (design D3)",
  );
});

test("purity: fleet-template.js's import face stays gateway-safe (no task-engine graph)", () => {
  const imports = [...templateSrc.matchAll(/^\s*import\s+(?:[\s\S]*?from\s+)?["']([^"']+)["']/gm)].map((m) => m[1]);
  assert.ok(imports.length > 0, "sanity: the parser does import something (cron-parser at least)");
  // `../lib/agent-role.js` 也在此列：它是**零 import 的纯模块**（validator 与
  // 服务端共用同一份 senses/器官口径，抄第二份必然漂移）。加它时同时钉一条断言：
  // 那个文件自己不许长出 import，否则「纯」这个前提就不再成立。
  // `../lib/pack-bench.js` 同理：fleet-template 校验 bench 块复用同一 validateBench，
  // 它只 import 零依赖的 ./bench-ontology-event-contract.js；下方有专门断言钉住。
  const ALLOWED = new Set([
    "cron-parser",
    "./fleet-orchestration.js",
    "../lib/agent-role.js",
    "./prompt-placeholders.js",
    "../lib/pack-bench.js",
    // 2026-12-25: fleet-template 校验建队 RBAC 声明（team-builder us-tb-rbac-by-preference）
    // 复用 team-rbac 的纯函数层；它只依赖 rbac-decision/rbac-conditions（下方钉住）。
    "../lib/team-rbac.js",
    // 2026-12-27: fleet-template 校验逐岗知库权限声明（team-builder us-tb-member-knowledge-role）
    // 复用 team-knowledge 的纯函数层；它零 import（下方专门钉住）。
    "../lib/team-knowledge.js",
    // 2026-12-28: fleet-template 校验逐岗记忆机制声明（team-builder us-tb-member-memory-choice）
    // 复用 team-memory 的纯函数层；它零 import（下方专门钉住）。
    "../lib/team-memory.js",
    // 2026-12-29: fleet-template 校验逐岗消息通知机制声明（team-builder us-tb-member-notify-choice）
    // 复用 team-notify 的纯函数层；它零 import（下方专门钉住）。
    "../lib/team-notify.js",
  ]);
  for (const spec of imports) {
    assert.ok(
      ALLOWED.has(spec),
      `fleet-template.js imports '${spec}' — it is loaded by the GATEWAY process; only ${[...ALLOWED].join(", ")} are safe`,
    );
  }
});

test("purity: team-rbac.js's import face stays pure (rbac-decision + rbac-conditions only)", () => {
  const imports = (rel) => [...fs.readFileSync(new URL(rel, import.meta.url), "utf8")
    .matchAll(/^\s*import\s+(?:[\s\S]*?from\s+)?["']([^"']+)["']/gm)].map((m) => m[1]).sort();
  assert.deepEqual(imports("../lib/team-rbac.js"), ["./rbac-conditions.js", "./rbac-decision.js"]);
  // rbac-decision 的云端访问动作由 ability-actions/1 派生（2027-01-02 单一真相
  // 源收口）：依赖面多这一项的前提是它自己保持零 import 的纯数据表。
  assert.deepEqual(imports("../lib/rbac-decision.js"), ["./ability-actions.js", "./rbac-conditions.js"]);
  assert.deepEqual(imports("../lib/rbac-conditions.js"), [], "rbac-conditions.js must stay zero-import");
  assert.deepEqual(imports("../lib/ability-actions.js"), [], "ability-actions.js must stay zero-import");
});

test("purity: team-knowledge.js itself carries zero imports（上面那条白名单的前提）", () => {
  const src = fs.readFileSync(new URL("../lib/team-knowledge.js", import.meta.url), "utf8");
  const imports = [...src.matchAll(/^\s*import\s/gm)];
  assert.equal(imports.length, 0, "lib/team-knowledge.js grew an import — the allowed-face entry above is no longer safe");
});

test("purity: team-memory.js itself carries zero imports（上面那条白名单的前提）", () => {
  const src = fs.readFileSync(new URL("../lib/team-memory.js", import.meta.url), "utf8");
  const imports = [...src.matchAll(/^\s*import\s/gm)];
  assert.equal(imports.length, 0, "lib/team-memory.js grew an import — the allowed-face entry above is no longer safe");
});

test("purity: team-notify.js itself carries zero imports（上面那条白名单的前提）", () => {
  const src = fs.readFileSync(new URL("../lib/team-notify.js", import.meta.url), "utf8");
  const imports = [...src.matchAll(/^\s*import\s/gm)];
  assert.equal(imports.length, 0, "lib/team-notify.js grew an import — the allowed-face entry above is no longer safe");
});

test("purity: agent-role.js itself carries zero imports（上面那条白名单的前提）", () => {
  const src = fs.readFileSync(new URL("../lib/agent-role.js", import.meta.url), "utf8");
  const imports = [...src.matchAll(/^\s*import\s/gm)];
  assert.equal(imports.length, 0, "lib/agent-role.js grew an import — the allowed-face entry above is no longer safe");
});

test("purity: prompt-placeholders.js itself carries zero imports（同一条白名单前提）", () => {
  // File is at server/prompt-placeholders.js, not scripts/
  const src = fs.readFileSync(new URL("../server/prompt-placeholders.js", import.meta.url), "utf8");
  const imports = [...src.matchAll(/^\s*import\s/gm)];
  assert.equal(imports.length, 0, "prompt-placeholders.js grew an import — the allowed-face entry above is no longer safe");
});

test("purity: pack-bench.js only imports its zero-import event contract（白名单前提）", () => {
  const src = fs.readFileSync(new URL("../lib/pack-bench.js", import.meta.url), "utf8");
  const imports = [...src.matchAll(/^\s*import\s+(?:[\s\S]*?from\s+)?["']([^"']+)["']/gm)].map((m) => m[1]);
  assert.deepEqual(imports, ["./bench-ontology-event-contract.js"], "lib/pack-bench.js grew an import — gateway-safe face is no longer true");
  const contract = fs.readFileSync(new URL("../lib/bench-ontology-event-contract.js", import.meta.url), "utf8");
  const contractImports = [...contract.matchAll(/^\s*import\s/gm)];
  assert.equal(contractImports.length, 0, "bench-ontology-event-contract.js grew an import — pack-bench.js's allowed-face premise is no longer safe");
});

test("purity: the validator loads and runs STANDALONE in a bare subprocess", () => {
  // No DB_PATH, no engine init, no cron storage — a module with hidden
  // side-effect imports cannot survive this.
  const probe = `
    const m = await import(${JSON.stringify(path.join(repoRoot, "server/fleet-orchestration.js"))});
    const out = m.validateOrchestration({
      members: [{ id: "a", targetKind: "persona" }, { id: "b", targetKind: "persona" }],
      orchestration: { mode: "pipeline", edges: [
        { kind: "trigger", to: "a", cron: "0 9 * * *" },
        { kind: "handoff", from: "a", to: "b" },
      ] },
    });
    if (!out.ok || out.edges.length !== 2) throw new Error("validator misbehaved: " + JSON.stringify(out));
  `;
  const stdout = execFileSync(
    process.execPath,
    ["--no-warnings", "--input-type=module", "-e", probe],
    { encoding: "utf8", env: { ...process.env, DB_PATH: "", CRON_STORAGE_PATH: "" } },
  );
  assert.equal(stdout, "", "a pure module must print nothing on import");
});
