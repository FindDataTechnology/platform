// Product blueprint contract (openspec: story-driven-blueprint, capability
// `product-blueprint` + `user-story-acceptance` + `story-change-relation`).
//
// A PRODUCT blueprint answers "why build this, for whom, what does done look
// like, what we deliberately do not do". It is NOT the team blueprint
// (`fleet-packs/blueprints/*.json`, which describes how a crew is composed) —
// the two live in different directories on purpose so the word "blueprint"
// cannot silently mean both (design D1).
//
// This module is the pure half: every rule is a function over plain data, no
// fs, no yaml, no deps, so `node --test lib/blueprint-rules.test.js` can pin
// the whole contract on a machine with no node_modules. The YAML/disk edge is
// scripts/check-product-blueprint.mjs.
//
// Rule of thumb for this file: an ERROR means "the artifact cannot be trusted"
// (the validator exits non-zero under --strict); a WARNING means "still
// readable, but a human should look" (version not bumped, legacy change).

// No imports on purpose: this module is imported by BOTH node tests/CLI and
// the web bundle (story-verdict → BlueprintsPage), so it must be dumb-data +
// plain JS only. A `node:` import here breaks the image build (2026-12-11).

export const PRODUCT_BLUEPRINT_SCHEMA = "product-blueprint/v1";

/** The closed story state set (user-story-acceptance 状态机). */
export const STORY_STATUSES = Object.freeze(["draft", "ready", "verified", "blocked"]);

/**
 * Story lifecycle is ORTHOGONAL to `status`:
 *   status    = acceptance / evidence state (draft/ready/verified/blocked)
 *   lifecycle = whether the product still wants this commitment at all
 * Missing lifecycle means active (all legacy blueprints stay valid).
 * A direction change never deletes a story: it marks it superseded (with a
 * pointer to the successor) or retired, so archived evidence stays addressable.
 */
export const STORY_LIFECYCLES = Object.freeze(["active", "superseded", "retired"]);

/** The three value-triple fields — the story exists for `so_that`. */
export const STORY_TRIPLE = Object.freeze(["as_a", "i_want", "so_that"]);

export const REQUIRED_TOP_FIELDS = Object.freeze([
  "vision",
  "problem",
  "outcomes",
  "roles",
  "out_of_scope",
  "user_stories",
]);

/**
 * The date story↔change registration became mandatory.
 *
 * Without a cutoff the very first run of this checker turns every in-flight
 * change red (measured 2026-12-11: 61 open change dirs, 16 of them created that
 * same day, none carrying `stories:`), which trains people to ignore the gate.
 * The spec says "任何**新建** change" — so the rule binds changes created ON OR
 * AFTER this date and reports older ones as `legacy` (warning, auditable).
 * 2026-12-12 is the day AFTER this contract landed: a change authored the same
 * day as the tool cannot be expected to satisfy it retroactively.
 * Moving the cutoff is a one-line, reviewable change.
 */
export const STORY_RELATION_CUTOFF = "2026-12-12";

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,79}$/;

/**
 * A repo id — the same vocabulary as a dispatch card's `repos[].id`, narrowed
 * to an explicit character set (design D2.2): no `/`, no `:`, ≤64 chars.
 *
 * The card side never validated the charset (`server/tide-task-card.js`
 * normalizeRepos only checks non-empty + unique), so a card id with a `/` would
 * be unusable here. It must fail LOUDLY at the blueprint (`STORY_LINKS_REPOS_INVALID`),
 * never degrade into "change not found" — that would blame the wrong file.
 * Machine paths stay on the CLI (`--repo id=path`), never in the blueprint.
 */
export const REPO_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function issue(code, path, message, extra = {}) {
  return { code, path, message, ...extra };
}

function isPlainObject(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function nonEmptyString(v) {
  return typeof v === "string" && v.trim() !== "";
}

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

/** ISO date (YYYY-MM-DD) that is a real calendar day, or null. */
export function parseIsoDate(value) {
  // YAML 1.1 parses an unquoted `date: 2026-12-11` into a Date object, and
  // forcing every author to quote dates is a trap. Accept both spellings.
  const raw = value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString().slice(0, 10) : value;
  if (typeof raw !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) return null;
  const t = Date.parse(`${raw.trim()}T00:00:00Z`);
  if (Number.isNaN(t)) return null;
  // Date.parse rolls 2026-02-30 over to March; round-trip to reject that.
  return new Date(t).toISOString().slice(0, 10) === raw.trim() ? raw.trim() : null;
}

// ── stories ────────────────────────────────────────────────────────────────

/** One scenario's stable id: the authored `id`, else its 1-based position. */
export function storyScenarioId(scenario, index) {
  const authored = typeof scenario?.id === "string" && scenario.id.trim() ? scenario.id.trim() : null;
  return authored ?? `A${Number(index) + 1}`;
}

/**
 * The fingerprint of a scenario's JUDGEMENT, not of its prose formatting.
 *
 * Evidence must be bound to what it proved. Tightening a `then` ("每周" →
 * "每周一 09:00 前") changes the hash, so old evidence no longer counts and the
 * story falls back to `ready` — that is user-story-acceptance「改验收即失效」
 * made mechanical instead of a promise (design D3 / task 4.x).
 *
 * FNV-1a 52-bit, NOT sha256: this module is imported by the web bundle
 * (story-verdict → BlueprintsPage), and `node:crypto` breaks the browser build
 * ("createHash is not exported by __vite-browser-external", caught by image
 * build 2026-12-11). The value is an internal change-detection fingerprint
 * (both sides recompute; nothing persists it), so collision resistance beyond
 * accidental is not needed. `shortcut: 52-bit non-crypto digest — fine for
 * change detection, NOT for adversarial content; upgrade to a pure-JS sha256
 * if evidence ever crosses a trust boundary.`
 */
export function scenarioHash(scenario) {
  const pick = (v) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "");
  // biome-ignore lint/suspicious/noThenProperty: Gherkin vocabulary (given/when/then), not a thenable
  const body = JSON.stringify({ given: pick(scenario?.given), when: pick(scenario?.when), then: pick(scenario?.then) });
  return fingerprint(body).slice(0, 16);
}

/**
 * Fingerprint of the whole commitment a change points at: the value triple plus
 * every scenario's judgement (id + G/W/T). Links, lifecycle, status and prose
 * formatting are deliberately excluded — editing links or retiring a story does
 * not silently invalidate an in-flight change's contract, while changing what
 * the story promises DOES. Pure and browser-safe (same FNV helper as scenarioHash).
 */
