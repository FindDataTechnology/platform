// ── Memory declaration (openspec: add-pack-memory-declaration) ──────────────
//
// A pack may declare how its team remembers things:
//
//   "memory": {
//     "store":   { "home": "member" },
//     "read":    { "scope": "own+shared", "budget": 1200 },
//     "write":   { "authority": "shared" },
//     "process": { "distill": "on", "promote_after": 3, "cold_after_days": 90 }
//   }
//
// Four axes because they answer four different questions, and because they used
// to share one name: this repo shipped `memory_scope` (write authority) into a
// host key whose value domain is a storage location, and the host rejected every
// such definition. A single field cannot carry all four without inviting that
// mistake back.
//
// Two rules that are NOT ordinary shape checks:
//
//   · `store.home` is an ENUM, never an address. A pack is a distributable
//     artifact; letting it name a root key or a path would let it write into
//     someone else's store. Addresses get their own code so the refusal reads as
//     a boundary, not a typo.
//   · `knowledge.memory` and `memory.read` are the same axis under two names, so
//     they must AGREE. A disagreement is refused instead of resolved by picking
//     one — picking one silently is exactly how the same word came to mean two
//     things in three places.
//
// This module is pure and imports nothing: it is enforced by the publish gate
// (gateway process, no cell state) and by the cell's install gate, and the two
// must never disagree about what a declaration means.
//
// Inheritance is NOT resolved here. The four-axis vocabulary and its resolver
// live in the repository root's add-agent-memory-declaration
// (fd-agent-graph/memory_decl.py and fd-memory/src/policy.ts, compared by a
// shared fixture). Adding a third implementation would guarantee a third answer.

/** The five axes. Closed set: an unknown axis is named, never ignored. */
export const MEMORY_AXES = Object.freeze(["store", "read", "write", "process", "schema"]);

/** Keys allowed per axis. Closed for the same reason. */
export const MEMORY_AXIS_KEYS = Object.freeze({
  store: Object.freeze(["home"]),
  read: Object.freeze(["scope", "budget"]),
  write: Object.freeze(["authority"]),
  process: Object.freeze(["distill", "promote_after", "cold_after_days"]),
  // The fifth axis (add-memory-schema-axis): which key groups same-subject
  // memories. `key_by` must name a key from the memory service's closed domain
  // vocabulary; `domain` is a label for the read face.
  schema: Object.freeze(["key_by", "domain"]),
});

/**
 * The domain keys the memory service can index (add-memory-schema-axis).
 *
 * MUST equal fd-agent-graph's `memory_decl.DOMAIN_KEY_VOCABULARY` and fd-memory's
 * `RootDb.DOMAIN_KEYS`. Closed on purpose: every key carries an expression index,
 * so a pack naming a new one would be changing a database it does not own — the
 * same boundary `store.home` enforces by refusing every address form.
 */
export const DOMAIN_KEY_VOCABULARY = Object.freeze([
  "instrument", "party", "case_no", "supplier", "sku", "wave", "change",
]);

/**
 * The domain each key belongs to (fd-memory-dev-domain).
 *
 * `dev` is the tide domain: `wave` is a backlog wave id and `change` an OpenSpec
 * change name. It carries exactly two keys — a third (`task`, `build`, …) is its
 * own change, because every key added here is an index the memory service has to
 * carry forever.
 *
 * The map is not decoration: the read face reports `domain: "dev"` from it, and
 * the load assertion below keeps it in step with DOMAIN_KEY_VOCABULARY so a key
 * cannot be accepted without a domain (or listed in a domain without being
 * accepted).
 */
export const DOMAIN_KEYS_BY_DOMAIN = Object.freeze({
  invest: Object.freeze(["instrument"]),
  lex: Object.freeze(["party", "case_no"]),
  erp: Object.freeze(["supplier", "sku"]),
  dev: Object.freeze(["wave", "change"]),
});

/** The domain a domain key belongs to, or null for an ordinary metadata key. */
export function domainOfKey(key) {
  for (const [domain, keys] of Object.entries(DOMAIN_KEYS_BY_DOMAIN)) {
    if (keys.includes(key)) return domain;
  }
  return null;
}

// One vocabulary, two representations: the flat list is what a declaration is
// validated against, the map is what a reader is told. A key in one and not the
// other would be a declaration that resolves and reports no domain — the exact
// half-applied state the parity gate exists to catch, one level down.
{
  const mapped = Object.values(DOMAIN_KEYS_BY_DOMAIN).flat().sort();
  const declared = [...DOMAIN_KEY_VOCABULARY].sort();
  if (JSON.stringify(mapped) !== JSON.stringify(declared)) {
    throw new Error(
      `pack-memory: DOMAIN_KEYS_BY_DOMAIN (${JSON.stringify(mapped)}) and DOMAIN_KEY_VOCABULARY (${JSON.stringify(declared)}) disagree`,
    );
  }
}

/**
 * Storage granularity. `member` = this team's per-member partition, `fleet` =
 * the team's shared partition, `person` = the owner's person root. The enum maps
 * to a namespace through identity at materialization time — never through a
 * string a pack wrote.
 */
export const STORE_HOMES = Object.freeze(["fleet", "member", "person"]);

/** Read visibility. Mirrors KNOWLEDGE_SCOPE_VALUES in server/knowledge-profile.js. */
export const READ_SCOPES = Object.freeze(["own+shared", "shared", "off"]);

/** Write authority: is this role's conclusion authoritative for others? */
export const WRITE_AUTHORITIES = Object.freeze(["private", "shared"]);

/** Processor switch. `inherit` keeps climbing the chain. */
export const DISTILL_VALUES = Object.freeze(["on", "off", "inherit"]);

/** Same bounds as the read face: the memory service clamps at 2000. */
export const MEMORY_BUDGET_MIN = 64;
export const MEMORY_BUDGET_MAX = 2000;

/**
 * Shapes that mean "an address". Checked BEFORE the enum so the error can
 * explain the rule instead of just listing three allowed words.
 */
const ADDRESS_HINT = /(\/|\\|:\/\/|^[du]-|\.sqlite\b|\.db\b)/;

const isPlainObject = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/**
 * Keys an AGENT's `memory` block may carry beyond the four axes.
 *
 * `guidance` predates this change (add-agent-self-iteration): a ≤600-char prose
 * constitution of what the role records, composed into the persona tail. It is
 * not an axis — it answers "what do I write down", while `write.authority`
 * answers "does my conclusion count for others" — so it lives beside the axes
 * rather than inside one. Refusing it here would break every pack that already
 * declares it, which is the one thing this change promised not to do.
 *
 * Deliberately agent-only: a pack-level `memory.guidance` has no consumer, and
 * accepting a key nothing reads is how a declaration becomes decoration.
 */
export const AGENT_MEMORY_EXTRA_KEYS = Object.freeze(["guidance"]);

