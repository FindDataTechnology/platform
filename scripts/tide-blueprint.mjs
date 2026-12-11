#!/usr/bin/env node
// tide blueprint — the CLI thin face over the story aggregator
// (openspec: story-driven-blueprint 5.1/5.2, capability `blueprint-coauthoring`
// CLI 薄面). Reached as `tide blueprint …` (scripts/tide.mjs delegates here) or
// directly: `node scripts/tide-blueprint.mjs list`.
//
//   tide blueprint list [--json] [--product <id>] [--gates <file>]
//   tide blueprint show <storyId> [--json] [--gates <file>]
//   tide blueprint board [--out <file>] [--gates <file>]   # the JSON the panel eats
//   tide blueprint audit [--json]                          # story: none exemptions
//
// Same source of truth as the dashboard: `lib/story-verdict.js`. The CLI does
// not compute a verdict the panel would compute differently — it renders the
// same board document (task 4.3/5.2).
//
// Gate verdicts come from one of:
//   · the tide ledger (task events `task.gate*`), when better-sqlite3 loads;
//   · `--gates <json>` — a fixture/snapshot, used by tests and by a job whose
//     ledger lives elsewhere;
//   · otherwise "未判": every story stays ready and the reason is printed on
//     stderr. An unreadable ledger is NEVER silently read as "all passed".
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { load as loadYaml } from "js-yaml";

import { auditExemptions, parseChangeStoryDeclaration, validateBlueprint } from "../lib/blueprint-rules.js";
import { boardDocument, evidenceFromGate } from "../lib/story-verdict.js";
import { loadChanges, loadSources } from "./check-product-blueprint.mjs";

const SELF_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_ROOT = path.resolve(SELF_DIR, "..");

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** `--gates` fixture: [{changeId, gate}] | {changes:[…]} | {changeId: gate}. */
export function normalizeGateFile(doc) {
  const out = new Map();
  const rows = Array.isArray(doc) ? doc : Array.isArray(doc?.changes) ? doc.changes : null;
  if (rows) {
    for (const row of rows) {
      const id = String(row?.changeId ?? row?.change_id ?? "").trim();
      if (id) out.set(id, row.gate ?? { verdict: row.verdict ?? null, checks: row.checks ?? [] });
    }
    return out;
  }
  if (doc && typeof doc === "object") {
    for (const [id, gate] of Object.entries(doc.changes ?? doc)) {
      if (gate && typeof gate === "object") out.set(id, gate);
    }
  }
  return out;
}

/**
 * Latest gate per change from the tide ledger.
 *
 * The verdict is persisted on the task's EVENT trail (`task.gate_settled` /
 * `task.gate_unknown`) — the row only keeps a summary — and events are also the
 * only place that carries the acceptance items, i.e. the story evidence. So
 * both reads come from events.
 */