export function storyContractHash(story) {
  const pick = (v) => (typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "");
  const acceptance = asArray(story?.acceptance).map((scenario, index) => ({
    id: storyScenarioId(scenario, index),
    hash: scenarioHash(scenario),
  }));
  const body = JSON.stringify({
    id: nonEmptyString(story?.id) ? story.id.trim() : "",
    as_a: pick(story?.as_a),
    i_want: pick(story?.i_want),
    so_that: pick(story?.so_that),
    acceptance,
  });
  return fingerprint(body);
}

/** Normalised lifecycle: absent/unknown values read as "active" only where a gate falls back; validation flags typos. */
export function storyLifecycle(story) {
  return nonEmptyString(story?.lifecycle) ? story.lifecycle.trim() : "active";
}

/** Validate one story in isolation. `path` is a human pointer ("user_stories[2]"). */
export function validateStory(story, { path = "user_stories[]", roleIds = null, domainIds = null } = {}) {
  const errors = [];
  const warnings = [];
  const at = (suffix) => `${path}${suffix}`;

  if (!isPlainObject(story)) {
    errors.push(issue("STORY_NOT_OBJECT", path, "story 必须是对象（含 id / as_a / i_want / so_that / acceptance）"));
    return { errors, warnings };
  }

  if (!nonEmptyString(story.id)) errors.push(issue("STORY_ID_MISSING", at(".id"), "story 缺 id"));
  else if (!ID_RE.test(story.id.trim())) {
    errors.push(issue("STORY_ID_INVALID", at(".id"), `story id「${story.id}」不合法（字母数字开头，2-80 位，允许 . _ : -）`));
  }

  // The value triple. `so_that` carries the reason the story exists at all —
  // a story without it is a task in costume (spec: 缺价值陈述即红).
  for (const field of STORY_TRIPLE) {
    if (!nonEmptyString(story[field])) {
      errors.push(issue(
        field === "so_that" ? "STORY_VALUE_MISSING" : "STORY_TRIPLE_MISSING",
        at(`.${field}`),
        field === "so_that"
          ? `story「${story.id ?? "?"}」缺 so_that（价值陈述）——没有「为什么做」就不是用户故事`
          : `story「${story.id ?? "?"}」缺 ${field}`,
      ));
    }
  }

  if (story.status !== undefined && !STORY_STATUSES.includes(story.status)) {
    errors.push(issue("STORY_STATUS_INVALID", at(".status"), `story「${story.id ?? "?"}」status=${story.status} 不在 ${STORY_STATUSES.join("/")}`));
  }

  // Direction lifecycle (orthogonal to acceptance status). Missing = active.
  if (story.lifecycle !== undefined) {
    if (!nonEmptyString(story.lifecycle) || !STORY_LIFECYCLES.includes(String(story.lifecycle).trim())) {
      errors.push(issue("STORY_LIFECYCLE_INVALID", at(".lifecycle"), `story「${story.id ?? "?"}」lifecycle=${story.lifecycle} 不在 ${STORY_LIFECYCLES.join("/")}`));
    }
  }
  if (story.superseded_by !== undefined) {
    if (!nonEmptyString(story.superseded_by)) {
      errors.push(issue("STORY_SUPERSEDED_BY_INVALID", at(".superseded_by"), "superseded_by 必须是非空 story id"));
    } else if (!ID_RE.test(String(story.superseded_by).trim())) {
      errors.push(issue("STORY_SUPERSEDED_BY_INVALID", at(".superseded_by"), `superseded_by「${story.superseded_by}」不是合法 story id`));
    } else if (String(story.superseded_by).trim() === String(story.id ?? "").trim()) {
      errors.push(issue("STORY_SUPERSEDED_BY_SELF", at(".superseded_by"), `story「${story.id}」不能 supersede 自己`));
    }
  }
  const lifecycle = nonEmptyString(story.lifecycle) ? String(story.lifecycle).trim() : "active";
  if (lifecycle === "superseded" && !nonEmptyString(story.superseded_by)) {
    errors.push(issue("STORY_SUPERSEDED_BY_MISSING", at(".superseded_by"), `story「${story.id ?? "?"}」lifecycle=superseded 必须给 superseded_by（指向后继 story）`));
  }
  if (lifecycle !== "superseded" && story.superseded_by !== undefined) {
    errors.push(issue("STORY_SUPERSEDED_BY_UNEXPECTED", at(".superseded_by"), `story「${story.id ?? "?"}」lifecycle=${lifecycle} 不应带 superseded_by`));
  }
  if (story.lifecycle_reason !== undefined && !nonEmptyString(story.lifecycle_reason)) {
    errors.push(issue("STORY_LIFECYCLE_REASON_INVALID", at(".lifecycle_reason"), "lifecycle_reason 必须是非空句子"));
  }

  const acceptance = asArray(story.acceptance);
  if (acceptance.length === 0) {
    errors.push(issue("STORY_ACCEPTANCE_MISSING", at(".acceptance"), `story「${story.id ?? "?"}」没有 acceptance（至少一条 Given/When/Then）`));
  }
  const seenScenarioIds = new Set();
  acceptance.forEach((scenario, i) => {
    const spath = at(`.acceptance[${i}]`);
    if (!isPlainObject(scenario)) {
      errors.push(issue("SCENARIO_NOT_OBJECT", spath, "acceptance 场景必须是对象（given/when/then）"));
      return;
    }
    for (const seg of ["given", "when", "then"]) {
      if (!nonEmptyString(scenario[seg])) {
        errors.push(issue(
          "SCENARIO_SEGMENT_MISSING",
          `${spath}.${seg}`,
          `场景「${storyScenarioId(scenario, i)}」缺 ${seg.toUpperCase()} 段——三段缺一即不可独立重跑`,
        ));
      }
    }
    const sid = storyScenarioId(scenario, i);
    if (seenScenarioIds.has(sid)) {
      errors.push(issue("SCENARIO_ID_DUPLICATE", `${spath}.id`, `场景 id「${sid}」在同一 story 内重复——证据无法定位到唯一判据`));
    }
    seenScenarioIds.add(sid);
  });

  // links.changes[] is the blueprint side of the two-sided registration.
  const links = story.links;
  if (links !== undefined && !isPlainObject(links)) {
    errors.push(issue("STORY_LINKS_INVALID", at(".links"), "links 必须是对象（{ changes: [] }）"));
  } else if (isPlainObject(links)) {
    if (links.changes !== undefined && !Array.isArray(links.changes)) {
      errors.push(issue("STORY_LINKS_CHANGES_INVALID", at(".links.changes"), "links.changes 必须是 change id 数组"));
    }
    for (const c of asArray(links.changes)) {
      if (!nonEmptyString(c) || !ID_RE.test(String(c).trim())) {
        errors.push(issue("STORY_LINK_CHANGE_INVALID", at(".links.changes"), `links.changes 里的「${c}」不是合法 change id`));
      }
    }
    // links.repos[] is the cross-repo locator: WHICH repos the changes above
    // live in. Ids only — a path or branch here would put a machine fact into
    // the blueprint, where no reader can resolve it (design D1/D2.2).
    let reposShaped = true;
    if (links.repos !== undefined) {
      if (!Array.isArray(links.repos)) {
        errors.push(issue("STORY_LINKS_REPOS_INVALID", at(".links.repos"), "links.repos 必须是 repo id 数组（如 [fd-recruitment-mcp]）"));
        reposShaped = false;
      } else {
        const seenRepos = new Set();
        for (const raw of links.repos) {
          const repo = typeof raw === "string" ? raw.trim() : "";
          if (!repo) {
            errors.push(issue("STORY_LINKS_REPOS_INVALID", at(".links.repos"), "links.repos 含空值/非字符串——repo id 必须是非空字符串"));
            reposShaped = false;
          } else if (!REPO_ID_RE.test(repo)) {
            errors.push(issue(
              "STORY_LINKS_REPOS_INVALID",
              at(".links.repos"),
              `links.repos 里的「${raw}」不是 repo id（字母数字开头，≤64 位，允许 . _ -；本机路径/分支走 CLI --repo id=path，不进蓝图）`,
            ));
            reposShaped = false;
          } else if (seenRepos.has(repo)) {
            errors.push(issue("STORY_LINKS_REPOS_INVALID", at(".links.repos"), `links.repos 里「${repo}」重复——同一 repo 只登记一次`));
            reposShaped = false;
          } else {
            seenRepos.add(repo);
          }
        }
      }
    }
    // Shape first, orphan second (design D2.1): one broken locator reports the
    // upstream error only, so a test can pin exactly which rule fired.
    const changesShaped = links.changes === undefined || Array.isArray(links.changes);
    if (reposShaped && changesShaped && Array.isArray(links.repos) && links.repos.length > 0 && asArray(links.changes).length === 0) {
      errors.push(issue("STORY_LINKS_REPOS_ORPHAN", at(".links.repos"), "links.repos 非空但 links.changes 为空/缺——定位器没有定位对象"));
    }
    // Relations are id-only (spec: 关系解耦). A pasted title/status is the
    // beginning of a third copy of the truth. `repos` is an id list, so it is
    // NOT an extra key — it was moved out of the denylist by design D2.4.
    for (const key of Object.keys(links)) {
      if (key !== "changes" && key !== "repos") {
        warnings.push(issue("STORY_LINKS_EXTRA_KEY", at(`.links.${key}`), `links 只登记 id；「${key}」不复述对方内容`));
      }
    }
  }

  // Optional filter dimensions. A dangling role/domain id is a typo that would
  // silently vanish from the dashboard filter — so it is an error, not a warning.
  for (const r of asArray(story.roles)) {
    if (roleIds && !roleIds.has(String(r))) {
      errors.push(issue("STORY_ROLE_UNKNOWN", at(".roles"), `story「${story.id ?? "?"}」引用未知角色「${r}」（roles[] 里没有）`));
    }
  }
  for (const d of asArray(story.domains)) {
    if (domainIds && !domainIds.has(String(d))) {
      errors.push(issue("STORY_DOMAIN_UNKNOWN", at(".domains"), `story「${story.id ?? "?"}」引用未知领域「${d}」（uses.domains 里没有）`));
    }
  }

  return { errors, warnings };
}