/**
 * Validate one four-axis block.
 *
 * @param {unknown} raw         the declared block, or null/undefined (= none)
 * @param {string} at           path prefix for errors ("memory" or "agents[2].memory")
 * @param {{extraKeys?: readonly string[]}} [options]  keys allowed beside the axes
 * @returns {{error: string, path?: string, code: string}[]}
 */
export function validateMemoryBlock(raw, at = "memory", { extraKeys = [] } = {}) {
  if (raw === undefined || raw === null) return [];
  if (!isPlainObject(raw)) {
    return [{ error: `${at} must be an object of ${MEMORY_AXES.join(", ")} (or omitted entirely)`, path: at, code: "memory_not_object" }];
  }

  const errors = [];
  for (const [axis, value] of Object.entries(raw)) {
    const axisPath = `${at}.${axis}`;
    if (extraKeys.includes(axis)) continue;
    if (!MEMORY_AXES.includes(axis)) {
      errors.push({
        error: `${axisPath} is not a memory axis (known: ${[...MEMORY_AXES, ...extraKeys].join(", ")})`,
        path: axisPath,
        code: "memory_axis_unknown",
      });
      continue;
    }
    if (!isPlainObject(value)) {
      errors.push({
        error: `${axisPath} must be an object of ${MEMORY_AXIS_KEYS[axis].join(", ")}`,
        path: axisPath,
        code: "memory_axis_invalid",
      });
      continue;
    }
    for (const [key, sub] of Object.entries(value)) {
      const path = `${axisPath}.${key}`;
      if (!MEMORY_AXIS_KEYS[axis].includes(key)) {
        errors.push({
          error: `${path} is not a known ${axis} key (known: ${MEMORY_AXIS_KEYS[axis].join(", ")})`,
          path,
          code: "memory_key_unknown",
        });
        continue;
      }
      const failure = checkValue(axis, key, sub, path);
      if (failure) errors.push(failure);
    }
    // Two keys of one axis that name the same thing must AGREE, the same rule
    // `knowledge.memory` and `memory.read` already follow: a pair that disagrees
    // is refused rather than resolved by picking a side.
    if (axis === "schema") {
      const disagreement = checkSchemaAgreement(value, axisPath);
      if (disagreement) errors.push(disagreement);
    }
  }
  return errors;
}

/**
 * `schema.domain` and `schema.key_by` are two spellings of one decision. When
 * both are given, the declared domain must be the one the key actually belongs
 * to — otherwise the read face would label a page with a domain its key is not
 * indexed under, and per-domain recall would miss it.
 */
function checkSchemaAgreement(schema, at) {
  const key = schema.key_by;
  const domain = schema.domain;
  if (typeof key !== "string" || typeof domain !== "string") return null;
  // A value that is invalid on its own is already named once; do not report it
  // twice under a different code.
  if (!DOMAIN_KEY_VOCABULARY.includes(key) || !(domain in DOMAIN_KEYS_BY_DOMAIN)) return null;
  const actual = domainOfKey(key);
  if (actual === domain) return null;
  return {
    error: `${at}.domain = ${JSON.stringify(domain)} does not match ${at}.key_by = ${JSON.stringify(key)} (${JSON.stringify(key)} belongs to domain ${JSON.stringify(actual)})`,
    path: `${at}.domain`,
    code: "schema_domain_mismatch",
  };
}

function checkValue(axis, key, value, path) {
  if (axis === "schema" && key === "key_by") {
    if (typeof value !== "string" || !DOMAIN_KEY_VOCABULARY.includes(value)) {
      return {
        error: `${path} must be one of ${DOMAIN_KEY_VOCABULARY.join(", ")} (got ${JSON.stringify(value)}); domain keys are a closed set because each one carries an index in the memory store, so a pack cannot introduce a new one`,
        path,
        code: "schema_key_by_invalid",
      };
    }
    return null;
  }

  if (axis === "schema" && key === "domain") {
    // A domain is a closed platform label (fd-memory-dev-domain). The previous
    // rule accepted any non-empty string, which meant a pack could name a domain
    // (`tide`, `build`) that no reader knows — a declaration that resolves and
    // means nothing. The scenario the spec pins is exactly this one.
    const domains = Object.keys(DOMAIN_KEYS_BY_DOMAIN);
    if (typeof value !== "string" || !domains.includes(value)) {
      return {
        error: `${path} must be one of ${domains.join(", ")} (got ${JSON.stringify(value)}); domains and their keys come from the platform vocabulary, not from the pack`,
        path,
        code: "schema_domain_invalid",
      };
    }
    return null;
  }

  if (axis === "store" && key === "home") {
    if (typeof value !== "string") {
      return { error: `${path} must be one of ${STORE_HOMES.join(", ")}`, path, code: "store_home_invalid" };
    }
    if (!STORE_HOMES.includes(value) && ADDRESS_HINT.test(value)) {
      return {
        error: `${path} = ${JSON.stringify(value)} looks like an address; a declaration may only name which store (${STORE_HOMES.join(", ")}). The namespace is resolved from identity, because a distributable pack that can name an address can write into someone else's store`,
        path,
        code: "store_home_addressed",
      };
    }
    if (!STORE_HOMES.includes(value)) {
      return { error: `${path} must be one of ${STORE_HOMES.join(", ")} (got ${JSON.stringify(value)})`, path, code: "store_home_invalid" };
    }
    return null;
  }

  if (axis === "read" && key === "scope") {
    if (!READ_SCOPES.includes(value)) {
      // `own` reads as a real option and is refused for a measured reason, so it
      // says so instead of hiding behind "unknown value".
      if (value === "own") {
        return {
          error: `${path} = 'own' has no consumer that executes it (the read face only distinguishes 'own+shared'), so it would read shared too — more than declared; use one of ${READ_SCOPES.join(", ")}`,
          path,
          code: "read_scope_unexecutable",
        };
      }
      return { error: `${path} must be one of ${READ_SCOPES.join(", ")}`, path, code: "read_scope_invalid" };
    }
    return null;
  }

  if (axis === "read" && key === "budget") {
    if (!Number.isInteger(value) || value < MEMORY_BUDGET_MIN || value > MEMORY_BUDGET_MAX) {
      return {
        error: `${path} must be an integer in ${MEMORY_BUDGET_MIN}..${MEMORY_BUDGET_MAX} (got ${JSON.stringify(value)}); an out-of-range budget is refused rather than clamped, because a silent clamp makes the declared value and the effective one differ`,
        path,
        code: "read_budget_invalid",
      };
    }
    return null;
  }

  if (axis === "write" && key === "authority") {
    if (!WRITE_AUTHORITIES.includes(value)) {
      return {
        error: `${path} must be one of ${WRITE_AUTHORITIES.join(", ")} — this is write authority, not a storage location (locations live on store.home)`,
        path,
        code: "write_authority_invalid",
      };
    }
    return null;
  }

  if (axis === "process" && key === "distill") {
    if (!DISTILL_VALUES.includes(value)) {
      return { error: `${path} must be one of ${DISTILL_VALUES.join(", ")}`, path, code: "process_distill_invalid" };
    }
    return null;
  }

  if (axis === "process" && key === "promote_after") {
    if (!Number.isInteger(value) || value < 1) {
      return { error: `${path} must be an integer >= 1`, path, code: "process_promote_after_invalid" };
    }
    return null;
  }

  if (axis === "process" && key === "cold_after_days") {
    if (!Number.isInteger(value) || value < 0) {
      return { error: `${path} must be an integer >= 0 (0 = never cold-store)`, path, code: "process_cold_after_days_invalid" };
    }
    return null;
  }

  return { error: `${path} is not a known key`, path, code: "memory_key_unknown" };
}