export async function gatesFromLedger({ dbPath = null } = {}) {
  let ledger;
  try {
    ledger = await import("../lib/wave-ledger.js");
  } catch (err) {
    return { ok: false, reason: `台账模块不可用：${String(err?.message ?? err)}`, changes: new Map() };
  }
  try {
    // The standalone CLI must point the ledger at the SAME default db the rest
    // of tide reads (~/.facet/tide.db, TIDE_DB override) — without this it ran
    // before configureWaveLedgerDb and every gate fell back to 未判 (caught
    // 2026-12-11 when `tide blueprint board` silently lost all verdicts).
    ledger.configureWaveLedgerDb(dbPath ?? process.env.TIDE_DB ?? path.join(homedir(), ".facet", "tide.db"));
    const latest = new Map();
    for (const waveId of ledger.listWaves()) {
      for (const task of ledger.listTaskLedger(waveId)) {
        const changeId = String(task?.changeId ?? "").trim();
        if (!changeId) continue;
        const events = ledger.listTaskEvents(task.taskId);
        // A LATER gate event does not always supersede an earlier one: a
        // post-settlement re-check that comes back `unknown` (e.g. ci not yet
        // resolvable) must not erase a judged `pass` — unknown is "cannot
        // judge", not "failed" (measured 2026-12-11: a stray unknown at 18:57
        // overwrote the regate pass at 18:56 and the story silently fell from
        // verified to ready). Prefer pass > fail/block > unknown within a task,
        // then take the newest of the winning verdict class.
        // env_gated_pending is a JUDGED outcome (four checks ran, one tail is owed),
        // ranked just under pass — a later bare unknown must not erase it either.
        const RANK = { pass: 4, env_gated_pending: 3, fail: 2, block: 2, unknown: 1 };
        const gateEvents = events
          .filter((e) => typeof e?.kind === "string" && e.kind.startsWith("task.gate") && e?.detail?.verdict)
          .sort((a, b) => (RANK[String(b.detail.verdict)] ?? 0) - (RANK[String(a.detail.verdict)] ?? 0) || Number(b.at ?? 0) - Number(a.at ?? 0));
        const gateEvent = gateEvents[0];
        if (!gateEvent?.detail?.verdict) continue;
        const at = Number(gateEvent.at ?? task.updatedAt ?? 0);
        const prev = latest.get(changeId);
        if (prev && at < prev.at) continue;
        latest.set(changeId, {
          at,
          // The ledger spells a judged failure `fail`; the gate's own verdict
          // vocabulary spells it `block`. The aggregator accepts both, but the
          // CLI normalizes so the two faces print one word.
          gate: {
            verdict: gateEvent.detail.verdict === "fail" ? "block" : gateEvent.detail.verdict,
            checks: Array.isArray(gateEvent.detail.checks) ? gateEvent.detail.checks : [],
            // Carried so story evidence can be compared with the blueprint's
            // `updated` (evidence must be newer than the criteria it proves).
            settledAt: new Date(at).toISOString(),
          },
        });
      }
    }
    return { ok: true, changes: new Map([...latest].map(([id, v]) => [id, v.gate])) };
  } catch (err) {
    return { ok: false, reason: `台账读取失败：${String(err?.message ?? err)}`, changes: new Map() };
  }
}

/** Blueprint files + their optional `<name>.evidence.json` sidecar (story probes). */
export function loadBlueprintDocs(root = DEFAULT_ROOT, { product = null } = {}) {
  const dir = path.join(root, "product-blueprints");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => n.endsWith(".yaml") || n.endsWith(".yml"))
    .sort()
    .map((n) => path.join(dir, n))
    .filter((file) => (product ? path.basename(file).replace(/\.ya?ml$/, "") === product : true))
    .map((file) => {
      const base = file.replace(/\.ya?ml$/, "");
      const evidenceFile = `${base}.evidence.json`;
      const sidecar = existsSync(evidenceFile) ? readJson(evidenceFile) : null;
      const evidence = Array.isArray(sidecar) ? sidecar : Array.isArray(sidecar?.evidence) ? sidecar.evidence : [];
      return { file, product: path.basename(base), evidence };
    });
}

/** Parse + validate every blueprint (same loader the checker uses). */
export function collectBlueprints(root = DEFAULT_ROOT, opts = {}) {
  const sources = loadSources(root);
  return loadBlueprintDocs(root, opts).map((row) => {
    let doc = null;
    let parseError = null;
    try {
      doc = loadYaml(readFileSync(row.file, "utf8"));
    } catch (err) {
      parseError = String(err?.message ?? err);
    }
    return {
      ...row,
      doc,
      parseError,
      validation: doc ? validateBlueprint(doc, { file: path.relative(root, row.file), sources }) : null,
    };
  });
}

/** JSON-safe copy: YAML 1.1 dates become Date objects, the panel expects JSON. */
function jsonSafe(doc) {
  if (!doc || typeof doc !== "object") return doc ?? {};
  return JSON.parse(JSON.stringify(doc));
}

/**
 * Board + verdict inputs for one root: declarations from openspec/changes,
 * verdicts from the ledger (or a fixture), evidence from gate acceptance items
 * plus the blueprint's sidecar probes.
 */