// ── uses ───────────────────────────────────────────────────────────────────

/**
 * `uses` points at the platform capability map. Three species, three sources
 * (task 2.3): domains → web/public/domains.json `.domains[].id`, capabilities
 * → site-plaza/capability-domains.json `.domains[].slug`, components →
 * facet-components' own export list.
 *
 * A reference to something that does not exist is red and NAMED: a blueprint
 * that cites a phantom domain reads like a plan while being a wish.
 */
export function validateUses(uses, sources) {
  const errors = [];
  const warnings = [];
  if (uses === undefined || uses === null) return { errors, warnings };
  if (!isPlainObject(uses)) {
    errors.push(issue("USES_NOT_OBJECT", "uses", "uses 必须是对象（domains/components/capabilities 三个数组）"));
    return { errors, warnings };
  }
  const species = [
    ["domains", "DOMAIN", "领域"],
    ["components", "COMPONENT", "组件"],
    ["capabilities", "CAPABILITY", "能力轴"],
  ];
  for (const [key, CODE, label] of species) {
    const values = uses[key];
    if (values === undefined) continue;
    if (!Array.isArray(values)) {
      errors.push(issue("USES_SPECIES_NOT_ARRAY", `uses.${key}`, `uses.${key} 必须是 id 数组`));
      continue;
    }
    if (!sources) {
      warnings.push(issue(`USES_${CODE}_UNVERIFIED`, `uses.${key}`, `uses.${key} 无法核验：调用方没有提供来源索引`));
      continue;
    }
    const known = sources[key];
    if (!known || typeof known.has !== "function") {
      warnings.push(issue(`USES_${CODE}_SOURCE_MISSING`, `uses.${key}`, `uses.${key} 的来源索引缺失（${key}）`));
      continue;
    }
    for (const value of values) {
      const id = String(value ?? "").trim();
      if (!id) {
        errors.push(issue("USES_EMPTY_ID", `uses.${key}`, `uses.${key} 含空 id`));
      } else if (!known.has(id)) {
        errors.push(issue(`USES_${CODE}_UNKNOWN`, `uses.${key}`, `${label}「${id}」不在平台能力图（${key}）里——引用不存在即红`));
      }
    }
  }
  return { errors, warnings };
}

/**
 * Component ids from facet-components' index (its export list IS the species
 * list; a second hardcoded copy would drift the day a component is renamed).
 */
export function componentIdsFromIndexText(text) {
  const ids = new Set();
  // Matches `export { DataTable } from <specifier>` and multi-name re-exports.
  // (The example specifier is deliberately spelled out of band: this comment
  // is scanned as raw text by check-import-integrity, and a literal relative
  // path here reads as a broken link — the module lives in facet-components,
  // not lib/.)
  for (const m of String(text ?? "").matchAll(/export\s*\{([^}]*)\}\s*from/g)) {
    for (const raw of m[1].split(",")) {
      const name = raw.trim().split(/\s+as\s+/).pop()?.trim();
      if (name) ids.add(name);
    }
  }
  return ids;
}

// ── blueprint document ─────────────────────────────────────────────────────

/**
 * Validate one parsed blueprint document.
 *
 * `sources` = { domains:Set, components:Set, capabilities:Set } — omitted by the
 * pure tests (uses then yields warnings, never silent passes).
 */
