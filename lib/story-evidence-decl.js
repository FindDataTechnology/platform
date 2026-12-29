// lib/story-evidence-decl.js — the PRODUCER side of story-level evidence
// (openspec: story-evidence-binding).
//
// The aggregator (lib/story-verdict.js) already defines the contract: a gate
// acceptance item whose id is `<storyId>.<scenarioId>` becomes scenario
// evidence. What was missing is a way for a CHANGE to DECLARE which blueprint
// scenarios its acceptance actually covers — without a declaration every story
// stays ready forever (measured 2026-12-11: 0/4 verified with all gates green).
//
// A change declares coverage in `openspec/changes/<id>/acceptance.yaml`:
//
//   scenarios:
//     - story: us-plugin-add-only-diff
//       scenario: ac-pad-1
//       kind: command-succeeds          # any gate acceptance kind
//       command: node --test test/audit-ledger-plugin.test.mjs
//       expect: "8 pass"                # kind-specific field (optional)
//
// The dispatcher merges these into the card's acceptance list with the dotted
// id the aggregator expects. Validation here is deliberately strict about the
// REFERENCES (unknown story/scenario ids are red — a declaration that points at
// nothing is a wish, same discipline as blueprint `uses`), and deliberately
// permissive about the kind payload (the gate probe owns kind semantics).

import fs from "node:fs";
import path from "node:path";
import { load as loadYaml } from "js-yaml";
// Same YAML-tag defect, same guard: on this lane a swallowed `!` would also
// invert the criterion (openspec/changes/gate-command-shell-dialect, review S3).
import { findUnquotedBangCommand } from "../server/tide-task-plan.js";

export const ACCEPTANCE_DECL_FILE = "acceptance.yaml";

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,79}$/;

/**
 * Read one change's acceptance declaration. Returns
 * { ok, scenarios: [...], errors: [{code,path,message}] }.
 * A missing file is ok with zero scenarios (most changes cover no story
 * scenario directly — that is not an error, it just mints no evidence).
 */
export function readAcceptanceDecl(changeDir) {
  const file = path.join(changeDir, ACCEPTANCE_DECL_FILE);
  if (!fs.existsSync(file)) return { ok: true, scenarios: [], errors: [] };
  let doc;
  try {
    const text = fs.readFileSync(file, "utf8");
    // Same parser-side guard as the tasks.yaml lane: js-yaml drops a bare `!`
    // tag, so a negated criterion would judge the inverse of what was declared.
    const bang = findUnquotedBangCommand(text);
    if (bang) {
      return {
        ok: false,
        scenarios: [],
        errors: [{
          code: "acceptance_bang_unquoted",
          path: ACCEPTANCE_DECL_FILE,
          message: `第 ${bang.line} 行以未加引号的 \`!\` 开头 —— YAML 把它当 tag 吞掉会让判据反转；请整串加引号：command: "! grep -q …"`,
        }],
      };
    }
    doc = loadYaml(text);
  } catch (err) {
    return { ok: false, scenarios: [], errors: [{ code: "ACCEPTANCE_YAML_INVALID", path: ACCEPTANCE_DECL_FILE, message: `YAML 解析失败：${err?.message ?? err}` }] };
  }
  const list = doc?.scenarios;
  if (!Array.isArray(list) || list.length === 0) {
    return { ok: false, scenarios: [], errors: [{ code: "ACCEPTANCE_SCENARIOS_MISSING", path: ACCEPTANCE_DECL_FILE, message: "acceptance.yaml 必须含非空 scenarios[]" }] };
  }
  const errors = [];
  const scenarios = [];
  list.forEach((entry, i) => {
    const at = `scenarios[${i}]`;
    if (!entry || typeof entry !== "object") {
      errors.push({ code: "ACCEPTANCE_ENTRY_NOT_OBJECT", path: at, message: "每条必须是 {story, scenario, kind, ...}" });
      return;
    }
    const story = String(entry.story ?? "").trim();
    const scenario = String(entry.scenario ?? "").trim();
    const kind = String(entry.kind ?? "").trim();
    let bad = false;
    if (!ID_RE.test(story)) { errors.push({ code: "ACCEPTANCE_STORY_INVALID", path: `${at}.story`, message: `story id「${entry.story}」不合法` }); bad = true; }
    if (!ID_RE.test(scenario)) { errors.push({ code: "ACCEPTANCE_SCENARIO_INVALID", path: `${at}.scenario`, message: `scenario id「${entry.scenario}」不合法` }); bad = true; }
    if (!kind) { errors.push({ code: "ACCEPTANCE_KIND_MISSING", path: `${at}.kind`, message: "kind 必填（gate 探针按 kind 求值）" }); bad = true; }
    if (bad) return;
    // The dotted id is the WHOLE contract with the aggregator — spell it once.
    // Payload keys are normalized to the CARD vocabulary (server/run-card-bridge.js
    // criterionOf): a declaration that spells a command as `command:` would lose
    // it in transport (measured 2026-12-11: acceptance evidence came back null).
    // Keep every kind payload key the evaluator reads, including metric-assertion
    // fields — a whitelist that drops them turns the criterion into unknown.
    const { story: _s, scenario: _c, command, ...payload } = entry;
    const normalized = { ...payload };
    if (command !== undefined && normalized.target === undefined) normalized.target = command;
    const kept = {};
    for (const key of ["target", "expect", "rubric", "steps", "provider", "timeoutMs", "metric", "op", "threshold", "evidence", "maxAgeSec"]) {
      if (normalized[key] !== undefined && normalized[key] !== null) kept[key] = normalized[key];
    }
    scenarios.push({ id: `${story}.${scenario}`, story, scenario, kind, ...kept });
  });
  return { ok: errors.length === 0, scenarios, errors };
}

/**
 * Validate a declaration against the blueprints: every (story, scenario) pair
 * must exist, and the change must already be registered on that story's
 * `links.changes` (the relation is two-sided and the blueprint side is checked
 * by check-product-blueprint changes — this closes the other end).
 *
 * `blueprints` = [{ product, doc }] from loadBlueprints().
 */
export function validateAcceptanceDecl({ changeId, scenarios, blueprints }) {
  const errors = [];
  const storyById = new Map();
  for (const bp of blueprints) {
    for (const story of bp?.doc?.user_stories ?? []) {
      if (typeof story?.id === "string") storyById.set(story.id.trim(), { story, product: bp.product ?? bp.rel ?? null });
    }
  }
  for (const entry of scenarios) {
    const found = storyById.get(entry.story);
    if (!found) {
      errors.push({ code: "ACCEPTANCE_STORY_UNKNOWN", path: entry.id, message: `故事「${entry.story}」不在任何产品蓝图里` });
      continue;
    }
    const scenarioIds = new Set((found.story.acceptance ?? []).map((s, i) => String(s?.id ?? `#${i}`).trim()));
    if (!scenarioIds.has(entry.scenario)) {
      errors.push({ code: "ACCEPTANCE_SCENARIO_UNKNOWN", path: entry.id, message: `故事「${entry.story}」没有场景「${entry.scenario}」（有：${[...scenarioIds].join(", ")}）` });
    }
    const linked = (found.story.links?.changes ?? []).map(String);
    if (!linked.includes(changeId)) {
      errors.push({ code: "ACCEPTANCE_RELATION_UNREGISTERED", path: entry.id, message: `蓝图侧故事「${entry.story}」.links.changes 不含 change「${changeId}」——先做双侧登记` });
    }
  }
  return { ok: errors.length === 0, errors };
}