export async function buildBoard({ root = DEFAULT_ROOT, gates = null, dbPath = null, product = null, now = null } = {}) {
  let gateMap = gates;
  let gateSource = "fixture";
  if (!gateMap) {
    const fromLedger = await gatesFromLedger({ dbPath });
    gateMap = fromLedger.changes;
    gateSource = fromLedger.ok ? "ledger" : `unavailable: ${fromLedger.reason}`;
  }

  const docs = collectBlueprints(root, { product });
  const changeRows = loadChanges(root).map((row) => {
    const decl = parseChangeStoryDeclaration(row.proposalText);
    return {
      changeId: row.changeId,
      archived: row.archived,
      created: row.created,
      stories: decl.stories,
      storyNone: decl.storyNone,
      storyExemptReason: decl.storyExemptReason,
      hasSection: decl.section.present,
    };
  });

  const changes = changeRows.map((row) => ({
    changeId: row.changeId,
    status: row.archived ? "archived" : "open",
    gate: gateMap.get(row.changeId) ?? null,
    gateVerdict: gateMap.get(row.changeId)?.verdict ?? null,
  }));

  const gateEvidence = [];
  for (const [changeId, gate] of gateMap) gateEvidence.push(...evidenceFromGate(changeId, gate, { at: gate?.settledAt ?? null }));

  const boards = docs.map((bp) => {
    const sidecarEvidence = bp.evidence.map((entry) => ({ kind: "story-probe", ...entry }));
    const board = boardDocument({
      product: { id: bp.product, name: bp.product },
      blueprint: jsonSafe(bp.doc),
      changes,
      evidence: dedupeEvidence([...gateEvidence, ...sidecarEvidence]),
      generatedAt: now ?? new Date().toISOString(),
    });
    return { ...board, sourceFile: path.relative(root, bp.file), parseError: bp.parseError, validation: bp.validation };
  });

  return { ok: docs.every((d) => !d.parseError), boards, changes: changeRows, gateSource, root };
}

function dedupeEvidence(entries) {
  const seen = new Set();
  const out = [];
  for (const entry of entries) {
    const key = [entry.storyId, entry.scenarioId, entry.path ?? "", entry.changeId ?? ""].join("\u0000");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
  }
  return out;
}

// ── rendering ──────────────────────────────────────────────────────────────

const VERDICT_LABEL = { verified: "verified", blocked: "blocked ", ready: "ready    ", draft: "draft    " };

function storyLine(row) {
  const changes = row.changes.length ? row.changes.map((c) => `${c.changeId}:${c.gateVerdict ?? "未判"}`).join(", ") : "—";
  return `  ${String(row.id).padEnd(32)} ${VERDICT_LABEL[row.verdict] ?? row.verdict}  changes(${row.changes.length}): ${changes}`;
}

function printBoard(board) {
  const k = board.kpis;
  console.log(`\n${board.product.id} — ${k.total} story(ies) · verified ${k.verified}/${k.total} (${k.verifiedRatio}) · blocked ${k.blocked} · ready ${k.ready} · draft ${k.draft}`);
  console.log(`  蓝图 ${board.sourceFile} · 生成于 ${board.generatedAt}`);
  for (const row of board.stories) console.log(storyLine(row));
}

function printStory(row) {
  console.log(`${row.id} — ${row.verdict}${row.tampered ? "（曾手改 status: verified，数据不支持）" : ""}`);
  if (row.title) console.log(`  ${row.title}`);
  console.log(`  作为 ${row.asA}`);
  console.log(`  想要 ${row.iWant}`);
  console.log(`  以便 ${row.soThat}`);
  console.log(`  关联 change：${row.changes.length ? "" : "—"}`);
  for (const c of row.changes) {
    console.log(`    ${c.changeId}  gate=${c.gateVerdict ?? "未判"}${c.failingChecks?.length ? `  fail=${c.failingChecks.join("/")}` : ""}`);
  }
  console.log("  acceptance：");
  for (const s of row.scenarios ?? []) {
    const ev = (s.evidence ?? []).map((e) => e.path ?? e.kind ?? "?").join(", ");
    console.log(`    ${s.id}  ${s.covered ? `✔ 证据 ${ev}` : "✘ 缺证据"}`);
  }
  if (row.reasons?.length) {
    console.log("  还差：");
    for (const r of row.reasons) console.log(`    - ${r.message}`);
  }
}

function allStories(boards) {  return boards.flatMap((b) => b.stories.map((s) => ({ ...s, product: b.product.id })));
}