export function validateBlueprint(doc, { file = "blueprint", sources = null } = {}) {
  const errors = [];
  const warnings = [];

  if (!isPlainObject(doc)) {
    return { ok: false, errors: [issue("BLUEPRINT_NOT_OBJECT", file, "蓝图必须是 YAML 映射（顶层键值）")], warnings };
  }

  if (doc.schema !== undefined && doc.schema !== PRODUCT_BLUEPRINT_SCHEMA) {
    warnings.push(issue("BLUEPRINT_SCHEMA_UNKNOWN", "schema", `schema「${doc.schema}」不是 ${PRODUCT_BLUEPRINT_SCHEMA}（按 v1 规则校验）`));
  }

  for (const field of REQUIRED_TOP_FIELDS) {
    const value = doc[field];
    if (value === undefined || value === null) {
      errors.push(issue("BLUEPRINT_FIELD_MISSING", field, `蓝图缺「${field}」`));
    }
  }

  for (const field of ["vision", "problem"]) {
    if (doc[field] !== undefined && !nonEmptyString(doc[field])) {
      errors.push(issue("BLUEPRINT_FIELD_EMPTY", field, `「${field}」不能为空`));
    }
  }

  // out_of_scope is the anti-scope-creep wall: missing is HARSH red, empty too.
  if (doc.out_of_scope !== undefined) {
    const scope = doc.out_of_scope;
    const items = Array.isArray(scope) ? scope : (nonEmptyString(scope) ? [scope] : []);
    if (items.length === 0) {
      errors.push(issue("BLUEPRINT_OUT_OF_SCOPE_EMPTY", "out_of_scope", "out_of_scope 为空——「不做什么」是防蔓延必需，至少一条"));
    }
    items.forEach((item, i) => {
      const text = typeof item === "string" ? item : item?.text;
      if (!nonEmptyString(text)) errors.push(issue("BLUEPRINT_OUT_OF_SCOPE_ITEM", `out_of_scope[${i}]`, "out_of_scope 每条必须是非空句子"));
    });
  }

  // 目标契约（development-lanes 2026-12-20）：可选字段；出现即校验，不破坏存量蓝图。
  if (doc.benchmark !== undefined) {
    if (!isPlainObject(doc.benchmark)) {
      errors.push(issue("BLUEPRINT_BENCHMARK_INVALID", "benchmark", "benchmark 必须是对象（frontier / gap / lead_criterion 三件套）"));
    } else {
      for (const key of ["frontier", "gap", "lead_criterion"]) {
        if (!nonEmptyString(doc.benchmark[key])) {
          errors.push(issue("BLUEPRINT_BENCHMARK_FIELD_MISSING", `benchmark.${key}`, `benchmark.${key} 缺——世界级基准必须写清 frontier / gap / lead_criterion`));
        }
      }
    }
  }
  for (const field of ["principles", "anti_goals"]) {
    if (doc[field] === undefined) continue;
    const code = field === "principles" ? "BLUEPRINT_PRINCIPLES_INVALID" : "BLUEPRINT_ANTI_GOALS_INVALID";
    if (!Array.isArray(doc[field]) || doc[field].length === 0) {
      errors.push(issue(code, field, `${field} 必须是非空句子数组`));
      continue;
    }
    doc[field].forEach((item, i) => {
      if (!nonEmptyString(item)) errors.push(issue(code, `${field}[${i}]`, `${field} 每条必须是非空句子`));
    });
  }

  const roleIds = new Set();
  if (doc.roles !== undefined) {
    if (!Array.isArray(doc.roles) || doc.roles.length === 0) {
      errors.push(issue("BLUEPRINT_ROLES_EMPTY", "roles", "roles 为空——蓝图必须说清「谁用」"));
    } else {
      doc.roles.forEach((role, i) => {
        const rpath = `roles[${i}]`;
        if (!isPlainObject(role)) {
          errors.push(issue("BLUEPRINT_ROLE_NOT_OBJECT", rpath, "role 必须是对象（id/name/wants）"));
          return;
        }
        if (!nonEmptyString(role.name)) errors.push(issue("BLUEPRINT_ROLE_NAME", `${rpath}.name`, "role 缺 name"));
        // Spec: 每个角色至少一句「他要什么」.
        if (!nonEmptyString(role.wants)) errors.push(issue("BLUEPRINT_ROLE_WANTS", `${rpath}.wants`, `角色「${role.name ?? i}」缺 wants（他要什么）`));
        if (role.id !== undefined) {
          if (!nonEmptyString(role.id) || !ID_RE.test(String(role.id).trim())) {
            errors.push(issue("BLUEPRINT_ROLE_ID", `${rpath}.id`, `role id「${role.id}」不合法`));
          } else if (roleIds.has(role.id.trim())) {
            errors.push(issue("BLUEPRINT_ROLE_ID_DUPLICATE", `${rpath}.id`, `role id「${role.id}」重复`));
          } else {
            roleIds.add(role.id.trim());
          }
        }
      });
    }
  }

  if (doc.outcomes !== undefined) {
    if (!Array.isArray(doc.outcomes) || doc.outcomes.length === 0) {
      warnings.push(issue("BLUEPRINT_OUTCOMES_EMPTY", "outcomes", "outcomes 为空——没有可判结果时「做成什么样」不可验收"));
    } else {
      doc.outcomes.forEach((o, i) => {
        const text = typeof o === "string" ? o : o?.text;
        if (!nonEmptyString(text)) errors.push(issue("BLUEPRINT_OUTCOME_ITEM", `outcomes[${i}]`, "outcome 必须是非空句子"));
      });
    }
  }

  // version monotonic contract (task 2.4): integer, and history readable.
  if (doc.version !== undefined) {
    if (!Number.isInteger(doc.version) || doc.version < 1) {
      errors.push(issue("BLUEPRINT_VERSION_INVALID", "version", "version 必须是 ≥1 的整数"));
    }
  } else {
    errors.push(issue("BLUEPRINT_VERSION_MISSING", "version", "蓝图缺 version（修订必须留痕）"));
  }
  if (doc.history !== undefined) {
    if (!Array.isArray(doc.history)) {
      errors.push(issue("BLUEPRINT_HISTORY_INVALID", "history", "history 必须是数组"));
    } else {
      doc.history.forEach((h, i) => {
        if (!isPlainObject(h)) {
          errors.push(issue("BLUEPRINT_HISTORY_ENTRY", `history[${i}]`, "history 每条必须是 {version,date,note}"));
          return;
        }
        if (!Number.isInteger(h.version) || h.version < 1) errors.push(issue("BLUEPRINT_HISTORY_VERSION", `history[${i}].version`, "history.version 必须是 ≥1 的整数"));
        else if (Number.isInteger(doc.version) && h.version > doc.version) {
          errors.push(issue("BLUEPRINT_HISTORY_FUTURE", `history[${i}].version`, `history 记了 version ${h.version}，大于当前 ${doc.version}`));
        }
        if (!parseIsoDate(h.date)) errors.push(issue("BLUEPRINT_HISTORY_DATE", `history[${i}].date`, "history.date 必须是真实的 YYYY-MM-DD"));
        if (!nonEmptyString(h.note)) errors.push(issue("BLUEPRINT_HISTORY_NOTE", `history[${i}].note`, "history.note 缺（一句话变更理由）"));
      });
    }
  }

  const domainIds = new Set(asArray(doc.uses?.domains).map((d) => String(d)));
  const storyIds = new Set();
  const storyById = new Map();
  if (doc.user_stories !== undefined) {
    if (!Array.isArray(doc.user_stories) || doc.user_stories.length === 0) {
      errors.push(issue("BLUEPRINT_STORIES_EMPTY", "user_stories", "user_stories 为空——蓝图至少要有 1 条用户故事"));
    } else {
      doc.user_stories.forEach((story, i) => {
        const path = `user_stories[${i}]`;
        const r = validateStory(story, { path, roleIds: roleIds.size ? roleIds : null, domainIds: domainIds.size ? domainIds : null });
        errors.push(...r.errors);
        warnings.push(...r.warnings);
        const id = nonEmptyString(story?.id) ? story.id.trim() : null;
        if (id) {
          if (storyIds.has(id)) errors.push(issue("BLUEPRINT_STORY_ID_DUPLICATE", `${path}.id`, `story id「${id}」在蓝图内重复`));
          storyIds.add(id);
          storyById.set(id, story);
        }
      });
      // Direction pointers must resolve inside the blueprint to a live target:
      // a dangling superseded_by is how a retired commitment quietly becomes an orphan.
      doc.user_stories.forEach((story, i) => {
        const path = `user_stories[${i}]`;
        if (!isPlainObject(story) || !nonEmptyString(story.superseded_by)) return;
        const target = story.superseded_by.trim();
        if (!storyById.has(target)) {
          errors.push(issue("STORY_SUPERSEDED_BY_UNKNOWN", `${path}.superseded_by`, `story「${story.id ?? "?"}」的 superseded_by「${target}」在本蓝图不存在`));
          return;
        }
        if (storyLifecycle(storyById.get(target)) === "retired") {
          errors.push(issue("STORY_SUPERSEDED_BY_RETIRED", `${path}.superseded_by`, `story「${story.id ?? "?"}」的 superseded_by「${target}」本身已 retired——替代目标必须仍有效`));
        }
      });
    }
  }

  const usesResult = validateUses(doc.uses, sources);
  errors.push(...usesResult.errors);
  warnings.push(...usesResult.warnings);

  return { ok: errors.length === 0, errors, warnings };
}