/**
 * Validate one agent entry's memory declaration together with its shorthand.
 *
 * `memory_scope` (private|shared) is the legacy spelling of
 * `memory.write.authority`. Both are accepted; when both are given they must
 * agree, and each is normalized onto the other so downstream readers see one
 * field.
 *
 * @param {unknown} memory      the agent's `memory` block (optional)
 * @param {unknown} memoryScope the agent's `memory_scope` string (optional)
 * @param {string} at           path prefix for errors
 */
export function validateAgentMemory(memory, memoryScope, at = "memory") {
  // `guidance` rides along: it is the pre-existing prose constitution, not an
  // axis, and refusing it would break every pack that already declares it.
  const errors = validateMemoryBlock(memory, at, { extraKeys: AGENT_MEMORY_EXTRA_KEYS });
  const scope = typeof memoryScope === "string" ? memoryScope.trim() : "";

  if (memoryScope !== undefined && memoryScope !== null && typeof memoryScope !== "string") {
    errors.push({ error: `${at} shorthand memory_scope must be a string`, path: at, code: "memory_scope_invalid" });
    return errors;
  }
  if (scope && !WRITE_AUTHORITIES.includes(scope)) {
    errors.push({
      error: `memory_scope must be one of ${WRITE_AUTHORITIES.join(", ")}`,
      path: at.replace(/\.memory$/, ".memory_scope"),
      code: "memory_scope_invalid",
    });
    return errors;
  }
  if (scope && isPlainObject(memory) && isPlainObject(memory.write) && memory.write.authority !== undefined) {
    if (memory.write.authority !== scope) {
      errors.push({
        error: `memory_scope is ${JSON.stringify(scope)} but ${at}.write.authority is ${JSON.stringify(memory.write.authority)}; they name the same axis and must agree (keep one)`,
        path: `${at}.write.authority`,
        code: "memory_authority_conflict",
      });
    }
  }
  return errors;
}

// ── the five-column read face (openspec: add-pack-memory-declaration 3.3,
//    extended by pack-memory-scope-runtime 1.2) ──────────────────────────────
//
// One row per sub-key, five columns:
//
//   declared        what a LEVEL wrote (null when every level stayed silent)
//   inherited_from  which level supplied the effective value
//   effective       the value the declaration chain resolves to
//   enforced        what the DATA PLANE actually applies — see below
//   executed        whether THIS repo's code has a consumer for that sub-key
//
// `effective` and `enforced` answer different questions, and the difference is
// the whole point of the column: a declaration can resolve to `member` while the
// runtime still writes to the shared partition, because no data-plane code reads
// `store.home` yet. A reader must not be told the declaration is in force just
// because it resolved. `enforced` is one of three sentinels or the value the
// data plane applies:
//
//   "legacy"      nothing declared on this key and no deployment default — the
//                 pre-change behaviour stands, i.e. NO narrowing from a pack
//                 (openspec D6: undeclared packs keep legacy `target: shared`)
//   "unverified"  a value is declared, but no data-plane consumer applies it,
//                 so it MUST NOT read as in force (task 1.2 / spec D4)
//   "denied"      declared and consumed, but the runtime's grant is narrower
//                 (`effective` then reads "none") — task 5.2's composition
//   <value>       the rule the data plane applies (equal to `effective` unless
//                 a grant narrowed it)
//
// `executed` stays the paas-side measured truth (`EXECUTED_MEMORY_SUBKEYS`) and
// is deliberately NOT what decides `enforced`: a consumer in fd-memory makes a
// key enforced without making it executed here, and that repo's consumer list is
// not visible from this pure module. Callers that know the data plane pass
// `enforcedBy`; the default is the measured set, so a key whose consumer has not
// shipped yet keeps reporting "unverified" instead of claiming a rule nobody
// applies.
//
// The algorithm is copied from the root change's memory_decl.resolve_effective
// on purpose rather than invented here — paas is the third implementation and the
// shared fixture (fd-memory/fixtures/memory-policy-cases.json) is the contract.
// The parity gate runs THIS function against that fixture, so a local
// "improvement" to the resolution order turns the gate red instead of silently
// making the pack preview and the memory service disagree.

/** Every sub-key, in axis order. Closed set: an unknown one is refused. */
export const MEMORY_SUBKEYS = Object.freeze([
  "store.home",
  "read.scope",
  "read.budget",
  "write.authority",
  "process.distill",
  "process.promote_after",
  "process.cold_after_days",
]);

/**
 * Where an undeclared axis lands when nothing in the chain sets it. Mirrors
 * PLATFORM_DEFAULTS in the root module; no `write.authority` default exists
 * because "whose conclusion counts" is not a question a platform answers for an
 * agent.
 */
export const PLATFORM_MEMORY_DEFAULTS = Object.freeze({
  store: Object.freeze({ home: "fleet" }),
  read: Object.freeze({ scope: "own+shared", budget: 1200 }),
  write: Object.freeze({}),
  process: Object.freeze({ distill: "on", promote_after: 3, cold_after_days: 0 }),
});

/**
 * Sub-keys this version has a consumer for — the only ones `executed` may be true.
 *
 * The判据 is "which code reads it", measured 2026-11-13, not "does it resolve":
 *
 *   · `process.distill` — fd-memory's scheduler reads the pack root's policy row;
 *     verified live (`distill: off` on `d-<pack>` stops `/distill`).
 *   · `read.scope` / `read.budget` — the fleet-context injector reads the
 *     effective value produced by `resolveReadPolicy` below (fleet override >
 *     pack declaration > cell default) and drops the memory segment when
 *     `scope` is `off`; the budget caps that ladder. Wired by
 *     honor-pack-memory-read-policy.
 *   · `store.home` — NOBODY. `yongyi-client`'s `memoryNamespaceFor(entry)` returns
 *     `d/<pack>/<agent>` unconditionally and never looks at `home`; `pack-store.js`
 *     does not mention `memory` at all, so install does not propagate it either.
 *   · `write.authority` — no runtime gate exists. Per the spec it is carried by
 *     prose discipline (`agents[].memory.guidance`) and manifest validation, which
 *     is a deliberate design choice for this axis — but that is not "a consumer
 *     reads it", so it is reported unexecuted like the rest.
 *
 * `promote_after` has no per-page evidence counter to threshold and
 * `cold_after_days` has no eviction pass, so both stay unexecuted as before.
 *
 * Reporting a declared policy as in force when no code reads it is the defect this
 * whole change exists to remove — so the list is the measured truth, not the
 * intention. Wiring `store.home` (needs the mount path) and the process counters
 * are separate changes.
 */
