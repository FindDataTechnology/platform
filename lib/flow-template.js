// ── Execution flow templates: state kernel, flow definition, role binding ───
//
// 2026-12-25 design: decouple three layers that kept turning into each other
// inside dispatch code:
//
//   1. task state  — facts only (the caller's ledger; this module never writes)
//   2. flow        — versioned nodes + dependency edges + gates + docs contract
//   3. role/mode   — each node declares a capability + default role + runtime
//                    shape (LLM? slot? worktree? session resume?)
//
// A flow template is declarative data, not a DSL or arbitrary script. Gates are
// referenced by id and MUST be registered by the caller (`allowedGates`);
// every node MUST declare an onBlocked owner/release condition; a node marked
// done without all of its exit gates passing is rejected as invalid_state.
//
// Pure module: no IO, no DB, no timers.

const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const WORKTREE_SHAPES = new Set(["none", "lane", "reuse"]);
const RESUME_SHAPES = new Set(["none", "session"]);

function isPlainObject(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function nonEmptyString(v) {
  return typeof v === "string" && v.trim() !== "";
}

function allowedGateSet(allowedGates) {
  if (allowedGates instanceof Set) return allowedGates;
  if (Array.isArray(allowedGates)) return new Set(allowedGates);
  return new Set();
}

/**
 * Validate a single flow template. Returns `{ ok, errors }`; a declaration with
 * errors must never be registered or instantiated.
 */
export function validateFlowTemplate(template, { allowedGates = [] } = {}) {
  const errors = [];
  const fail = (field, error) => errors.push({ field, error });
  const gateSet = allowedGateSet(allowedGates);

  if (!isPlainObject(template)) {
    return { ok: false, errors: [{ field: "(root)", error: "flow template must be an object" }] };
  }
  if (!nonEmptyString(template.id) || !SLUG_RE.test(template.id)) {
    fail("id", "id must be a lowercase slug (a-z0-9._-, 1-64 chars)");
  }
  if (!Number.isInteger(template.version) || template.version < 1) {
    fail("version", "version must be a positive integer");
  }
  if (!nonEmptyString(template.name)) fail("name", "name must be a non-empty string");
  if (template.description != null && typeof template.description !== "string") {
    fail("description", "description must be a string when present");
  }
  if (template.default != null && typeof template.default !== "boolean") {
    fail("default", "default must be a boolean when present");
  }
  if (template.aliases != null) {
    if (!Array.isArray(template.aliases)) {
      fail("aliases", "aliases must be an array of lowercase slugs when present");
    } else {
      const seenAlias = new Set();
      for (const alias of template.aliases) {
        if (!nonEmptyString(alias) || !SLUG_RE.test(alias)) {
          fail("aliases", `alias '${String(alias)}' must be a lowercase slug`);
        } else if (alias === template.id) {
          fail("aliases", `alias '${alias}' duplicates the template id`);
        } else if (seenAlias.has(alias)) {
          fail("aliases", `duplicate alias '${alias}'`);
        } else {
          seenAlias.add(alias);
        }
      }
    }
  }
  if (template.whenToUse != null && typeof template.whenToUse !== "string") {
    fail("whenToUse", "whenToUse must be a string when present");
  }
  if (template.match != null) {
    if (!isPlainObject(template.match) || !Array.isArray(template.match.all)) {
      fail("match", "match must be { all: [{ key, eq|in|truthy }] }");
    } else {
      template.match.all.forEach((c, i) => {
        const at = `match.all[${i}]`;
        if (!isPlainObject(c) || !nonEmptyString(c.key)) {
          fail(at, "match clause needs a non-empty key");
          return;
        }
        const ops = ["eq", "in", "truthy"].filter((k) => Object.hasOwn(c, k));
        if (ops.length !== 1) {
          fail(at, "match clause needs exactly one of eq | in | truthy");
        } else if (c.in !== undefined && !Array.isArray(c.in)) {
          fail(`${at}.in`, "in must be an array");
        } else if (c.truthy !== undefined && typeof c.truthy !== "boolean") {
          fail(`${at}.truthy`, "truthy must be a boolean");
        }
      });
    }
  }

  const nodes = Array.isArray(template.nodes) ? template.nodes : null;
  if (!nodes || nodes.length === 0) {
    fail("nodes", "a flow template needs at least one node");
    return { ok: false, errors };
  }

  const ids = new Set();
  nodes.forEach((node, i) => {
    const at = `nodes[${i}]`;
    if (!isPlainObject(node)) {
      fail(at, "node must be an object");
      return;
    }
    if (!nonEmptyString(node.id) || !SLUG_RE.test(node.id)) {
      fail(`${at}.id`, "node id must be a lowercase slug");
    } else if (ids.has(node.id)) {
      fail(`${at}.id`, `duplicate node id '${node.id}'`);
    } else {
      ids.add(node.id);
    }
    if (!nonEmptyString(node.title)) fail(`${at}.title`, "node title must be a non-empty string");
    if (!nonEmptyString(node.capability)) fail(`${at}.capability`, "node needs a capability");
    if (!nonEmptyString(node.defaultRole)) fail(`${at}.defaultRole`, "node needs a defaultRole");
    if (!nonEmptyString(node.mode)) fail(`${at}.mode`, "node needs an execution mode");
    if (!isPlainObject(node.runtime)) {
      fail(`${at}.runtime`, "node needs a runtime object");
    } else {
      if (typeof node.runtime.usesLlm !== "boolean") fail(`${at}.runtime.usesLlm`, "usesLlm must be boolean");
      if (typeof node.runtime.occupiesSlot !== "boolean") fail(`${at}.runtime.occupiesSlot`, "occupiesSlot must be boolean");
      if (!WORKTREE_SHAPES.has(node.runtime.worktree)) {
        fail(`${at}.runtime.worktree`, `worktree must be one of ${[...WORKTREE_SHAPES].join("|")}`);
      }
      if (!RESUME_SHAPES.has(node.runtime.resume)) {
        fail(`${at}.runtime.resume`, `resume must be one of ${[...RESUME_SHAPES].join("|")}`);
      }
    }
    if (!Array.isArray(node.after)) {
      fail(`${at}.after`, "after must be an array of node ids");
    } else {
      for (const dep of node.after) {
        if (!nonEmptyString(dep)) fail(`${at}.after`, "after entries must be node ids");
        else if (dep === node.id) fail(`${at}.after`, "a node cannot depend on itself");
      }
    }
    if (!Array.isArray(node.gates) || node.gates.length === 0) {
      fail(`${at}.gates`, "node must declare at least one exit gate");
    } else {
      for (const gateId of node.gates) {
        if (!nonEmptyString(gateId)) fail(`${at}.gates`, "gate ids must be strings");
        else if (!gateSet.has(gateId)) fail(`${at}.gates`, `gate '${gateId}' is not registered`);
      }
    }
    if (!Array.isArray(node.docs)) {
      fail(`${at}.docs`, "docs must be an array (may be empty)");
    } else if (node.docs.some((d) => !nonEmptyString(d))) {
      fail(`${at}.docs`, "docs entries must be non-empty strings");
    }
    if (!isPlainObject(node.onBlocked)) {
      fail(`${at}.onBlocked`, "every node needs onBlocked { defaultRole, releaseCondition }");
    } else {
      if (!nonEmptyString(node.onBlocked.defaultRole)) {
        fail(`${at}.onBlocked.defaultRole`, "onBlocked needs an owner role");
      }
      if (!nonEmptyString(node.onBlocked.releaseCondition)) {
        fail(`${at}.onBlocked.releaseCondition`, "onBlocked needs a releaseCondition");
      }
      if (node.onBlocked.mode != null && !nonEmptyString(node.onBlocked.mode)) {
        fail(`${at}.onBlocked.mode`, "onBlocked.mode must be a non-empty string when present");
      }
      if (node.onBlocked.capability != null && !nonEmptyString(node.onBlocked.capability)) {
        fail(`${at}.onBlocked.capability`, "onBlocked.capability must be a non-empty string when present");
      }
    }
  });

  // Dependency references + cycle detection (after collecting all ids).
  if (ids.size > 0) {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (!isPlainObject(node) || !Array.isArray(node.after)) continue;
      for (const dep of node.after) {
        if (nonEmptyString(dep) && dep !== node.id && !ids.has(dep)) {
          fail(`nodes[${i}].after`, `unknown dependency '${dep}'`);
        }
      }
    }
    const byId = new Map(nodes.filter(isPlainObject).map((n) => [n.id, n]));
    const visit = (id, stack) => {
      if (stack.includes(id)) {
        fail("nodes", `dependency cycle: ${[...stack, id].join(" -> ")}`);
        return;
      }
      const node = byId.get(id);
      if (!node || !Array.isArray(node.after)) return;
      for (const dep of node.after) {
        if (typeof dep === "string" && byId.has(dep)) visit(dep, [...stack, id]);
      }
    };
    for (const id of byId.keys()) visit(id, []);
  }

  return { ok: errors.length === 0, errors };
}