// ── version monotonic (task 2.4) ───────────────────────────────────────────

/**
 * Everything except the version bookkeeping itself — what "content changed"
 * means for the monotonic check.
 */
export function contentFingerprint(doc) {
  if (!isPlainObject(doc)) return "";
  const { version, history, updated, ...rest } = doc;
  return fingerprint(JSON.stringify(sortDeep(rest)));
}

/** FNV-1a 64-bit, hex. See scenarioHash for why not sha256 (browser bundle). */
function fingerprint(body) {
  let h = 0xcbf29ce484222325n;
  for (let i = 0; i < body.length; i += 1) {
    h ^= BigInt(body.charCodeAt(i));
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, "0");
}

function sortDeep(value) {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (!isPlainObject(value)) return value;
  const out = {};
  for (const key of Object.keys(value).sort()) out[key] = sortDeep(value[key]);
  return out;
}

/**
 * Story-id set of a blueprint. Ids only: a rewrite renames them, while an edit
 * that keeps every id keeps this set identical (文案不算重写).
 *
 * Deliberately exported and shared: `lib/blueprint-impact.js` (task 2.2) MUST
 * reuse these two functions instead of writing a second Jaccard — two
 * implementations of "the same story set" would drift exactly where the
 * rewrite gate reads.
 */
export function storyIdSet(doc) {
  const out = new Set();
  for (const story of asArray(doc?.user_stories)) {
    const id = nonEmptyString(story?.id) ? story.id.trim() : null;
    if (id) out.add(id);
  }
  return out;
}

/** Jaccard similarity of two id sets. Two empty sets read as "unchanged" (1). */
export function storyIdJaccard(before, after) {
  const a = before instanceof Set ? before : new Set(before ?? []);
  const b = after instanceof Set ? after : new Set(after ?? []);
  if (a.size === 0 && b.size === 0) return 1;
  let inter = 0;
  for (const id of a) if (b.has(id)) inter += 1;
  const union = a.size + b.size - inter;
  return union === 0 ? 1 : inter / union;
}

/**
 * The `history[]` note(s) attached to `version`, joined — or `null` when that
 * version has no entry at all (which is the signal itself). An entry with an
 * empty note returns "" (present but silent) and leaves the note-shape rule to
 * validateBlueprint's BLUEPRINT_HISTORY_NOTE — two rules, two codes.
 */
function currentVersionNotes(doc, version) {
  if (!Number.isInteger(version)) return null;
  const entries = asArray(doc?.history).filter((h) => isPlainObject(h) && h.version === version);
  if (entries.length === 0) return null;
  return entries.map((h) => (typeof h.note === "string" ? h.note : "")).join(" ");
}

/**
 * Compare the committed blueprint with the working copy. Editing content
 * without raising `version` is exactly the silent revision this contract
 * forbids — reported at the level the caller asks for (`warn` by default,
 * `error` when a release gate wants it hard).
 *
 * Three judgements ride the SAME `problems` channel (design D3, 2026-12-12:
 * one channel, one level — the caller wraps every problem as `WARN_` and
 * `--strict` promotes them together; do not fork a level per code):
 *
 *   VERSION_NOT_BUMPED            content moved, version did not move up
 *   BLUEPRINT_HISTORY_CURRENT_MISSING  version > 1 with no history entry for it
 *   BLUEPRINT_REWRITE_UNDECLARED  story set mostly replaced, note never says so
 *
 * The history gate is INDEPENDENT of `changed`: bumping the version alone is
 * precisely the shape it must catch (PROBE2: `p2.version=7` used to pass).
 */