/**
 * The story's full implementation chain, assembled from the ledger. Pure read:
 * one query per level, every join key already exists in the schema. Exported
 * for tests; the CLI verb `trace` is the only writer of its output.
 */
export function traceStory(story, { dbPath = null } = {}) {
  const changeIds = (story.changes ?? []).map((c) => c.changeId);
  const out = {
    story: { id: story.id, title: story.title, verdict: story.verdict, scenarios: (story.scenarios ?? []).length },
    changes: [],
    ledger: "unavailable",
  };
  if (changeIds.length === 0) return out;
  let db;
  try {
    const Database = createRequire(import.meta.url)("better-sqlite3");
    const file = dbPath ?? process.env.TIDE_DB ?? path.join(homedir(), ".facet", "tide.db");
    if (!existsSync(file)) return out;
    db = new Database(file, { readonly: true });
    out.ledger = "read";
  } catch {
    return out;
  }
  try {
    for (const gate of story.changes ?? []) {
      const row = {
        changeId: gate.changeId,
        gateVerdict: gate.gateVerdict ?? null,
        failingChecks: gate.failingChecks ?? [],
        tasks: [],
      };
      const tasks = db
        .prepare("SELECT task_id, wave_id, status FROM task_ledger WHERE change_id = ?")
        .all(gate.changeId);
      for (const t of tasks) {
        const sessions = db
          .prepare("SELECT session_id, parent_id, agent, opened_at, closed_at FROM session_budget WHERE task_id = ? ORDER BY opened_at")
          .all(t.task_id);
        const events = db
          .prepare("SELECT kind, at FROM task_events WHERE task_id = ? ORDER BY id DESC LIMIT 12")
          .all(t.task_id);
        row.tasks.push({
          taskId: t.task_id,
          waveId: t.wave_id,
          status: t.status,
          sessions: sessions.map((s) => ({
            sessionId: s.session_id,
            parentId: s.parent_id ?? null,
            agent: s.agent ?? null,
            openedAt: s.opened_at ?? null,
            closedAt: s.closed_at ?? null,
          })),
          recentEvents: events.map((e) => ({ kind: e.kind, at: e.at })),
        });
      }
      out.changes.push(row);
    }
  } finally {
    db.close();
  }
  return out;
}

/** Human-readable rendering of traceStory's output. Exported for tests. */
export function formatTrace(trace) {
  const lines = [`${trace.story.id}  (${trace.story.title})`, `  verdict: ${trace.story.verdict} · ${trace.story.scenarios} scenario(s) · ledger: ${trace.ledger}`];
  for (const c of trace.changes) {
    lines.push(`├─ change ${c.changeId}  gate=${c.gateVerdict ?? "未判"}${c.failingChecks.length ? ` fail=${c.failingChecks.join("/")}` : ""}`);
    for (const t of c.tasks) {
      lines.push(`│  ├─ task ${t.taskId}  wave=${t.waveId}  status=${t.status}`);
      for (const s of t.sessions) {
        const dur = s.openedAt && s.closedAt ? `${Math.round((s.closedAt - s.openedAt) / 60000)}min` : s.openedAt ? "open" : "?";
        lines.push(`│  │  └─ session ${s.sessionId}  agent=${s.agent ?? "?"}  ${dur}`);
      }
      if (t.sessions.length === 0) lines.push("│  │  └─ （台账无 session 记录——该 task 未经过 ACP 派发或 session_budget 未记）");
    }
  }
  return lines.join("\n");
}

function printTrace(trace) {
  console.log(formatTrace(trace));
}

// ── command ────────────────────────────────────────────────────────────────