export const EXECUTED_MEMORY_SUBKEYS = Object.freeze(
  new Set(["process.distill", "read.scope", "read.budget"]),
);

/**
 * The values `enforced` carries when it is not carrying the applied value.
 *
 * Closed for the same reason every other vocabulary here is closed: a reader
 * branches on these, and a typo'd state would fall through as "some value".
 *
 *   LEGACY      nobody declared this key and no operator default exists, so the
 *               pre-change behaviour stands — the pack applies no narrowing
 *               (openspec D6: an undeclared pack keeps legacy `target: shared`)
 *   UNVERIFIED  something declared this key but no data-plane consumer applies
 *               it — the declaration MUST NOT read as in force (D4)
 *   DENIED      declared and consumed, but the runtime grant is narrower than
 *               the declaration; `effective` reads "none" (task 5.2)
 */
export const MEMORY_ENFORCEMENT_STATES = Object.freeze({
  LEGACY: "legacy",
  UNVERIFIED: "unverified",
  DENIED: "denied",
});

/** The sentinels above, for membership checks. */
const ENFORCEMENT_SENTINELS = new Set(Object.values(MEMORY_ENFORCEMENT_STATES));

const asSubkeySet = (value, fallback) => {
  if (value instanceof Set) return value;
  if (Array.isArray(value)) return new Set(value);
  return fallback;
};

const isDecl = (v) => Boolean(v) && typeof v === "object" && !Array.isArray(v);

/**
 * Resolve an inheritance chain into one row per sub-key.
 *
 * @param {Array<[string, object]>} levels most-specific first — each
 *   `[label, declaration]` where declaration is a four-axis block (may be partial
 *   and unvalidated; this function only reads what is there).
 * @param {{
 *   deploymentDefaults?: object,
 *   enforcedBy?: Iterable<string>|Set<string>,
 *   deniedBy?: Iterable<string>|Set<string>,
 * }} [options]
 *   `deploymentDefaults` is NOT a level: it fills `effective` without ever
 *   becoming anyone's `declared` value, because a deployment default is not a
 *   declaration. `enforcedBy` names the sub-keys a data-plane consumer applies
 *   (defaults to this repo's measured `EXECUTED_MEMORY_SUBKEYS`); `deniedBy`
 *   names the sub-keys a runtime grant refuses despite a declaration.
 * @returns {Record<string, {
 *   declared: *, inherited_from: string|null, effective: *,
 *   enforced: *, executed: boolean,
 * }>}
 */
export function memoryRows(levels = [], {
  deploymentDefaults = {},
  enforcedBy = EXECUTED_MEMORY_SUBKEYS,
  deniedBy = null,
} = {}) {
  const defaults = isDecl(deploymentDefaults) ? deploymentDefaults : {};
  const enforcedSet = asSubkeySet(enforcedBy, EXECUTED_MEMORY_SUBKEYS);
  const deniedSet = asSubkeySet(deniedBy, new Set());
  const rows = {};
  for (const sub of MEMORY_SUBKEYS) {
    const [axis, key] = sub.split(".");
    let declared = null;
    for (const [, declaration] of levels) {
      const segment = isDecl(declaration) ? declaration[axis] : null;
      if (isDecl(segment) && segment[key] !== undefined) {
        declared = segment[key];
        break;
      }
    }
    let effective = null;
    let source = null;
    for (const [label, declaration] of levels) {
      const segment = isDecl(declaration) ? declaration[axis] : null;
      const value = isDecl(segment) ? segment[key] : undefined;
      // `inherit` is not a value — it is an instruction to keep looking upward.
      if (value === undefined || value === null) continue;
      if (axis === "process" && key === "distill" && value === "inherit") continue;
      effective = value;
      source = label;
      break;
    }
    if (effective === null) {
      const depSegment = isDecl(defaults[axis]) ? defaults[axis] : null;
      const depValue = isDecl(depSegment) ? depSegment[key] : undefined;
      // `null` is "no opinion", not "the value null" — the reference
      // implementation (memory_decl.resolve_effective) skips `None` here, and a
      // default that resolved to null would stop the platform fallback from
      // running, i.e. the same input would yield a different effective value in
      // paas than in the memory service.
      if (depValue !== undefined && depValue !== null) {
        effective = depValue;
        source = "deployment";
      } else {
        const platformSegment = PLATFORM_MEMORY_DEFAULTS[axis];
        const platformValue = platformSegment ? platformSegment[key] : undefined;
        if (platformValue !== undefined) {
          effective = platformValue;
          source = "platform";
        }
      }
    }

    // The enforcement column. Order matters: a denial is a fact about the
    // grant, which is narrower than both the declaration and the default.
    let enforced;
    if (declared !== null && deniedSet.has(sub)) {
      enforced = MEMORY_ENFORCEMENT_STATES.DENIED;
      // Task 5.2's composition: declared shared + no pack rw ⇒ the effective
      // rule is "none". Kept only for the refused key, so every other row's
      // resolution is untouched.
      effective = "none";
    } else if (declared === null && (source === "platform" || source === null)) {
      // Nobody declared it and no operator default exists: the pre-change
      // behaviour stands, i.e. the pack applies no narrowing (D6).
      enforced = MEMORY_ENFORCEMENT_STATES.LEGACY;
    } else if (!enforcedSet.has(sub)) {
      // Declared (or operator-defaulted), but no data-plane consumer applies it.
      // The honest answer — and the exact defect this change exists to remove.
      enforced = MEMORY_ENFORCEMENT_STATES.UNVERIFIED;
    } else {
      enforced = effective;
    }

    rows[sub] = {
      declared,
      inherited_from: source,
      effective,
      executed: EXECUTED_MEMORY_SUBKEYS.has(sub),
      enforced,
    };
  }
  return rows;
}

/**
 * Whether `enforced` carries an applied value rather than one of the sentinels.
 * A UI that wants to render "in force: <value>" must gate on this instead of on
 * `executed` (which answers a paas-local question) or on `effective` (which only
 * says the declaration resolved).
 */
export function isEnforcedValue(value) {
  return value !== null && value !== undefined && !ENFORCEMENT_SENTINELS.has(value);
}