export function checkVersionMonotonic(previous, next) {
  if (!isPlainObject(previous) || !isPlainObject(next)) return { changed: false, ok: true, problems: [] };
  const changed = contentFingerprint(previous) !== contentFingerprint(next);
  const prevVersion = Number.isInteger(previous.version) ? previous.version : null;
  const nextVersion = Number.isInteger(next.version) ? next.version : null;
  const currentNotes = currentVersionNotes(next, nextVersion);
  const problems = [];

  // Existing rule: the body moved, so the version must have moved up.
  if (changed) {
    if (nextVersion === null) {
      problems.push(issue("VERSION_MISSING", "version", "内容变了但 version 缺失"));
    } else if (prevVersion === null || nextVersion <= prevVersion) {
      problems.push(issue("VERSION_NOT_BUMPED", "version", `内容变化但 version 未递增（上一版 ${prevVersion ?? "?"} → 本版 ${nextVersion}）`));
    }
  }

  // Gate A: the current version must say why it exists. A bump with no entry
  // throws the reason away permanently, and `history` is the only place a
  // later reader can find "why this story disappeared".
  if (nextVersion !== null && nextVersion > 1 && currentNotes === null) {
    problems.push(issue(
      "BLUEPRINT_HISTORY_CURRENT_MISSING",
      "history",
      `version 已是 ${nextVersion}，但 history[] 没有 version ${nextVersion} 的条目——抬版本不写理由，等于把「为什么改」永久丢掉（补 {version: ${nextVersion}, date, note}）`,
    ));
  }

  // Gate B: a wholesale rewrite is a legal move (career v4 was one); what is
  // illegal is doing it silently. Acceptance ids live in the diff, so the
  // signal is the story-id set, never the prose.
  // Pure additions never count: Jaccard goes below 0.5 on any small set once
  // enough stories are appended (3→7 is 0.43), yet nothing was removed and
  // nothing a reader could lose. The signal is vanished ids, not overlap.
  if (changed) {
    const before = storyIdSet(previous);
    const after = storyIdSet(next);
    const removed = [...before].filter((id) => !after.has(id));
    const overlap = storyIdJaccard(before, after);
    const declared = currentNotes !== null && /重写|rewrite/i.test(currentNotes);
    if (removed.length > 0 && overlap < 0.5 && !declared) {
      problems.push(issue(
        "BLUEPRINT_REWRITE_UNDECLARED",
        "user_stories",
        `故事集 ${before.size} → ${after.size} 条、与上一版重合度 Jaccard ${overlap.toFixed(2)} < 0.5，但 version ${nextVersion ?? "?"} 的 history note 未写「重写/rewrite」——重写合法，瞒着改不合法`,
      ));
    }
  }

  return { changed, ok: problems.length === 0, problems };
}

// ── change-side declaration (group 3) ──────────────────────────────────────

/**
 * Split a leading `---` frontmatter block from the body. Returns the raw block
 * (no delimiters) and the remaining text, so both the machine field and the
 * human `## Stories` section are read from ONE file.
 */
export function splitFrontmatter(text) {
  const src = String(text ?? "");
  const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { frontmatter: null, body: src };
  return { frontmatter: m[1], body: src.slice(m[0].length) };
}

/**
 * Minimal frontmatter reader for the three keys this contract owns.
 *
 * Deliberately not js-yaml: the rule engine has to run in a checkout with no
 * node_modules (the 8GB lane), and the shapes needed here are three known keys.
 * Anything it cannot read is reported, never silently dropped.
 */
export function parseStoryFrontmatter(frontmatter) {
  const out = { stories: null, storyNone: false, storyExemptReason: null, lane: null, errors: [] };
  if (frontmatter === null || frontmatter === undefined) return out;
  const lines = String(frontmatter).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const m = line.match(/^([A-Za-z_][A-Za-z0-9_-]*)\s*:\s*(.*)$/);
    if (!m) continue;
    const [, key, rawValue] = m;
    const value = rawValue.trim();
    if (key === "stories") {
      if (value.startsWith("[")) {
        if (!value.endsWith("]")) {
          out.errors.push(issue("STORIES_FRONTMATTER_UNREADABLE", "stories", "stories 的内联数组没有闭合的 ]"));
          continue;
        }
        const inner = value.slice(1, -1).trim();
        out.stories = inner ? inner.split(",").map((s) => unquote(s.trim())).filter(Boolean) : [];
      } else if (value === "") {
        // Block list: following `- id` lines at any indent.
        const items = [];
        for (let j = i + 1; j < lines.length; j++) {
          const itemLine = lines[j];
          if (!itemLine.trim()) continue;
          const item = itemLine.match(/^\s*-\s*(.+)$/);
          if (!item) break;
          items.push(unquote(item[1].trim()));
          i = j;
        }
        out.stories = items;
      } else {
        out.stories = [unquote(value)];
      }
    } else if (key === "story") {
      if (unquote(value) === "none") out.storyNone = true;
      else out.errors.push(issue("STORY_FIELD_UNKNOWN", "story", `story: 只接受 none（关联故事请用 stories: [...]），收到「${value}」`));
    } else if (key === "story_exempt_reason") {
      out.storyExemptReason = unquote(value);
    } else if (key === "lane") {
      const lane = unquote(value);
      if (["deep", "demo", "fix"].includes(lane)) out.lane = lane;
      else out.errors.push(issue("LANE_FIELD_UNKNOWN", "lane", `lane: 只接受 deep / demo / fix，收到「${value}」`));
    }
  }
  return out;
}

function unquote(value) {
  const v = String(value ?? "").trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) return v.slice(1, -1).trim();
  return v;
}