export async function blueprintMain(argv = [], { root = DEFAULT_ROOT, dbPath = null } = {}) {
  const args = [...argv];
  // `--flag value` pairs carry values, so they must leave argv before the verb
  // and subject are read (a repo path read as a verb is a silent no-op).
  const valueFlag = (name) => {
    const i = args.indexOf(`--${name}`);
    if (i === -1) return null;
    const value = args[i + 1] ?? null;
    args.splice(i, 2);
    return value;
  };
  // Read once: valueFlag() consumes the pair, so a second call returns null.
  const rootFlag = valueFlag("root");
  const rootDir = rootFlag ? path.resolve(rootFlag) : root;
  const gatesFile = valueFlag("gates");
  const outFile = valueFlag("out");
  const product = valueFlag("product");
  const dbFlag = valueFlag("db");
  const json = args.includes("--json");
  const verb = args.find((a) => !a.startsWith("--")) ?? "list";
  const subject = args.filter((a) => !a.startsWith("--"))[1] ?? null;

  if (verb === "audit") {
    const changes = loadChanges(rootDir).map((row) => {
      const decl = parseChangeStoryDeclaration(row.proposalText);
      return { changeId: row.changeId, storyNone: decl.storyNone, storyExemptReason: decl.storyExemptReason, created: row.created };
    });
    const rows = auditExemptions(changes);
    if (json) {
      console.log(JSON.stringify({ exemptions: rows }, null, 2));
      return 0;
    }
    if (rows.length === 0) {
      console.log("没有 story: none 豁免（全仓 change 都登记了用户故事）");
      return 0;
    }
    console.log(`story: none 豁免（${rows.length} 条）：`);
    for (const row of rows) console.log(`  ${row.changeId}${row.created ? ` (${row.created})` : ""}: ${row.reason ?? "（缺理由）"}`);
    return 0;
  }

  const gates = gatesFile ? normalizeGateFile(readJson(path.resolve(rootDir, gatesFile))) : null;
  const built = await buildBoard({ root: rootDir, gates, dbPath: dbFlag ?? dbPath, product });

  if (built.gateSource.startsWith("unavailable") && !json) {
    // "No ledger" must never read as "nothing failed".
    console.error(`tide blueprint: ${built.gateSource} —— gate 状态按「未判」处理（故事不会 verified）`);
  }
  for (const board of built.boards) {
    if (board.parseError) {
      console.error(`tide blueprint: ${board.sourceFile} YAML 解析失败：${board.parseError}`);
      return 1;
    }
  }

  if (verb === "board") {
    const payload = built.boards.length === 1 ? built.boards[0] : { boards: built.boards };
    const text = JSON.stringify(payload, null, 2);
    if (outFile) {
      writeFileSync(path.resolve(rootDir, outFile), `${text}\n`);
      console.log(`wrote ${outFile}`);
    } else {
      console.log(text);
    }
    return 0;
  }

  if (verb === "show") {
    if (!subject) {
      console.error("tide blueprint show <storyId>");
      return 2;
    }
    const row = allStories(built.boards).find((r) => r.id === subject);
    if (!row) {
      console.error(`tide blueprint: 没有故事「${subject}」（tide blueprint list 看全部）`);
      return 1;
    }
    if (json) {
      console.log(JSON.stringify(row, null, 2));
      return 0;
    }
    printStory(row);
    return 0;
  }

  if (verb === "trace") {
    // story → changes → tasks → ACP sessions → gate events, in one read.
    // WHY (2026-12-11, user): "一个蓝图可能涉及多个 acp 会话，有机制包含他们的
    // 关系吗？调试的时候需要知道到底一个蓝图是怎么实现的。" Every join key
    // already exists (story.links.changes → task_ledger.change_id →
    // session_budget.task_id → task_events) — only the read face was missing.
    if (!subject) {
      console.error("tide blueprint trace <storyId> [--json]");
      return 2;
    }
    const row = allStories(built.boards).find((r) => r.id === subject);
    if (!row) {
      console.error(`tide blueprint: 没有故事「${subject}」（tide blueprint list 看全部）`);
      return 1;
    }
    const trace = traceStory(row, { dbPath: dbFlag ?? dbPath });
    if (json) {
      console.log(JSON.stringify(trace, null, 2));
      return 0;
    }
    printTrace(trace);
    return 0;
  }

  if (verb !== "list") {
    console.error(`tide blueprint: 未知子命令「${verb}」——list | show <story> | trace <story> | board | audit`);
    return 2;
  }

  if (json) {
    console.log(JSON.stringify({ gateSource: built.gateSource, boards: built.boards }, null, 2));
    return 0;
  }
  for (const board of built.boards) printBoard(board);
  return 0;
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  process.exitCode = await blueprintMain(process.argv.slice(2));
}