/**
 * Sub-keys someone DECLARED that nothing will act on.
 *
 * Filtered to declared values on purpose: every row's `executed` flag already
 * tells the truth about every key, including ones resolving from a default. This
 * list is the actionable subset — "you asked for this and no code does it" — so it
 * stays empty until someone declares something this version cannot honour.
 */
export function unexecutedMemory(rows) {
  return MEMORY_SUBKEYS.filter((sub) => rows[sub] && rows[sub].declared !== null && !rows[sub].executed);
}

/**
 * The two spellings of the read axis must agree where both speak.
 *
 * Lives here rather than in the knowledge-profile module because it is a
 * CROSS-FIELD rule of the pack manifest: `knowledge.memory` is one segment and
 * `memory.read` is another, and only a caller holding both can compare them.
 * Keys only one side mentions are not conflicts — they are the normal case of a
 * pack that migrated one key at a time.
 *
 * @param {unknown} knowledgeMemory the `knowledge.memory` segment (optional)
 * @param {unknown} memoryRead      the `memory.read` axis (optional)
 */
export function checkReadSpellingAgreement(knowledgeMemory, memoryRead) {
  const a = isPlainObject(knowledgeMemory) ? knowledgeMemory : null;
  const b = isPlainObject(memoryRead) ? memoryRead : null;
  if (!a || !b) return [];
  const errors = [];
  // `enabled: false` and `scope: "off"` say the same thing, so map before
  // comparing — otherwise a pack writing both legitimately looks like a conflict.
  const readScope = (seg) => (seg.enabled === false ? "off" : seg.scope);
  if (a.enabled !== undefined && b.scope !== undefined && (a.enabled === false) !== (b.scope === "off")) {
    errors.push({
      error: `knowledge.memory.enabled is ${JSON.stringify(a.enabled)} but memory.read.scope is ${JSON.stringify(b.scope)}; they name the same switch and must agree`,
      path: "memory.read.scope",
      code: "read_memory_conflict",
    });
  } else if (a.scope !== undefined && b.scope !== undefined && readScope(a) !== readScope(b)) {
    errors.push({
      error: `knowledge.memory.scope is ${JSON.stringify(a.scope)} but memory.read.scope is ${JSON.stringify(b.scope)}; they name the same axis and must agree (keep one)`,
      path: "memory.read.scope",
      code: "read_memory_conflict",
    });
  }
  if (a.budget !== undefined && b.budget !== undefined && a.budget !== b.budget) {
    errors.push({
      error: `knowledge.memory.budget is ${JSON.stringify(a.budget)} but memory.read.budget is ${JSON.stringify(b.budget)}; they name the same axis and must agree (keep one)`,
      path: "memory.read.budget",
      code: "read_memory_conflict",
    });
  }
  return errors;
}

// ── effective read policy (openspec: honor-pack-memory-read-policy) ──────────
//
// The read axis has three possible sources at runtime, most specific first:
//
//   1. the fleet's explicit override (`fleets.knowledge_profile`, owner-set)
//   2. the pack manifest's `memory.read`
//   3. the cell default (`cell_settings.knowledgeProfile`), else platform default
//
// Resolution is PER SUB-KEY (D1): an override may set `scope` while the pack's
// `budget` still applies. `memoryRows` already implements that chain; these
// helpers only translate the two declaration shapes onto its `read` axis.

/** Fold `{ memory | read }` (knowledge-profile spelling) onto `{ read }`. */
export function readDeclarationFromProfile(raw) {
  if (!isPlainObject(raw)) return {};
  const seg = isPlainObject(raw.read) ? raw.read : isPlainObject(raw.memory) ? raw.memory : null;
  return readAxisFromSegment(seg);
}

function readAxisFromSegment(seg) {
  if (!isPlainObject(seg)) return {};
  const read = {};
  // `enabled: false` is the legacy spelling of `scope: "off"`.
  if (seg.enabled === false) read.scope = "off";
  else if (typeof seg.scope === "string") read.scope = seg.scope;
  if (Number.isInteger(seg.budget)) read.budget = seg.budget;
  return Object.keys(read).length ? { read } : {};
}

/**
 * A manifest's four-axis declaration, with the legacy `knowledge.memory`
 * spelling folded onto `read` when `memory.read` is absent.
 */
export function declarationFor(manifest) {
  const decl = isPlainObject(manifest?.memory) ? { ...manifest.memory } : {};
  if (!decl.read) {
    const legacy = isPlainObject(manifest?.knowledge?.memory) ? manifest.knowledge.memory : null;
    const folded = readAxisFromSegment(legacy);
    if (folded.read) decl.read = folded.read;
  }
  return decl;
}

/**
 * Resolve the effective `read.scope` / `read.budget` for a fleet member.
 *
 * @param {{fleetOverride?: *, packManifest?: *, cellDefault?: *}} [inputs]
 * @returns {{scope: *, budget: *, inherited_from: {scope: string|null, budget: string|null},
 *   executed: {scope: boolean, budget: boolean},
 *   enforced: {scope: *, budget: *}, rows: object}}
 *   `enforced` is carried straight from the rows: a value when the injector
 *   applies one, otherwise the `legacy`/`unverified` sentinel. It is NOT a
 *   re-resolution of scope/budget, so a caller cannot read it as "in force"
 *   without checking `isEnforcedValue`.
 */
export function resolveReadPolicy({ fleetOverride = null, packManifest = null, cellDefault = null } = {}) {
  const rows = memoryRows(
    [
      ["fleet", readDeclarationFromProfile(fleetOverride)],
      ["pack", declarationFor(packManifest)],
    ],
    { deploymentDefaults: readDeclarationFromProfile(cellDefault) },
  );
  const scope = rows["read.scope"];
  const budget = rows["read.budget"];
  return {
    scope: scope.effective,
    budget: budget.effective,
    inherited_from: { scope: scope.inherited_from, budget: budget.inherited_from },
    executed: { scope: scope.executed, budget: budget.executed },
    enforced: { scope: scope.enforced, budget: budget.enforced },
    rows: { "read.scope": scope, "read.budget": budget },
  };
}

/**
 * Project a resolved read policy onto a knowledge profile. The injection
 * surface reads `read` directly; `memory` is reconciled to the same values so
 * every pre-existing `kp.memory.*` reader stays consistent (one verdict).
 */
export function applyReadPolicy(profile, read) {
  const base = isPlainObject(profile) ? profile : {};
  return {
    ...base,
    memory: {
      ...(isPlainObject(base.memory) ? base.memory : {}),
      scope: read.scope,
      budget: read.budget,
      enabled: read.scope !== "off",
    },
    read,
  };
}