/** Validate a catalog: unique ids, at least/exactly one default, each template valid. */
export function validateFlowCatalog(catalog, { allowedGates = [] } = {}) {
  const errors = [];
  if (!Array.isArray(catalog) || catalog.length === 0) {
    return { ok: false, errors: [{ field: "(root)", error: "catalog must be a non-empty array" }] };
  }
  const ids = new Set();
  const aliases = new Map();
  let defaults = 0;
  catalog.forEach((template, i) => {
    const at = `templates[${i}]`;
    const one = validateFlowTemplate(template, { allowedGates });
    for (const e of one.errors) errors.push({ field: `${at}.${e.field}`, error: e.error });
    if (isPlainObject(template)) {
      if (nonEmptyString(template.id)) {
        if (ids.has(template.id)) errors.push({ field: `${at}.id`, error: `duplicate template id '${template.id}'` });
        ids.add(template.id);
      }
      if (template.default === true) defaults++;
    }
  });
  for (let i = 0; i < catalog.length; i++) {
    const template = catalog[i];
    if (!isPlainObject(template) || !Array.isArray(template.aliases)) continue;
    for (const alias of template.aliases) {
      if (!nonEmptyString(alias)) continue;
      if (ids.has(alias)) errors.push({ field: `templates[${i}].aliases`, error: `alias '${alias}' collides with a template id` });
      if (aliases.has(alias) && aliases.get(alias) !== template.id) {
        errors.push({ field: `templates[${i}].aliases`, error: `alias '${alias}' already belongs to '${aliases.get(alias)}'` });
      } else if (alias !== template.id) {
        aliases.set(alias, template.id);
      }
    }
  }
  if (defaults !== 1) errors.push({ field: "catalog", error: `catalog needs exactly one default template (found ${defaults})` });
  return { ok: errors.length === 0, errors };
}