/** Story ids written in the human `## Stories` section (authority = frontmatter). */
export function parseStoriesSection(body) {
  const text = String(body ?? "");
  const heading = text.match(/^##\s+Stories\s*$/im);
  if (!heading) return { present: false, ids: [], none: false };
  const rest = text.slice(heading.index + heading[0].length);
  const next = rest.search(/^##\s+/m);
  const section = next === -1 ? rest : rest.slice(0, next);
  const ids = [];
  let none = false;
  for (const rawLine of section.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^(none|story:\s*none|（无）|无——)/i.test(line.replace(/^[-*]\s*/, ""))) none = true;
    const bullet = line.match(/^[-*]\s*(.+)$/);
    const candidates = [];
    for (const code of line.matchAll(/`([^`]+)`/g)) candidates.push(code[1].trim());
    if (bullet) candidates.push(bullet[1].split(/[\s—–:：]/)[0].trim());
    for (const c of candidates) {
      if (ID_RE.test(c) && !ids.includes(c)) ids.push(c);
    }
  }
  return { present: true, ids, none };
}

export function parseChangeStoryDeclaration(proposalText) {
  const { frontmatter, body } = splitFrontmatter(proposalText);
  const fm = parseStoryFrontmatter(frontmatter);
  const section = parseStoriesSection(body);
  return {
    hasFrontmatter: frontmatter !== null,
    stories: fm.stories ?? [],
    storyNone: fm.storyNone,
    storyExemptReason: fm.storyExemptReason,
    lane: fm.lane ?? null,
    section,
    errors: fm.errors,
  };
}

/**
 * Gate one change's declaration (task 3.1).
 *
 * Two paths out of "this change has no story": declare `stories:` (non-empty)
 * or declare `story: none` + a reason. Both absent is red — that is the whole
 * point of forcing the relation. `created` before the cutoff reads as legacy:
 * the shape is reported as a warning so the 40+ in-flight changes are not
 * rewritten by a checker that landed after them.
 */
export function validateChangeStoryDeclaration({ changeId, proposalText, created = null, archived = false, cutoff = STORY_RELATION_CUTOFF }) {
  const decl = parseChangeStoryDeclaration(proposalText);
  const errors = [];
  const warnings = [];
  const createdDate = parseIsoDate(created);
  // ARCHIVED is legacy by definition: the archive rename stamps the date dir,
  // so without this arm a finished pre-cutoff change flipped from legacy-WARN
  // to ERROR the moment the sweep archived it (measured 2026-12-14:
  // ops-break-glass-operator / tide-fleet-workload-evacuation went red at
  // archive time). Archiving must never mint new reds.
  const legacy = archived || !createdDate || createdDate < cutoff;
  const push = (entry) => (legacy ? warnings : errors).push(legacy ? { ...entry, legacy: true } : entry);
  // Parser-level errors (e.g. the legacy `story: <id>` form) take the same
  // legacy arm: a frozen archive row must not go red for a shape the contract
  // retired after it landed.
  for (const e of decl.errors) push(e);
  const at = "proposal.md";

  if (decl.storyNone && decl.stories.length > 0) {
    errors.push(issue("STORY_DECLARATION_CONFLICT", at, "既写了 stories: [...] 又写了 story: none——二选一"));
  }

  if (!decl.storyNone && decl.stories.length === 0) {
    push(issue(
      "STORY_DECLARATION_MISSING",
      at,
      "proposal 既无 `stories:`（非空）也无 `story: none` + `story_exempt_reason`。两条路径任选：关联用户故事，或声明豁免并写理由",
    ));
  }

  if (decl.storyNone && !nonEmptyString(decl.storyExemptReason)) {
    push(issue("STORY_EXEMPT_REASON_MISSING", at, "story: none 必须配 story_exempt_reason（审计视图会列出全部豁免与理由）"));
  }

  // 三车道（2026-12-20）：lane: deep 是能力切片，必须挂在用户故事上——不许走 story: none 豁免。
  if (decl.lane === "deep" && decl.stories.length === 0) {
    push(issue("DEEP_LANE_STORY_REQUIRED", at, "lane: deep 必须关联至少一条用户故事（frontmatter stories: [...] + 正文 ## Stories）"));
  }

  for (const id of decl.stories) {
    if (!ID_RE.test(id)) errors.push(issue("STORY_ID_INVALID", at, `stories 里的「${id}」不是合法 story id`));
  }

  if (decl.stories.length > 0) {
    if (!decl.section.present) {
      push(issue("STORIES_SECTION_MISSING", at, "proposal 缺 `## Stories` 段（人可读的那一侧登记；与 frontmatter 一起构成 change 侧登记）"));
    } else {
      const declared = [...new Set(decl.stories)].sort();
      const inSection = [...new Set(decl.section.ids)].sort();
      if (JSON.stringify(declared) !== JSON.stringify(inSection)) {
        errors.push(issue(
          "STORIES_SECTION_MISMATCH",
          at,
          `frontmatter stories=[${declared.join(", ")}] 与 ## Stories 段 [${inSection.join(", ")}] 不一致——以机器可读字段为准，两处必须同集`,
        ));
      }
    }
  } else if (decl.storyNone && decl.section.present && decl.section.ids.length > 0) {
    errors.push(issue("STORIES_SECTION_MISMATCH", at, `声明 story: none，但 ## Stories 段列了 [${decl.section.ids.join(", ")}]`));
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    legacy,
    declaration: {
      changeId,
      created: createdDate,
      stories: [...new Set(decl.stories)],
      storyNone: decl.storyNone,
      storyExemptReason: decl.storyExemptReason ?? null,
      lane: decl.lane ?? null,
      hasSection: decl.section.present,
    },
  };
}

// ── two-sided consistency (task 3.2) ───────────────────────────────────────

/**
 * The only two legal exits for a dangling `(change, story)` edge (design D4).
 * Both are expressed in EXISTING files — `rehang` edits the change's
 * `stories:` plus the successor story's `links.changes`; `waive` uses the
 * `story: none` + `story_exempt_reason` channel `story-change-relation` already
 * owns. There is no third exit (archive included), and no new ledger.
 */
export const RELATION_LEGAL_EXITS = Object.freeze(["rehang", "waive"]);

/**
 * Cross-check the two registrations, in this repo and across declared repos.
 *
 *   blueprint side: user_stories[].links.changes[] (+ links.repos[])
 *   change side:    proposal frontmatter stories[]
 *
 * A relation is true only when BOTH say so; one-sided registration names the
 * two sides, because "which one is wrong" is a human decision, and guessing
 * would silently drop a story from the board.
 *
 * `stories` is the flat projection [{id, changes:[...], repos:[...]}].
 * `changes` rows carry `repo` (a repo id; null/absent = THIS repo) plus the
 * `ref` / `sha` they were read at, so a message names the exact bytes a human
 * must re-read (design D2.7/D3). `federated` is the per-repo read record
 * ({repo, ref}) used to label the search space even for a repo with zero rows.
 *
 * Search space (design D2.5): a story resolves its changes against THIS repo
 * first, then ONLY the repos that story itself declared. Another story's
 * `repos` MUST NOT widen this story's search — otherwise one neighbour's
 * blanket declaration would let a story with no `repos` pass silently, which
 * is the exact bug shape F18 exists to kill (scenario 不得借道).
 *
 * Duplicate ids inside ONE repo keep the last row in input order (history
 * re-archive, `loadChanges` parity); `RELATION_CHANGE_AMBIGUOUS` fires only
 * when the same id lands in ≥2 DIFFERENT declared repos — we never guess.
 *
 * Two result channels, on purpose (design D4/D5): a LOCAL phantom story is an
 * error (our typo, ours to fix); a FOREIGN one is a warning
 * (`RELATION_STORY_UNKNOWN_FOREIGN`) — one run loads one product's blueprints,
 * so a foreign story id is not ours to judge, but silence is how the cross-repo
 * shape used to read green. Warnings enter the impact report and the caller's
 * `--strict` promotion; errors alone never carry the foreign case.
 */