// ── scope runtime: the three axes, decided (openspec: pack-memory-scope-runtime)
//
// Until this change the three non-process axes were declarable and executable by
// nothing: the MCP write tool accepted `target: shared` whatever the pack said,
// recall was handed a scope and decided for itself, and "whose conclusion counts
// for others" lived in prose. A declaration no code refuses is decoration — and
// worse, the read face could not tell decoration from enforcement, so a team
// could preview `store.home: member` while its pages kept landing in shared.
//
// Each axis therefore gets a decision function here, pure like the rest of this
// module:
//
//   resolveStoreHome       home      → the partition under the token's OWN root (D2)
//   filterRecallPages      scope     → which pages a turn may see, each with `source`
//   adjudicateMemoryWrite  authority → may this token write `target: shared`?
//   describeMemoryScope    the composition the read face renders (D4)
//
// They live in paas rather than in fd-memory because the pack gate has to answer
// "would this declaration be honoured?" while the memory service is unreachable,
// and because a second copy of the check order is how `read.scope: own` came to
// mean three different things in three repos. fd-memory's data plane is the
// caller that turns a refusal into a 403; the vocabulary and the order of checks
// are defined once, here, and mirrored by the gate (validate_manifest.py).
//
// `executed` is NOT flipped by any of this: it stays the paas-measured consumer
// list, so a deployment that has not wired these functions keeps reading
// `unverified` instead of a rule nobody applies (D4's whole point).

/**
 * What a credential is rooted at — a DIFFERENT vocabulary from STORE_HOMES even
 * though it reuses the same three words. A home is where a page lands; a family
 * is what the token can prove it owns. They are compared (that check is the point
 * of `resolveStoreHome`), never substituted for one another.
 */
export const TOKEN_FAMILIES = Object.freeze(["fleet", "member", "person"]);

/**
 * Which homes a token family can resolve at all.
 *
 * `person` owns `u/<user>` and therefore has no pack partition to land in; the
 * spec refuses that pairing instead of silently picking the nearest partition,
 * because a silent fallback is how a member's page ends up in somebody else's
 * store with nothing in the logs to say so.
 */
export const HOMES_BY_TOKEN_FAMILY = Object.freeze({
  fleet: Object.freeze(["fleet", "member"]),
  member: Object.freeze(["fleet", "member"]),
  person: Object.freeze(["person"]),
});

/** One path segment of an identity: no separators, no traversal, no root prefix. */
const IDENTITY_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function identitySegment(value, key) {
  if (typeof value !== "string" || !value.trim()) {
    return {
      code: "identity_missing",
      error: `identity.${key} is required to resolve this store.home`,
    };
  }
  const segment = value.trim();
  // A segment that carries a separator, a `..` or a root prefix (`d-`/`u-`) would
  // let the caller change the SHAPE of the namespace instead of choosing a project
  // inside it — the same boundary the declaration side enforces on `store.home`.
  if (!IDENTITY_SEGMENT.test(segment) || segment.includes("..") || /^[du]-/.test(segment)) {
    return {
      code: "identity_segment_invalid",
      error: `identity.${key} = ${JSON.stringify(value)} is not a single namespace segment (a root prefix, a separator or '..' would address another root)`,
    };
  }
  return { value: segment };
}

const optionalSegment = (value, key) => {
  if (value === undefined || value === null) return null;
  return identitySegment(value, key).value ?? null;
};

/**
 * The own-partition namespace, from whichever id the token actually carries.
 *
 * A `member` home requires an agent id; a `fleet` home does not, yet the same
 * member still owns its project and a read filter needs both sides of the pair.
 * An id present but malformed yields null rather than a synthesized path — a
 * namespace this function guessed is a namespace a write could land in.
 */
function namespacesOwn(parts, identity) {
  const agent = parts.agentId ?? optionalSegment(identity.agentId, "agentId");
  const owner = parts.user ?? optionalSegment(identity.user, "user");
  if (agent && parts.packId) return `d/${parts.packId}/${agent}`;
  return owner ? `u/${owner}` : null;
}

/**
 * Resolve `store.home` to a project under the token's own root (task 1.1 / D2).
 *
 * The declaration chooses a PARTITION; the token chooses the ROOT. That split is
 * why this takes an identity at all: without one, `fleet` would have to be
 * interpreted as "some pack's shared project", i.e. the pack would be naming an
 * address — the one thing `store.home` is forbidden to do.
 *
 * @param {{home?: string, identity?: {family?: string, packId?: string, agentId?: string, user?: string}}} [input]
 * @returns {{
 *   ok: boolean, home: *, family: string|null, root?: string, project?: string|null,
 *   namespace?: string, namespaces?: {own: string|null, shared: string|null},
 *   code?: string, error?: string,
 * }}
 *   `namespaces` is the pair a read filter needs, resolved from the same identity:
 *   `shared` is `d/<pack>/shared`, `own` is `d/<pack>/<agent>` (or `u/<user>` for
 *   a person token). Rows that failed carry no namespaces — a half-resolved store
 *   is exactly what must not reach a write.
 */
export function resolveStoreHome({ home, identity } = {}) {
  // The declaration half of the rule is the validator's: same codes, same message,
  // one implementation. `d-mypack` therefore lands on `store_home_addressed` here
  // too, for the reason the author needs to read.
  const shape = checkValue("store", "home", home, "store.home");
  if (shape) return { ok: false, home, family: null, namespaces: null, ...shape };

  const family = isDecl(identity) ? identity.family : null;
  if (!TOKEN_FAMILIES.includes(family)) {
    return {
      ok: false,
      home,
      family: family ?? null,
      namespaces: null,
      code: "identity_invalid",
      error: `identity.family must be one of ${TOKEN_FAMILIES.join(", ")} (got ${JSON.stringify(family ?? null)}); the store root is resolved from the token, so a caller that cannot name the family cannot resolve store.home either`,
    };
  }

  const homes = HOMES_BY_TOKEN_FAMILY[family];
  if (!homes.includes(home)) {
    return {
      ok: false,
      home,
      family,
      namespaces: null,
      code: "store_home_family_mismatch",
      error: `store.home = ${JSON.stringify(home)} cannot be resolved by a ${family} token (family=${family} owns ${homes.join(" / ")}); the root comes from identity, so this is refused instead of silently landing in a neighbouring partition`,
    };
  }

  const need = home === "person" ? ["user"] : home === "fleet" ? ["packId"] : ["packId", "agentId"];
  const parts = {};
  for (const key of need) {
    const segment = identitySegment(identity[key], key);
    if (!segment.value) {
      return {
        ok: false,
        home,
        family,
        namespaces: null,
        code: segment.code,
        error: `${segment.error} — store.home = ${JSON.stringify(home)} needs it, and a ${family} token that cannot supply it must be refused rather than guessed`,
      };
    }
    parts[key] = segment.value;
  }

  const namespaces = {
    // The pair a filter needs is a property of the IDENTITY, not of the home that
    // was chosen: a member landing in `fleet` today still owns `d/<pack>/<agent>`
    // and can be asked to read it. Ids the chosen home did not need are taken
    // from the token when it carries a usable one, else left null (never guessed).
    own: namespacesOwn(parts, identity),
    shared: parts.packId ? `d/${parts.packId}/shared` : null,
  };

  if (home === "person") {
    return {
      ok: true,
      home,
      family,
      root: `u-${parts.user}`,
      project: null,
      namespace: `u/${parts.user}`,
      namespaces,
    };
  }

  const project = home === "fleet" ? "shared" : parts.agentId;
  return {
    ok: true,
    home,
    family,
    root: `d-${parts.packId}`,
    project,
    namespace: `d/${parts.packId}/${project}`,
    namespaces,
  };
}