/** Topological order of nodes (dependencies before dependants). */
export function topologicalNodes(template) {
  const nodes = Array.isArray(template?.nodes) ? template.nodes : [];
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out = [];
  const seen = new Set();
  const visit = (node, stack = new Set()) => {
    if (!node || seen.has(node.id) || stack.has(node.id)) return;
    stack.add(node.id);
    for (const dep of Array.isArray(node.after) ? node.after : []) {
      const d = byId.get(dep);
      if (d) visit(d, stack);
    }
    stack.delete(node.id);
    seen.add(node.id);
    out.push(node);
  };
  for (const n of nodes) visit(n);
  return out;
}

function matchesTemplate(template, traits) {
  const clauses = Array.isArray(template?.match?.all) ? template.match.all : [];
  if (clauses.length === 0) return false;
  return clauses.every((c) => {
    const v = traits?.[c.key];
    if (Object.hasOwn(c, "eq")) return v === c.eq;
    if (Object.hasOwn(c, "in")) return Array.isArray(c.in) && c.in.includes(v);
    if (Object.hasOwn(c, "truthy")) return Boolean(v) === c.truthy;
    return false;
  });
}

/**
 * Deterministically choose a template: explicit id wins (unknown explicit fails
 * closed — null), otherwise first matching template in catalog order, otherwise
 * the catalog's default template. AI suggestions never enter here.
 */
export function selectFlowTemplate(catalog = [], traits = {}, { explicitId = null } = {}) {
  const list = Array.isArray(catalog) ? catalog : [];
  if (explicitId != null && String(explicitId).trim() !== "") {
    const trimmed = String(explicitId).trim();
    const at = trimmed.lastIndexOf("@");
    const wantId = at > 0 ? trimmed.slice(0, at) : trimmed;
    const wantVersion = at > 0 ? trimmed.slice(at + 1) : null;
    const hit = list.find((t) => {
      const names = [t?.id, ...(Array.isArray(t?.aliases) ? t.aliases : [])];
      return names.includes(wantId) && (wantVersion == null || String(t.version) === wantVersion);
    });
    if (!hit) return { template: null, reason: "explicit-unknown", requested: explicitId, fallback: false };
    return {
      template: hit,
      reason: "explicit",
      requested: explicitId,
      matchedBy: hit.id === wantId ? "id" : "alias",
      fallback: false,
    };
  }
  for (const template of list) {
    if (matchesTemplate(template, traits)) {
      return { template, reason: "matched", requested: null, fallback: false };
    }
  }
  const fallback = list.find((t) => t?.default === true) ?? null;
  return {
    template: fallback,
    reason: fallback ? "default" : "no-match",
    requested: null,
    fallback: Boolean(fallback),
  };
}

function gatePass(value) {
  return value === true || (isPlainObject(value) && value.ok === true);
}

/**
 * Derive the single next flow action from node evidence + gate results.
 *
 * Evidence shape:
 *   { nodes: { [nodeId]: { status, blockedKind?, ownerRole?, ownerCapability?,
 *                          mode?, releaseCondition?, reason? } } }
 * Gate results:
 *   { [gateId]: true | { ok: boolean, reason? } }
 *
 * Returned decision always carries `flowId`, `flowVersion`, `eligible`,
 * `reason`; when a node owns the next step it also carries nodeId/role/mode/
 * capability/runtime/docs. `eligible` means "may enter the assigned runtime
 * now", not "must burn an LLM slot" — deterministic closeout has usesLlm=false.
 */