export function crossCheckRelations({ stories = [], changes = [], federated = [], self = "paas-tide" } = {}) {
  const errors = [];
  const warnings = [];
  const storyById = new Map(stories.map((s) => [String(s.id), s]));
  const repoOf = (row) => (row?.repo === undefined || row?.repo === null || row?.repo === "" ? null : String(row.repo));
  const where = (row) => (repoOf(row) ? `${repoOf(row)}@${row.ref ?? "?"}` : "本仓");
  const refByRepo = new Map();
  for (const row of asArray(federated)) if (row?.repo) refByRepo.set(String(row.repo), row.ref ?? "?");
  // ARCHIVED rows are frozen history: the relation contract landed after they
  // finished, and an archive commit must never mint new reds (same principle
  // as validateChangeStoryDeclaration's legacy arm — measured 2026-12-21: 144
  // of 309 `changes --strict` violations came from archived change dirs,
  // locking the strict gate for every live change forever).
  const pushRelationIssue = (change, code, at, message, meta) => {
    const target = change?.archived === true ? warnings : errors;
    target.push(issue(code, at, message, change?.archived === true ? { ...meta, archived: true, legacy: true } : meta));
  };

  // Rows bucketed per repo, insertion-ordered: a Map.set overwrite makes the
  // LAST row of an id win, matching the old `new Map(changes.map(...))`.
  const rowsByRepo = new Map();
  for (const change of changes) {
    const key = repoOf(change);
    if (!rowsByRepo.has(key)) rowsByRepo.set(key, new Map());
    rowsByRepo.get(key).set(String(change.changeId), change);
  }
  const rowsFor = (repo) => rowsByRepo.get(repo) ?? new Map();

  // change → story: a change that claims a story must be claimed back.
  for (const change of changes) {
    for (const storyId of asArray(change.stories)) {
      const story = storyById.get(String(storyId));
      if (!story) {
        // A foreign repo may serve more than one product, and this run loaded
        // only one product's blueprints: a story id we never loaded is not ours
        // to judge (design D3: rows are kept because SOME of their stories are
        // ours). Silence was the bug (FOREIGN → []), so it becomes a warning:
        // not red for someone else's repo, but visible here and in the report.
        if (repoOf(change)) {
          warnings.push(issue(
            "RELATION_STORY_UNKNOWN_FOREIGN",
            `${change.changeId}/proposal.md`,
            `外仓 change「${change.changeId}」（${where(change)}）声称故事「${storyId}」，本次运行加载的产品蓝图里没有它——外仓故事未必属于本产品，这里不判红；若它其实是本产品已删/改名的故事，两条合法出口仍是 rehang / waive（影响面：tide blueprint impact）`,
            { changeId: change.changeId, storyId, repo: repoOf(change), ref: change.ref ?? null },
          ));
          continue;
        }
        pushRelationIssue(change, "RELATION_STORY_UNKNOWN",
          `${change.changeId}/proposal.md`,
          `change「${change.changeId}」声称故事「${storyId}」，但任何产品蓝图里都没有这条故事。两条合法出口：`
            + `rehang（把 stories: 改成后继 story id，且后继故事的 links.changes 含本 change）/ `
            + `waive（改 story: none + story_exempt_reason 以 superseded-by:${change.changeId} 或 retired-at:<product>@<version> 开头）。`
            + `先跑 tide blueprint impact 看这次修订删了谁`,
          { changeId: change.changeId, storyId, legalExits: [...RELATION_LEGAL_EXITS] },
        );
        continue;
      }
      if (!asArray(story.changes).map(String).includes(String(change.changeId))) {
        pushRelationIssue(change, "RELATION_ONE_SIDED",
          `story「${storyId}」.links.changes`,
          `单侧登记：change「${change.changeId}」（${where(change)}）的 stories: 含「${storyId}」，但蓝图侧 story「${storyId}」.links.changes 不含该 change`,
          { changeId: change.changeId, storyId, sides: ["change", "blueprint"], repo: repoOf(change), ref: change.ref ?? null },
        );
      }
    }
  }

  // story → change: resolve inside THIS story's own search space only.
  for (const story of stories) {
    const declaredRepos = [...new Set(
      asArray(story.repos).map((r) => String(r ?? "").trim()).filter((r) => r && r !== self),
    )];
    const searchNote = ["本仓", ...declaredRepos.map((r) => `${r}@${refByRepo.get(r) ?? "origin/main"}`)].join(" / ");
    for (const changeId of asArray(story.changes).map(String)) {
      let hit = rowsFor(null).get(changeId) ?? null; // this repo wins outright (D2.5)
      if (!hit) {
        const hits = [];
        for (const repo of declaredRepos) {
          const row = rowsFor(repo).get(changeId);
          if (row) hits.push({ repo, row });
        }
        if (hits.length > 1) {
          errors.push(issue(
            "RELATION_CHANGE_AMBIGUOUS",
            `story「${story.id}」.links.changes`,
            `story「${story.id}」声称 change「${changeId}」，但它同时出现在多个声明仓：${hits.map((h) => `${h.repo}@${h.row.sha ?? "?"}`).join("、")}——不猜，收窄 links.repos 或对齐远端`,
            { changeId, storyId: story.id, repos: hits.map((h) => h.repo), shas: hits.map((h) => h.row.sha ?? null) },
          ));
          continue;
        }
        if (hits.length === 1) hit = hits[0].row;
      }
      if (!hit) {
        errors.push(issue(
          "RELATION_CHANGE_UNKNOWN",
          `story「${story.id}」.links.changes`,
          `story「${story.id}」声称 change「${changeId}」，但这条故事的搜索空间里没有：${searchNote}（归档后也不该销毁关系——归档目录同样计入）。跨仓 change 必须由这条故事自己的 links.repos 指到那个仓`,
          { changeId, storyId: story.id, search: searchNote },
        ));
        continue;
      }
      if (!asArray(hit.stories).map(String).includes(String(story.id))) {
        // If the SAME id also exists in this story's declared repos, say so:
        // "this repo wins" (D2.5) is a resolution rule, not a licence to hide
        // the other hit — the two rows may be different changes sharing an id,
        // in which case the fix is a rename, not a declaration edit.
        const shadowed = repoOf(hit) === null ? declaredRepos.filter((r) => rowsFor(r).has(changeId)) : [];
        const note = shadowed.length
          ? `（同 id 在 ${shadowed.map((r) => `${r}@${refByRepo.get(r) ?? "origin/main"}`).join("、")} 也命中，按「本仓优先」解析到这里；若两处是同名不同事，请改 id）`
          : "";
        pushRelationIssue(hit, "RELATION_ONE_SIDED",
          `${changeId}/proposal.md`,
          `单侧登记：蓝图侧 story「${story.id}」.links.changes 含「${changeId}」，但 change「${changeId}」（${where(hit)}）的 stories: 不含它${note}`,
          { changeId, storyId: story.id, sides: ["blueprint", "change"], repo: repoOf(hit), ref: hit.ref ?? null, alsoInRepos: shadowed },
        );
      }
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

/** The audit view (task 3.3): every `story: none` exemption and its reason. */
export function auditExemptions(changes = []) {
  return changes
    .filter((c) => c?.storyNone)
    .map((c) => ({ changeId: c.changeId, reason: c.storyExemptReason ?? null, created: c.created ?? null }));
}