/** The rendered size of one page — the field the injector writes. */
const pageChars = (page) => {
  const text = page?.text ?? page?.content ?? page?.body;
  return typeof text === "string" ? text.length : 0;
};

/**
 * Which partition a page came from: the tag if the store supplied one, else the
 * namespace it was read from.
 *
 * A page whose origin cannot be established is NOT kept. A scope filter that
 * passes through pages it cannot classify is not a filter — in `shared` mode it
 * would leak the member's own notes, which is the leak this axis exists to stop.
 * Callers that hand in untagged pages must therefore pass `namespaces`.
 */
function pageSource(page, namespaces) {
  const tagged = page?.source;
  if (tagged === "own" || tagged === "shared") return tagged;
  const ns = page?.namespace;
  if (typeof ns !== "string" || !ns) return null;
  const own = namespaces?.own ?? null;
  const shared = namespaces?.shared ?? null;
  if (shared && ns === shared) return "shared";
  if (own && ns === own) return "own";
  // No namespaces at all: the only shape that can still be read off the string is
  // the reserved `shared` project name. Everything else stays unknown (dropped).
  if (!shared && !own) return ns.endsWith("/shared") ? "shared" : null;
  return null;
}

/**
 * Apply `read.scope` to a recall result (tasks 2.1 / 2.2).
 *
 *   shared      only the pack's shared pages
 *   own+shared  both, each carrying `source: own|shared`
 *   off         nothing injected — and nothing deleted: the function never mutates
 *               its input, and returns `candidates` so a caller can see the pages
 *               are still there
 *
 * Order is preserved (the upstream store sorted them; a filter that re-sorts is a
 * second ranking nobody declared) and the budget is applied AFTER the scope cut,
 * so a `shared` read does not spend its ceiling on pages it may not show. Under
 * `own+shared` nothing is filtered, which is what makes the pre-change ladder and
 * the new one byte-identical there.
 *
 * @param {Array<object>} pages
 * @param {{
 *   scope?: string, budget?: number|null,
 *   namespaces?: {own?: string|null, shared?: string|null},
 * }} [options]
 * @returns {{
 *   scope: string, injected: boolean, pages: Array<object>, candidates: number,
 *   used: number, dropped: {own: number, shared: number, unknown: number, budget: number},
 *   error: {code: string, message: string}|null,
 * }}
 */
export function filterRecallPages(pages, { scope = "own+shared", budget = null, namespaces = null } = {}) {
  const list = Array.isArray(pages) ? pages : [];
  const dropped = { own: 0, shared: 0, unknown: 0, budget: 0 };

  // `own` (and any typo) is refused by the same validator the manifest gate uses,
  // so the runtime cannot accept a scope the declaration face rejects.
  const refusal = validateMemoryBlock({ read: { scope } })[0] ?? null;
  if (refusal) {
    return {
      scope,
      injected: false,
      pages: [],
      candidates: list.length,
      used: 0,
      dropped,
      error: { code: refusal.code, message: refusal.error },
    };
  }

  if (scope === "off") {
    return { scope, injected: false, pages: [], candidates: list.length, used: 0, dropped, error: null };
  }

  const wanted = scope === "shared" ? new Set(["shared"]) : new Set(["own", "shared"]);
  const cap = Number.isInteger(budget) && budget >= 0 ? budget : null;
  const kept = [];
  let used = 0;
  let full = false;
  for (const page of list) {
    const source = pageSource(page, namespaces);
    if (!source) {
      dropped.unknown += 1;
      continue;
    }
    if (!wanted.has(source)) {
      dropped[source] += 1;
      continue;
    }
    // A hard cut, not a backfill: skipping an oversized page and continuing would
    // reorder the ladder by page size. Truncation is the renderer's job.
    if (full) {
      dropped.budget += 1;
      continue;
    }
    const size = pageChars(page);
    if (cap !== null && used + size > cap) {
      full = true;
      dropped.budget += 1;
      continue;
    }
    used += size;
    kept.push({ ...page, source });
  }

  return { scope, injected: true, pages: kept, candidates: list.length, used, dropped, error: null };
}

/** Where a write may land. `shared` is the pack's shared project; `own` is the writer's. */
export const WRITE_TARGETS = Object.freeze(["own", "shared"]);

/** Every refusal a write gate can return, as one shape. */
const writeRefusal = (base, code, error, patch = {}) => ({
  ...base,
  ...patch,
  ok: false,
  allowed: false,
  status: 403,
  code,
  error,
});

/**
 * Adjudicate one memory write against `write.authority` (tasks 3.1 / 3.2).
 *
 * Precedence, narrowest first: an unauthorized token cannot widen a private
 * authority, and a declared `shared` authority cannot outrun the grant that
 * carries it. Undeclared stays legacy (D6) — but legacy is not a grant, so a
 * token without pack rw is still refused; the two refusals carry different codes
 * because they mean different things to whoever has to fix them.
 *
 * Fail-closed on shapes this module cannot interpret: an unknown authority or an
 * unknown target is a 403, not a default. A gate that guesses is not a gate.
 *
 * @param {{declaration?: object|null, target?: string, grant?: {packRw?: boolean}|null}} [input]
 * @returns {{
 *   ok: boolean, allowed: boolean, status: number, code: string, error: string|null,
 *   target: *, declared: string|null, effective: string|null, enforced: string,
 * }}
 *   `declared`/`effective`/`enforced` are the same three columns the read face
 *   renders, so a 403 and the row an operator is looking at agree.
 */