export function deriveFlowDecision({ template, evidence = {}, gates = {}, treeChangedSinceBlock = null } = {}) {
  const base = { flowId: template?.id ?? null, flowVersion: template?.version ?? null };
  const nodes = topologicalNodes(template);
  const states = isPlainObject(evidence?.nodes) ? evidence.nodes : (isPlainObject(evidence) ? evidence : {});
  const gateMap = isPlainObject(gates) ? gates : {};
  const satisfied = new Set();

  const decisionOfNode = (node, state, extra) => ({
    ...base,
    nodeId: node.id,
    title: node.title,
    capability: state?.ownerCapability ?? node.capability,
    role: state?.ownerRole ?? node.defaultRole,
    mode: state?.mode ?? node.mode,
    runtime: { ...node.runtime },
    docs: [...(node.docs ?? [])],
    ...extra,
  });

  for (const node of nodes) {
    const state = isPlainObject(states[node.id]) ? states[node.id] : {};
    const status = String(state.status ?? "pending");
    const deps = Array.isArray(node.after) ? node.after : [];
    const depsDone = deps.every((d) => satisfied.has(d));

    if (status === "done") {
      const missingGates = (node.gates ?? []).filter((g) => !gatePass(gateMap[g]));
      if (missingGates.length > 0) {
        return decisionOfNode(node, {
          ownerRole: node.onBlocked.defaultRole,
          ownerCapability: node.onBlocked.capability ?? node.capability,
          mode: node.onBlocked.mode ?? node.mode,
        }, {
          eligible: false,
          lifecycle: "blocked",
          reason: "gate-evidence-missing",
          missingGates,
          blockedKind: "invalid_state",
          releaseCondition: node.onBlocked.releaseCondition,
        });
      }
      if (!depsDone) {
        return decisionOfNode(node, null, {
          eligible: false,
          lifecycle: "waiting",
          reason: "deps-unmet",
          releaseCondition: `deps:${deps.filter((d) => !satisfied.has(d)).join(",")}`,
        });
      }
      satisfied.add(node.id);
      continue;
    }

    // First not-done node in topological order is the frontier.
    if (!depsDone) {
      return decisionOfNode(node, state, {
        eligible: false,
        lifecycle: "waiting",
        reason: "deps-unmet",
        releaseCondition: `deps:${deps.filter((d) => !satisfied.has(d)).join(",")}`,
      });
    }
    if (status === "running") {
      return decisionOfNode(node, state, {
        eligible: false,
        lifecycle: "running",
        reason: "already-running",
      });
    }
    if (status === "blocked") {
      const blockedKind = state.blockedKind ?? "codeable";
      const releaseCondition = state.releaseCondition ?? node.onBlocked.releaseCondition;
      const owner = {
        ownerRole: state.ownerRole ?? node.onBlocked.defaultRole,
        ownerCapability: state.ownerCapability ?? node.onBlocked.capability ?? node.capability,
        mode: state.mode ?? node.onBlocked.mode ?? node.mode,
      };
      const treeUnchanged = treeChangedSinceBlock === false;
      return decisionOfNode(node, owner, {
        eligible: blockedKind === "codeable" && !treeUnchanged,
        lifecycle: "blocked",
        reason: blockedKind === "codeable"
          ? (treeUnchanged ? "tree-unchanged" : "blocked-codeable")
          : (state.reason ?? releaseCondition),
        blockedKind,
        releaseCondition,
      });
    }
    if (status === "failed") {
      return decisionOfNode(node, {
        ownerRole: node.onBlocked.defaultRole,
        ownerCapability: node.onBlocked.capability ?? node.capability,
        mode: node.onBlocked.mode ?? node.mode,
      }, {
        eligible: false,
        lifecycle: "failed",
        reason: "node-failed",
        releaseCondition: node.onBlocked.releaseCondition,
      });
    }
    // pending / ready: the node is the active frontier.
    return decisionOfNode(node, state, {
      eligible: true,
      lifecycle: status === "ready" ? "ready" : "active",
      reason: status === "ready" ? "ready" : "active",
      deterministic: node.runtime.usesLlm === false,
      gates: [...(node.gates ?? [])],
    });
  }

  return {
    ...base,
    nodeId: null,
    role: null,
    mode: "done",
    eligible: false,
    terminal: true,
    lifecycle: "done",
    reason: "flow-done",
  };
}

/** Documents each node promises; docs are an exit contract, not an afterthought. */
export function docsContractOf(template) {
  const out = {};
  for (const node of Array.isArray(template?.nodes) ? template.nodes : []) {
    out[node.id] = Array.isArray(node.docs) ? [...node.docs] : [];
  }
  return out;
}

export function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const v of Object.values(value)) deepFreeze(v);
  return value;
}