export function adjudicateMemoryWrite({ declaration, target = "own", grant = null } = {}) {
  const authority = isDecl(declaration) && isDecl(declaration.write) ? (declaration.write.authority ?? null) : null;
  const base = { target, declared: authority, effective: authority, enforced: authority };

  if (!WRITE_TARGETS.includes(target)) {
    return writeRefusal(
      base,
      "memory_target_invalid",
      `target = ${JSON.stringify(target)} is not one of ${WRITE_TARGETS.join(", ")}; refusing instead of guessing which partition was meant`,
      { enforced: MEMORY_ENFORCEMENT_STATES.DENIED },
    );
  }

  if (authority !== null && !WRITE_AUTHORITIES.includes(authority)) {
    return writeRefusal(
      base,
      "write_authority_invalid",
      `write.authority = ${JSON.stringify(authority)} is not one of ${WRITE_AUTHORITIES.join(", ")}; the declaration face refuses this value too, so the write is refused rather than given a guessed authority`,
      { enforced: MEMORY_ENFORCEMENT_STATES.DENIED },
    );
  }

  if (target === "own") {
    return {
      ...base,
      ok: true,
      allowed: true,
      status: 200,
      code: "write_target_own",
      error: null,
      enforced: authority ?? MEMORY_ENFORCEMENT_STATES.LEGACY,
    };
  }

  if (authority === "private") {
    return writeRefusal(
      base,
      "write_authority_private",
      'target = "shared" refused: authority=private — this role\'s pages stay in its own partition, because a private conclusion is not evidence for the rest of the pack. Write with target: "own", or declare write.authority: shared if the conclusion really is shared.',
      { enforced: "private" },
    );
  }

  if (authority === "shared") {
    if (isDecl(grant) && grant.packRw === false) {
      return writeRefusal(
        base,
        "write_authority_grant_narrower",
        'target = "shared" refused: declared=shared but the token has no pack rw, and the narrower of declaration and grant wins (effective=none, enforced=denied). The read face reports the same row, so the pack does not look in force because it declared itself so.',
        { effective: "none", enforced: MEMORY_ENFORCEMENT_STATES.DENIED },
      );
    }
    return {
      ...base,
      ok: true,
      allowed: true,
      status: 200,
      code: "write_authority_shared",
      error: null,
      enforced: "shared",
    };
  }

  // Undeclared: legacy behaviour (D6). `target: shared` is allowed only because
  // the pre-change host allowed it — never because silence is an authorization.
  if (isDecl(grant) && grant.packRw === false) {
    return writeRefusal(
      base,
      "memory_grant_denied",
      'target = "shared" refused: no write.authority declared (legacy) and the token has no pack rw; legacy keeps the pre-change behaviour, it is not a grant',
      { enforced: MEMORY_ENFORCEMENT_STATES.DENIED },
    );
  }
  return {
    ...base,
    ok: true,
    allowed: true,
    status: 200,
    code: "write_authority_legacy",
    error: null,
    enforced: MEMORY_ENFORCEMENT_STATES.LEGACY,
  };
}

/**
 * Sub-keys a grant refuses despite a declaration — the `deniedBy` input of
 * `memoryRows` (task 3.2).
 *
 * Only `write.authority` narrows today: a missing pack rw is a fact about one
 * axis (may this role's pages be shared?), while the read scopes are decided by
 * the fleet's override ladder, not by a grant. Saying so here keeps the read face
 * from inventing a denial nobody measured.
 */
export function deniedSubkeysForGrant(grant) {
  return isDecl(grant) && grant.packRw === false ? ["write.authority"] : [];
}

/**
 * Sub-keys this module can DECIDE — the set a wired caller passes as `enforcedBy`.
 *
 * Deliberately not the default anywhere: `memoryRows` keeps defaulting to the
 * measured `EXECUTED_MEMORY_SUBKEYS`, so a caller that has not wired these
 * functions still reads `unverified` instead of a rule. Passing this set is a
 * claim ("I apply these"), and the pack gate is the caller that can make it: it
 * refuses a manifest whose declaration these functions refuse.
 *
 * `process.distill` is in the list because it is already applied through the pack
 * root's policy document — a set that omitted it would make the gate report a
 * wired key as unverified and teach operators to ignore the column.
 */
export const SCOPE_RUNTIME_SUBKEYS = Object.freeze([
  "store.home",
  "read.scope",
  "read.budget",
  "write.authority",
  "process.distill",
]);

const HELD_BACK_REASON = Object.freeze({
  [MEMORY_ENFORCEMENT_STATES.DENIED]: "the grant is narrower than the declaration (effective none)",
  [MEMORY_ENFORCEMENT_STATES.UNVERIFIED]: "declared, but no data-plane consumer applies it in this version",
});

const heldBackReason = (row) => HELD_BACK_REASON[row.enforced] ?? "not in force";

/**
 * The read face for one member: the five-column rows plus the three decisions
 * (task 5.2 / D4).
 *
 * `inForce` is the ONLY list a UI may render as "in force". A declaration that
 * resolved but was refused by the grant, or that no consumer applies, shows up in
 * `heldBack` with the reason — the "declared shared / effective none / enforced
 * denied" composition the spec asks for is exactly this, not a special case.
 *
 * @param {{
 *   levels?: Array<[string, object]>, deploymentDefaults?: object,
 *   identity?: object|null, grant?: {packRw?: boolean}|null,
 *   writeTarget?: string, enforcedBy?: Iterable<string>|Set<string>,
 * }} [input]
 * @returns {{
 *   rows: object, store: object|null, write: object,
 *   read: {scope: *, budget: *, injected: boolean},
 *   inForce: string[], heldBack: Array<{sub: string, declared: *, effective: *,
 *     enforced: *, why: string}>, unexecuted: string[],
 * }}
 */
export function describeMemoryScope({
  levels = [],
  deploymentDefaults = {},
  identity = null,
  grant = null,
  writeTarget = "shared",
  enforcedBy = EXECUTED_MEMORY_SUBKEYS,
} = {}) {
  const rows = memoryRows(levels, { deploymentDefaults, enforcedBy, deniedBy: deniedSubkeysForGrant(grant) });
  const authorityRow = rows["write.authority"];
  // The verdict is recomputed from what was DECLARED, so a denial still shows
  // `declared: shared` rather than the `none` it collapsed to.
  const authority = authorityRow.declared !== null ? authorityRow.declared : authorityRow.effective;
  const scope = rows["read.scope"].effective;

  const inForce = MEMORY_SUBKEYS.filter((sub) => isEnforcedValue(rows[sub].enforced));
  const heldBack = MEMORY_SUBKEYS.filter((sub) => rows[sub].declared !== null && !isEnforcedValue(rows[sub].enforced)).map(
    (sub) => ({
      sub,
      declared: rows[sub].declared,
      effective: rows[sub].effective,
      enforced: rows[sub].enforced,
      why: heldBackReason(rows[sub]),
    }),
  );

  return {
    rows,
    store: identity ? resolveStoreHome({ home: rows["store.home"].effective, identity }) : null,
    write: adjudicateMemoryWrite({ declaration: { write: { authority } }, target: writeTarget, grant }),
    read: { scope, budget: rows["read.budget"].effective, injected: scope !== "off" },
    inForce,
    heldBack,
    unexecuted: unexecutedMemory(rows),
  };
}
