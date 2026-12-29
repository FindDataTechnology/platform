// Fleet template manifest parsing + validation (agent-fleet-templates).
//
// A pack's optional `fleet` section IS the template. This module is the single
// parser/validator for it: shape gates (members/ref tree/cadence/targets),
// cycle rejection over parentRef edges, cron sanity, the optional
// `orchestration` section (validated by the SAME pure validator the live
// write face uses — server/fleet-orchestration.js — over the template member
// set), and the normalization every consumer (pack pre-validation,
// provisioner, exporter round-trip) shares. Packs WITHOUT a fleet section are
// plain packs — every entry point short-circuits on absence and behaves
// exactly as before (D1/D2 risk note).

import cronParser from "cron-parser";
// Pure leaf module (zero imports of its own) — importing it here keeps this
// file gateway-safe (no task-engine module graph rides along).
import { validateOrchestration, CARRIERS } from "./fleet-orchestration.js";
import { unknownPromptPlaceholders } from "./prompt-placeholders.js";
import { validateOrgans } from "../lib/agent-role.js";
import { validateBench } from "../lib/pack-bench.js";
import { normalizePermissionLayer, TEAM_RBAC_PENDING } from "../lib/team-rbac.js";
import {
  normalizeTeamKnowledgeGrants,
  normalizeMemberKnowledge,
  checkMemberKnowledgeAgainstGrants,
} from "../lib/team-knowledge.js";
import {
  MEMBER_MEMORY_CHARTER_MAX_CHARS,
  normalizeTeamMemoryGrants,
  normalizeMemberMemory,
  checkMemberMemoryAgainstGrants,
} from "../lib/team-memory.js";
import {
  normalizeMemberNotification,
  checkMemberNotificationChannelAvailable,
} from "../lib/team-notify.js";

// Minimal cron check (the engine's own parser, applied standalone): this
// module is also imported by the GATEWAY process (pack pre-validation), so it
// must not pull the task engine's module graph along.
function validateCron(expr, tz) {
  try {
    cronParser.parseExpression(expr, { tz: tz || undefined });
    return null;
  } catch {
    return `invalid cron expression: ${expr}`;
  }
}

export const TEMPLATE_TARGET_KINDS = ["pack-preset", "existing-persona", "existing-cluster", "existing-a2a", "tool", "bot", "auditor"];
// `auditor`（审计官）是 2026-11-09 新增的第五种岗位承载。模板能表达它，才谈得上
// 「一键起一支带审计的个人幕僚团」——否则每个想用审计官的人都得手工建岗。

// Template target kind → live-fleet targetKind. The orchestration validator
// speaks the LIVE member vocabulary (persona/cluster/a2a/tool/bot), so the
// template's members are projected through this map before validation — the
// member REFS stand in for the not-yet-minted member ids (design D3: same
// validator, member set swapped for the template's).
const TARGET_KIND_TO_MEMBER_KIND = {
  "pack-preset": "persona",
  "existing-persona": "persona",
  "existing-cluster": "cluster",
  "existing-a2a": "a2a",
  tool: "tool",
  bot: "bot",
  auditor: "auditor",
};

// The live face's 'server::tool' contract (server/tool-turn.js owns the
// canonical regex; this local mirror keeps this module gateway-pure — the
// canonical module pulls chat-history along).
const TOOL_TARGET_SHAPE_RE = /^([A-Za-z0-9][A-Za-z0-9._-]*)::([A-Za-z0-9][A-Za-z0-9._-]*)$/;
export const TEMPLATE_MEMBER_LIMIT = 50;

// The declaration's own bounds, unchanged from the values the old code applied
// with `slice(...)`. What changed is the ANSWER to an over-limit declaration:
// it used to be SILENTLY TRUNCATED, now it is REFUSED (`undefined` — the same
// answer as any other malformed shape). Truncation was not a smaller store, it
// was a different declaration: a root is the disk's identity
// (`deriveSharedWorkspaceUnit` hashes it), so cutting two different roots to
// the same 500 chars collapses two disks onto one lease key; cutting `members`
// drops people the deployer named, and the caller still got a 201. The delta
// says the read-back is same-shaped as the declaration ("root 原样、members 不
// 丢"), so an over-limit value has no same-shaped storage — refuse it.
// Exact-limit values pass byte-for-byte.
export const FLEET_WORKSPACE_ROOT_MAX = 500;
export const FLEET_WORKSPACE_MEMBERS_MAX = TEMPLATE_MEMBER_LIMIT;

// Rejection reason for a bad `{root, members?}` declaration. The normalizer
// intentionally answers `undefined` for every bad shape (all write faces gate
// on that single value); this helper exists ONLY for the rejection message, so
// a deployer hears why their declaration was refused. Never used to accept a
// shape the normalizer refused.
export function workspaceError(value) {
  if (value === null) return "workspace must be {root: string, members?: string[]}";
  if (!value || typeof value !== "object" || Array.isArray(value)) return "workspace must be an object {root, members?}";
  const root = typeof value.root === "string" ? value.root.trim() : "";
  if (!root) return "workspace.root must be a non-empty string";
  if (root.length > FLEET_WORKSPACE_ROOT_MAX) return `workspace.root exceeds ${FLEET_WORKSPACE_ROOT_MAX} characters`;
  if (value.members !== undefined && value.members !== null && !Array.isArray(value.members)) return "workspace.members must be an array";
  if (Array.isArray(value.members)) {
    const valid = value.members.filter((m) => typeof m === "string" && m.trim()).map((m) => m.trim());
    if (valid.length > FLEET_WORKSPACE_MEMBERS_MAX) return `workspace.members exceeds ${FLEET_WORKSPACE_MEMBERS_MAX} entries`;
  }
  return "workspace must be {root: string, members?: string[]}";
}

// Fleet-level shared workspace (land-fleet-workspace-on-run-domain): the SAME
// `{root, members?}` shape the facet stores (`facet/fleets-db.js`), so one
// declaration crosses both hosts without a second format. Returns null when
// cleared/absent, undefined when malformed — callers refuse instead of
// silently dropping a half-valid disk declaration.
export function normalizeFleetWorkspace(value) {
  if (value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const root = typeof value.root === "string" ? value.root.trim() : "";
  if (!root) return undefined;
  if (root.length > FLEET_WORKSPACE_ROOT_MAX) return undefined;
  // `members` is an ALLOW-LIST: the turn path reads `[]` as "no allow-list —
  // every member shares". A non-array value is therefore not "absent": a
  // deployer who typed `members:"m1"` meant to restrict the disk to m1, and
  // coercing it to `[]` would fail-OPEN the restricted disk to the whole team
  // while the caller got a 201. Refuse the bad shape instead of guessing a
  // more permissive meaning. `undefined` / `null` still mean "no allow-list"
  // (byte-identical to before); within an array, bad elements are filtered
  // (the long-standing contract scripts/test-facet-fleets.mjs pins).
  if (value.members !== undefined && value.members !== null && !Array.isArray(value.members)) return undefined;
  const members = Array.isArray(value.members)
    ? value.members.filter((m) => typeof m === "string" && m.trim()).map((m) => m.trim())
    : [];
  if (members.length > FLEET_WORKSPACE_MEMBERS_MAX) return undefined;
  return { root, members };
}

// The same declaration arrives a SECOND time when a cast is replayed: the
// provisioner's dedup anchor answers `deduped: true` with the existing row and
// never looks at the body again (server/fleet-provisioner.js), so a body-carried
// `workspace` used to stop dead at the run-domain door — the supply domain said
// "/srv/new" (or cleared the disk), the run domain kept "/srv/old", and the
// members' turns kept writing the disk the owner had moved away from. The
// declaration MUST NOT stop in one host's store (openspec:shared-agent-workspace
// 「舰队级共享盘声明在运行域同形可读」): a supplied override converges the existing
// row; an ABSENT one (undefined) leaves it untouched so a re-install stays
// byte-identical to the pre-change path (no re-declaration on replay).
// Pure on purpose: the route applies the returned write, so the decision has one
// testable home (`castWorkspaceUpdate`).
export function castWorkspaceUpdate(existingWorkspace, override) {
  if (override === undefined) return { write: false };
  const next = normalizeFleetWorkspace(override);
  // The write faces gate on `undefined` before they get here; if a caller feeds a
  // malformed shape anyway, refuse to write rather than clear someone's disk.
  if (next === undefined) return { write: false, malformed: true };
  const current = normalizeFleetWorkspace(existingWorkspace ?? null);
  // A stored value the normalizer cannot read (a hand-written row, a half
  // migrated one) has no "same shape" to compare against: converge it.
  if (current === undefined) return { write: true, workspace: next };
  return sameDeclaredWorkspace(current, next) ? { write: false } : { write: true, workspace: next };
}

// Equality of two normalized declarations. `root` is the disk's identity, so it
// compares verbatim; `members` is an allow-LIST, so its order is not part of the
// declaration ({"m1","m2"} and {"m2","m1"} name the same team).
function sameDeclaredWorkspace(a, b) {
  if (a === null || b === null) return a === b;
  if (a.root !== b.root) return false;
  const left = [...a.members].sort();
  const right = [...b.members].sort();
  return left.length === right.length && left.every((m, i) => m === right[i]);
}

// ── Per-member runtime config (enrich-fleet-template-member-config) ──────────
// The six fields a template member may declare that land on the member row's
// runtime columns. Listed here so the parser accepts them, the provisioner
// carries them, and the closure test can prove each has a createMember column
// (see scripts/test-fleet-member-runtime-fields.mjs — a name on this list with
// no INSERT column is silently dropped, which is the bug this change fixes).
export const MEMBER_RUNTIME_FIELDS = Object.freeze([
  "model",
  "fallbackModel",
  "effort",
  "contextBudget",
  "carrier",
  "inputPolicy",
  // 并行份数与工作台隔离（fleet-run-concurrency）：两者都有 createMember 的
  // INSERT 列，所以按本清单的语义（「能对上 INSERT 列」）放在这里。
  "concurrency",
  "workbench",
  // Execution harness (carry-member-harness-in-templates): the member-level
  // harness selector travels with the template so the provisioner can gate
  // on availability and the export round-trips it verbatim.
  "harness",
]);

// Every member key the parser knows: the structural fields handled inline
// below plus the six runtime fields (and `note`, a pre-existing free-form
// annotation the seed library already uses). Anything outside this set is
// refused so a typo (`modle`) can never be read as "field absent".
const MEMBER_KNOWN_FIELDS = new Set([
  "ref",
  "title",
  "titleKey",
  "target",
  "parentRef",
  "kpiSlots",
  "cadence",
  "note",
  // 逐岗记忆章程（enrich-fleet-template-member-config 3.1）：它不是成员表的列，
  // 而是装台时写进该岗 agent 文档的 `memory.guidance`（再由 catalog 透传到
  // catalogEntryPersona 的「【记忆章程】」段）。所以它不进 MEMBER_RUNTIME_FIELDS
  // ——那个清单的语义是「能对上 createMember 的 INSERT 列」，混进一个没有列的
  // 名字会让闭包测试变成假绿。
  "memory",
  // 逐岗 RBAC 声明（team-builder us-tb-rbac-by-preference）：岗位声明的权限
  // 项清单，建队实化时与用户偏好/团队授权/pack allowTools 取交集；未知项
  // fail-closed 并指明「待 agent-rbac 裁决」。
  "rbac",
  // 逐岗知库权限（team-builder us-tb-member-knowledge-role）：岗位可见的知库
  // audience + read/write/review 权限声明；建队实化落 fleet_members.knowledge，
  // 运行期由成员私有 library MCP 强制执行。越出团队授权 fail-closed。
  "knowledge",
  // 逐岗消息通知机制（team-builder us-tb-member-notify-choice）：岗位单独
  // 选择通知渠道/档位并声明产出/异常收件人；建队实化落 fleet_members.notification。
  "notification",
  // 成员依赖的来源 pack（us-yz-workspace-export）：模板实例化的岗位没有自己的
  // packId 列值，导出时挂上来源包的 id；它既是角色预设的出处，也是导入时
  // 必须先在目标环境安装好、否则拒收并逐项点名的依赖。
  "packId",
  ...MEMBER_RUNTIME_FIELDS,
]);

// 章程字数上限。与 `lib/pack-memory.js` 的「≤600 字散文」同源（agent 级
// `memory.guidance` 的历史约定）。超限**拒收而不是截断**：截断会让作者以为
// 写进去了，而读面显示的是一段被砍掉的话。
export const MEMBER_CHARTER_MAX_CHARS = MEMBER_MEMORY_CHARTER_MAX_CHARS;

// contextBudget range — mirrors server/fleet-model.js CONTEXT_BUDGET_FLOOR /
// CONTEXT_BUDGET_CEILING (imported there, but this module must stay
// gateway-pure, so the numbers are restated here). Kept honest by the drift
// test in scripts/test-fleet-member-runtime-fields.mjs, which reads that file's
// source and asserts the two pairs are equal.
const CONTEXT_BUDGET_FLOOR = 1024;
const CONTEXT_BUDGET_CEILING = 2_000_000;

// 并行份数的字面硬顶与工作台词表（fleet-run-concurrency）：本模块必须保持
// gateway-pure，故在此重述；与 server/fleet-model.js 的同名常量由漂移测试对拍。
const CONCURRENCY_HARD_MAX = 16;
const WORKBENCH_MODES = Object.freeze(["off", "auto"]);

// Exported so the drift test can compare them against server/fleet-model.js's
// same-named constants without importing that module here (purity).
export { CONTEXT_BUDGET_FLOOR, CONTEXT_BUDGET_CEILING, CONCURRENCY_HARD_MAX, WORKBENCH_MODES };

const isNonEmptyString = (v) => typeof v === "string" && v.trim().length > 0;
const isPlainObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);

// Runtime-field shape gate (parse-time only). effort is checked as a shape
// (non-empty string or null), NOT against a vocabulary — the legal levels are a
// deployment-time fact (effortUnion from the live dshModels roster), so the
// parser must not pretend to know them. The live write face
// (validateConfigDims) owns the vocabulary gate. Returns an error string|null.
// 逐岗记忆机制 + 章程（us-tb-member-memory-choice）：store/read/write 由
// lib/team-memory.js 的统一形状闸与团队授权闸处理（未知 store/scope/写权限
// 或越出团队授权 fail-closed）；guidance 仍沿用 ≤600 字、超限拒收不截断。

function validateRuntimeField(key, value, ref) {
  const where = `member '${ref}' ${key}`;
  switch (key) {
    case "model":
    case "fallbackModel":
      if (value !== null && !isNonEmptyString(value)) return `${where} must be a non-empty string or null`;
      return null;
    case "effort":
      if (value !== null && !isNonEmptyString(value)) return `${where} must be a non-empty string or null`;
      return null;
    case "contextBudget":
      if (
        value !== null &&
        (!Number.isInteger(value) || value < CONTEXT_BUDGET_FLOOR || value > CONTEXT_BUDGET_CEILING)
      ) {
        return `${where} must be an integer between ${CONTEXT_BUDGET_FLOOR} and ${CONTEXT_BUDGET_CEILING}, or null`;
      }
      return null;
    case "carrier":
      if (value !== null && !CARRIERS.includes(value)) return `${where} must be one of ${CARRIERS.join(", ")} (or null)`;
      return null;
    case "inputPolicy":
      if (value !== null && !isPlainObject(value)) return `${where} must be a plain object or null`;
      return null;
    // 并行份数与工作台（fleet-run-concurrency）。与 effort 同一种分工：解析期只
    // 校验**形状与字面闭合域**，真正依赖部署的天花板（池宽/内存/在途）由 live
    // 写面 validateConcurrencyWorkbench 拥有——模板不知道它会被装进哪个部署。
    case "concurrency":
      if (value !== null && (!Number.isInteger(value) || value < 1 || value > CONCURRENCY_HARD_MAX)) {
        return `${where} must be an integer between 1 and ${CONCURRENCY_HARD_MAX}, or null`;
      }
      return null;
    case "workbench":
      if (value !== null && !WORKBENCH_MODES.includes(value)) {
        return `${where} must be one of ${WORKBENCH_MODES.join(", ")} (or null)`;
      }
      return null;
    // Execution harness (carry-member-harness-in-templates): non-empty string ≤64 chars,
    // or null to inherit. The live face (validateConfigDims) owns the vocabulary gate.
    case "harness":
      if (value !== null && (!isNonEmptyString(value) || value.length > 64)) {
        return `${where} must be a non-empty string of at most 64 characters, or null`;
      }
      return null;
    default:
      return null;
  }
}

// Display-locale overlay shape (add-pack-locale-tracks D5) — same locale-tag
// rule as the pack manifest overlay (lib/pack-manifest.js LOCALE_KEY_RE).
const LOCALE_KEY_RE = /^[a-z]{2,3}(-[a-zA-Z0-9]{2,8})*$/;
// Overlay values are display text (a template name, a post title, a slot
// label) — a generous single cap keeps abuse out without policing wording.
const LOCALE_DISPLAY_CHARS = 200;
const displayOverride = (v) => typeof v === "string" && !!v.trim() && v.length <= LOCALE_DISPLAY_CHARS;

// ── 参数槽 (agent-fleet-templates delta: 模板可声明默认参数槽) ────────────────
// `fleet.params` 是可选扩展段 — 旧模板不声明时一切行为逐字节。占位引用形如
// `${name}` 只允许出现在白名单位置（fleet.name / member.target.{id,packId,
// presetId} / member.cadence.{cron,promptTemplate}）——参数不能改写结构
// （成员数/边/槽位键），只能调「值」。
export const TEMPLATE_PARAM_TYPES = ["string", "number", "boolean", "enum"];
const PARAM_NAME_RE = /^[a-z][a-zA-Z0-9_]{0,31}$/;
const PLACEHOLDER_RE = /\$\{([a-z][a-zA-Z0-9_]{0,31})\}/g;

function validateParamShape(p) {
  if (!p || typeof p !== "object" || Array.isArray(p)) return "each param must be an object";
  if (typeof p.name !== "string" || !PARAM_NAME_RE.test(p.name)) return "each param needs a name matching /^[a-z][a-zA-Z0-9_]{0,31}$/";
  if (!TEMPLATE_PARAM_TYPES.includes(p.type)) return `param '${p.name}' type must be one of ${TEMPLATE_PARAM_TYPES.join(", ")}`;
  if (p.type === "enum") {
    if (!Array.isArray(p.options) || p.options.length === 0 || p.options.some((o) => typeof o !== "string" || !o.trim())) {
      return `param '${p.name}' enum needs a non-empty options array of strings`;
    }
  } else if (p.options !== undefined) return `param '${p.name}' options only meaningful for enum`;
  if (p.default !== undefined) {
    const err = valueFitsType(p.default, p);
    if (err) return `param '${p.name}' default ${err}`;
    // 嵌套占位不解析（单遍替换纪律）：默认值里再引槽位 = 声明期就拒, 不让
    // 半成品出到运行面 (形状诚实胜过语法糖)。
    if ((p.type === "string" || p.type === "enum") && /\$\{/.test(String(p.default))) {
      return `param '${p.name}' default may not itself reference a parameter (nesting is not substituted)`;
    }
  }
  if (p.label !== undefined && (typeof p.label !== "string" || !p.label.trim())) return `param '${p.name}' label must be a non-empty string`;
  // 无默认值又非必填 = 一个永远解成空串的槽。占位符落在 id 位时，空串过得了
  // 参数校验，却在结构闸炸成「member 'x' target needs an id」——报错指不到
  // 参数（2026-11-28 实撞，company-fleet 四个 persona 槽）。在声明期就拒。
  if (p.default === undefined && p.required !== true) {
    return `param '${p.name}' has no default, so it must be declared required: true (an optional no-default slot silently resolves to an empty string)`;
  }
  return null;
}

function valueFitsType(value, p) {
  if (p.type === "string" && typeof value !== "string") return `must be a string`;
  if (p.type === "number" && (typeof value !== "number" || !Number.isFinite(value))) return `must be a finite number`;
  if (p.type === "boolean" && typeof value !== "boolean") return `must be a boolean`;
  if (p.type === "enum" && (typeof value !== "string" || !(p.options ?? []).includes(value))) {
    return `must be one of ${(p.options ?? []).join(", ")}`;
  }
  return null;
}

const PARAM_SLOTS = 16;

// Params normalization used by the parse output. Returns
// { ok, params } | { ok: false, error }.
function parseParams(params) {
  if (params === undefined || params === null) return { ok: true, params: null };
  if (!Array.isArray(params)) return { ok: false, error: "fleet.params must be an array" };
  if (params.length > PARAM_SLOTS) return { ok: false, error: `fleet.params is capped at ${PARAM_SLOTS}` };
  const seen = new Set();
  const out = [];
  for (const p of params) {
    if (p && typeof p === "object" && typeof p.name === "string" && seen.has(p.name)) {
      return { ok: false, error: `duplicate param '${p.name}'` };
    }
    const err = validateParamShape(p);
    if (err) return { ok: false, error: err };
    seen.add(p.name);
    out.push({
      name: p.name,
      type: p.type,
      ...(p.options ? { options: p.options } : {}),
      ...(p.default !== undefined ? { default: p.default } : {}),
      ...(p.required === true ? { required: true } : {}),
      ...(typeof p.label === "string" ? { label: p.label } : {}),
    });
  }
  return { ok: true, params: out.length ? out : null };
}

// 占位引用的登记: the string contains ${…} refs → each must name a declared
// param. Presence short-circuits the position's own shape checks at parse
// time (post-substitution re-parse is the structural gate).
function collectPlaceholderError(str, declared) {
  PLACEHOLDER_RE.lastIndex = 0;
  let match = PLACEHOLDER_RE.exec(str);
  while (match) {
    if (!declared.has(match[1])) return `references undeclared param '${match[1]}'`;
    match = PLACEHOLDER_RE.exec(str);
  }
  return null;
}

// Resolve a normalized template against caller-provided values: coerce + 必填
// gate + default backfill, then substitute EVERY whitelisted placeholder. Post-
// substitution structure is the caller's job to re-parse (provisioner 同缝).
// Returns { ok, errors: [{name, error}] , resolved } — resolved = {
//   template: substituted template object (deep clone), values }.
export function resolveFleetTemplateParams(template, provided = {}) {
  const params = template.params ?? [];
  const errors = [];
  const values = {};
  for (const p of params) {
    const raw = provided ? provided[p.name] : undefined;
    if (raw === undefined || raw === null || raw === "") {
      if (p.required === true && p.default === undefined) {
        errors.push({ name: p.name, error: "required" });
        continue;
      }
      values[p.name] = p.default !== undefined ? p.default : undefined;
    } else {
      const fit = valueFitsType(raw, p);
      if (fit) {
        errors.push({ name: p.name, error: fit });
        continue;
      }
      values[p.name] = raw;
    }
  }
  if (errors.length) return { ok: false, errors };

  const substitute = (str) =>
    String(str).replace(PLACEHOLDER_RE, (_, name) => {
      const v = values[name];
      if (v === undefined || v === null) return "";
      return typeof v === "boolean" || typeof v === "number" ? String(v) : String(v);
    });
  const clone = JSON.parse(JSON.stringify(template));
  if (typeof clone.name === "string") clone.name = substitute(clone.name);
  for (const m of clone.members ?? []) {
    if (typeof m.title === "string") m.title = substitute(m.title);
    for (const key of ["id", "packId", "presetId"]) {
      if (m.target && typeof m.target[key] === "string") m.target[key] = substitute(m.target[key]);
    }
    if (m.cadence) {
      if (typeof m.cadence.cron === "string") m.cadence.cron = substitute(m.cadence.cron);
      if (typeof m.cadence.promptTemplate === "string") m.cadence.promptTemplate = substitute(m.cadence.promptTemplate);
    }
  }
  delete clone.params;
  return { ok: true, resolved: { template: clone, values } };
}
export function parseFleetTemplate(manifest, options = {}) {
  const channelAvailability = options?.channelAvailability;
  if (!manifest || typeof manifest !== "object") return { ok: false, error: "manifest must be an object" };
  const section = manifest.fleet;
  if (section === undefined || section === null) return { ok: false, error: "no fleet section", code: "fleet_missing" };
  // 知验台声明块（openspec: add-bench-ontology-event-awareness）：团队规格里带
  // `bench` 块时，复用 lib/pack-bench.js 的同一 validateBench——缺事件层
  // （ontology）或形状错就拒收并指名字段，绝不另造第二套校验器。
  if (manifest.bench !== undefined && manifest.bench !== null) {
    const benchErrors = validateBench(manifest.bench, "bench");
    if (benchErrors.length) {
      return { ok: false, error: benchErrors[0].error, code: benchErrors[0].code, errors: benchErrors };
    }
  }
  if (typeof section !== "object" || Array.isArray(section)) {
    return { ok: false, error: "fleet section must be an object" };
  }
  const { name, nameKey, cover, members, requires } = section;
  const display = name ?? nameKey;
  // 参数槽段先行 — 成员的占位引用只许指向已声明槽位（占位不过关参数本身
  // 也过不了声明期）。
  const paramsParsed = parseParams(section.params);
  if (!paramsParsed.ok) return { ok: false, error: `fleet.params: ${paramsParsed.error}` };
  const declaredParams = new Set((paramsParsed.params ?? []).map((p) => p.name));
  if (typeof display !== "string" || !display.trim()) {
    return { ok: false, error: "fleet.name (or nameKey) is required" };
  }
  const namePlaceholderError = declaredParams.size ? collectPlaceholderError(display, declaredParams) : null;
  if (namePlaceholderError) return { ok: false, error: `fleet.name ${namePlaceholderError}` };
  if (!Array.isArray(members) || members.length === 0) {
    return { ok: false, error: "fleet.members must be a non-empty array", code: "fleet_members_empty" };
  }
  if (members.length > TEMPLATE_MEMBER_LIMIT) {
    return { ok: false, error: `fleet.members is capped at ${TEMPLATE_MEMBER_LIMIT}` };
  }

  // 团队级知库授权（us-tb-member-knowledge-role A2）：`fleet.knowledge.grants`
  // 声明本团队授权的 audience 与动作；岗位声明超出它就被拒收并逐条点名。
  let teamKnowledgeGrants = null;
  if (section.knowledge !== undefined && section.knowledge !== null) {
    const checked = normalizeTeamKnowledgeGrants(section.knowledge, "fleet.knowledge");
    if (!checked.ok) return { ok: false, error: checked.error, code: "fleet_knowledge_invalid" };
    teamKnowledgeGrants = checked.grants;
  }

  // 团队级记忆授权（us-tb-member-memory-choice A2）：`fleet.memory.grants`
  // 声明本团队授权的记忆仓库、读范围与写权限；岗位声明超出它就被拒收并
  // 指名岗位与字段，不静默降级成默认记忆机制。
  let teamMemoryGrants = null;
  if (section.memory !== undefined && section.memory !== null) {
    const checked = normalizeTeamMemoryGrants(section.memory, "fleet.memory");
    if (!checked.ok) return { ok: false, error: checked.error, code: "fleet_memory_invalid" };
    teamMemoryGrants = checked.grants;
  }

  const seenRefs = new Set();
  const pending = [];
  const memberKnowledgeByRef = new Map();
  const memberMemoryByRef = new Map();
  const memberNotificationByRef = new Map();
  for (const m of members) {
    if (!m || typeof m !== "object") return { ok: false, error: "each member must be an object" };
    const ref = m.ref;
    if (typeof ref !== "string" || !ref.trim()) return { ok: false, error: "each member needs a ref", code: "fleet_member_needs_ref" };
    if (seenRefs.has(ref)) return { ok: false, error: `duplicate member ref '${ref}'` };
    seenRefs.add(ref);
    // Unknown-field gate: a key outside MEMBER_KNOWN_FIELDS is refused (a
    // mistyped runtime field would otherwise read as "absent"). Runs before any
    // per-field validation so the typo is named, not silently dropped.
    for (const k of Object.keys(m)) {
      if (!MEMBER_KNOWN_FIELDS.has(k)) {
        return {
          ok: false,
          error: `member '${ref}' has unknown field '${k}'（已知：${[...MEMBER_KNOWN_FIELDS].join(", ")}）`,
          code: "fleet_member_unknown_field",
        };
      }
    }
    // Runtime-field shape gate (six fields; vocabulary/range owned by the live
    // write face for effort — see validateRuntimeField).
    for (const k of MEMBER_RUNTIME_FIELDS) {
      if (m[k] === undefined) continue;
      const err = validateRuntimeField(k, m[k], ref);
      if (err) return { ok: false, error: err, code: `fleet_member_${k}_invalid` };
    }
    // 成员依赖的来源 pack（us-yz-workspace-export）：与岗位写面的 packId 同界
    // —— 非空字符串且 ≤64 字符。null/缺省 = 不声明。
    if (m.packId !== undefined && m.packId !== null) {
      if (typeof m.packId !== "string" || !m.packId.trim() || m.packId.length > 64) {
        return {
          ok: false,
          error: `member '${ref}' packId must be a non-empty string of at most 64 characters (or null)`,
          code: "fleet_member_packId_invalid",
        };
      }
    }
    // 逐岗记忆机制 + 章程（us-tb-member-memory-choice）：先过形状闸（未知
    // store/scope/authority、未知字段、章程超限全部拒收），再对团队授权做
    // 子集判定；越出团队授权时指名岗位与字段（不静默降级成默认机制）。
    if (m.memory !== undefined) {
      const checked = normalizeMemberMemory(m.memory, `member '${ref}' memory`);
      if (!checked.ok) return { ok: false, error: checked.error, code: "fleet_member_memory_invalid" };
      if (checked.memory) {
        const exceeds = checkMemberMemoryAgainstGrants(checked.memory, teamMemoryGrants, { memberRef: ref });
        if (!exceeds.ok) {
          return {
            ok: false,
            error: exceeds.error,
            code: "team_memory_exceeds_team_grant",
            exceeding: exceeds.exceeding,
          };
        }
        memberMemoryByRef.set(ref, checked.memory);
      }
    }
    // 逐岗 RBAC 声明（team-builder us-tb-rbac-by-preference）：未知权限项
    // fail-closed，报错指明「待 agent-rbac 裁决」。
    if (m.rbac !== undefined) {
      const checked = normalizePermissionLayer(m.rbac, `member '${ref}' rbac`);
      if (!checked.ok) return { ok: false, error: checked.error, code: "team_rbac_unknown_permission" };
    }
    // 逐岗知库权限（us-tb-member-knowledge-role）：先过形状闸，再对团队授权
    // 做子集判定；超出的 audience / permission 逐条点名（不静默截断）。
    if (m.knowledge !== undefined) {
      const checked = normalizeMemberKnowledge(m.knowledge, `member '${ref}' knowledge`);
      if (!checked.ok) return { ok: false, error: checked.error, code: "fleet_member_knowledge_invalid" };
      if (checked.knowledge) {
        const exceeds = checkMemberKnowledgeAgainstGrants(checked.knowledge, teamKnowledgeGrants, { memberRef: ref });
        if (!exceeds.ok) {
          return {
            ok: false,
            error: exceeds.error,
            code: "team_knowledge_exceeds_team_grant",
            exceeding: exceeds.exceeding,
          };
        }
        memberKnowledgeByRef.set(ref, checked.knowledge);
      }
    }
    // 逐岗消息通知机制（us-tb-member-notify-choice）：先过形状闸（未知渠道/
    // 未知档位/非法收件人 fail-closed 点名拒绝）；调用方传入部署实际启用情况
    // 时，声明了未启用渠道要如实报告不可用——不静默丢通知，也不改成默认渠道。
    if (m.notification !== undefined) {
      const checked = normalizeMemberNotification(m.notification, `member '${ref}' notification`);
      if (!checked.ok) return { ok: false, error: checked.error, code: "fleet_member_notification_invalid" };
      if (checked.notification) {
        const available = checkMemberNotificationChannelAvailable(
          checked.notification,
          channelAvailability,
          { memberRef: ref },
        );
        if (!available.ok) {
          return {
            ok: false,
            error: available.error,
            code: "fleet_member_notification_channel_unavailable",
            channel: available.channel,
          };
        }
        memberNotificationByRef.set(ref, checked.notification);
      }
    }
    // 交叉闸（fleet-run-concurrency 2.2）：判**生效值**，不判声明值。岗位可以不写
    // workbench，只要模板舰队层写了 `constraints.workbench: "auto"`，`concurrency>1`
    // 就是合法的——所以这里要先按「岗位 → 模板舰队层 → 部署默认」解析一遍，再判。
    // 并行而各占一桌是物理前提，不是可以省掉的确认，因此在装配期就拒收。
    {
      const effConc = m.concurrency ?? section.orchestration?.constraints?.concurrency ?? 1;
      const effWb = m.workbench ?? section.orchestration?.constraints?.workbench ?? "off";
      if (effConc > 1 && effWb === "off") {
        return {
          ok: false,
          error: `member '${ref}' declares concurrency ${effConc} with workbench 'off' — 并行运行必须各自独占工作台（把 workbench 设为 "auto"，或在舰队 constraints 里声明）`,
          code: "fleet_member_parallel_needs_workbench",
        };
      }
    }
    const title = m.title ?? m.titleKey;
    if (typeof title !== "string" || !title.trim()) {
      return { ok: false, error: `member '${ref}' needs a title (or titleKey)`, code: "fleet_member_needs_title" };
    }
    const target = m.target;
    if (!target || typeof target !== "object") return { ok: false, error: `member '${ref}' needs a target`, code: "fleet_member_needs_target" };
    if (!TEMPLATE_TARGET_KINDS.includes(target.kind)) {
      return { ok: false, error: `member '${ref}' target.kind must be one of ${TEMPLATE_TARGET_KINDS.join(", ")}`, code: "fleet_target_kind_invalid" };
    }
    // 参数占位（agent-fleet-templates delta）：白名单位置里的 ${param} 引用
    // 只许指向已声明槽位；占位在场的位置其形状检查后置到替换后重解析。
    for (const key of ["id", "packId", "presetId"]) {
      if (typeof target[key] === "string" && PLACEHOLDER_RE.test(target[key])) {
        PLACEHOLDER_RE.lastIndex = 0;
        const err = collectPlaceholderError(target[key], declaredParams);
        if (err) return { ok: false, error: `member '${ref}' target.${key} ${err}` };
      }
    }
    const hasPlaceholder = (s) => {
    if (typeof s !== "string") return false;
    PLACEHOLDER_RE.lastIndex = 0;
    return PLACEHOLDER_RE.test(s);
  };
    if (target.kind === "pack-preset") {
      if (
        typeof target.packId !== "string" || !target.packId.trim() ||
        typeof target.presetId !== "string" || !target.presetId.trim()
      ) {
        return { ok: false, error: `member '${ref}' pack-preset target needs packId and presetId` };
      }
    } else if (typeof target.id !== "string" || !target.id.trim()) {
      return { ok: false, error: `member '${ref}' ${target.kind} target needs an id` };
    }
    if (target.kind === "tool" && !hasPlaceholder(target.id) && !TOOL_TARGET_SHAPE_RE.test(target.id)) {
      // Shape gate only (mirrors the live face's 'server::tool' contract);
      // whether the server is routable stays an instantiation-time fact.
      return { ok: false, error: `member '${ref}' tool target.id must be 'server::tool' (got '${target.id}')`, code: "fleet_tool_target_shape" };
    }
    if (m.kpiSlots !== undefined) {
      if (!Array.isArray(m.kpiSlots) || m.kpiSlots.length > 8) {
        return { ok: false, error: `member '${ref}' kpiSlots must be an array of at most 8` };
      }
      for (const slot of m.kpiSlots) {
        const label = slot?.label ?? slot?.labelKey;
        if (typeof slot?.key !== "string" || !slot.key.trim() || typeof label !== "string" || !label.trim()) {
          return { ok: false, error: `member '${ref}' kpiSlots need key and label` };
        }
      }
    }
    if (m.cadence !== undefined && m.cadence !== null) {
      const c = m.cadence;
      if (typeof c !== "object" || typeof c.cron !== "string") {
        return { ok: false, error: `member '${ref}' cadence must be {cron, tz?, promptTemplate}` };
      }
      if (!hasPlaceholder(c.cron)) {
        const invalid = validateCron(c.cron, c.tz ?? null);
        if (invalid) return { ok: false, error: `member '${ref}': ${invalid}` };
      } else {
        const err = collectPlaceholderError(c.cron, declaredParams);
        if (err) return { ok: false, error: `member '${ref}' cadence.cron ${err}` };
      }
      if (typeof c.promptTemplate !== "string" || !c.promptTemplate.trim()) {
        return { ok: false, error: `member '${ref}' cadence needs a promptTemplate` };
      }
      if (hasPlaceholder(c.promptTemplate)) {
        const err = collectPlaceholderError(c.promptTemplate, declaredParams);
        if (err) return { ok: false, error: `member '${ref}' cadence.promptTemplate ${err}` };
      }
      // A residual `{{…}}` the runtime cannot expand dies every fire; refuse it
      // at the template gate too (same family as the cron write face). Tool
      // posts' template is JSON arguments (not interpolated) — exempt.
      if (target.kind !== "tool") {
        const bad = unknownPromptPlaceholders(c.promptTemplate);
        if (bad.length) {
          return {
            ok: false,
            error: `member '${ref}' cadence.promptTemplate contains unknown placeholder ${[...new Set(bad)].join(", ")} — only {{provider}}, {{model}}, {{fleetContext}}, {{fleetEdgeContext}} are expanded`,
          };
        }
      }
      // Tool posts (add-tool-posts): the cadence prompt IS the tool's
      // arguments — a JSON object, deterministically (mirror of the live
      // write face's toolCadenceError; kept local for gateway purity).
      if (target.kind === "tool" && !hasPlaceholder(c.promptTemplate)) {
        try {
          const parsed = JSON.parse(c.promptTemplate);
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
        } catch {
          return { ok: false, error: `member '${ref}' is a tool post — its cadence.promptTemplate must be a JSON object (the tool's arguments)` };
        }
      }
    }
    pending.push(m);
  }

  // parentRef edges: must name known refs, must not form a cycle (walk up with
  // a visited guard — same contract as the runtime's post-tree).
  const byRef = new Map(pending.map((m) => [m.ref, m]));
  for (const m of pending) {
    if (m.parentRef === undefined || m.parentRef === null) continue;
    if (typeof m.parentRef !== "string" || !byRef.has(m.parentRef)) {
      return { ok: false, error: `member '${m.ref}' parentRef names no member`, code: "handoff_unknown_parent" };
    }
    let cursor = m.parentRef;
    const walked = new Set();
    while (cursor != null) {
      if (cursor === m.ref || walked.has(cursor)) {
        return {
          ok: false,
          // Name the edge, not just the member: `alpha parentRef 'beta'` is the
          // exact parentRef link that closes the loop (A2 指出是哪条边).
          error: `member '${m.ref}' parentRef '${m.parentRef}' chain forms a cycle`,
          code: "handoff_cycle",
        };
      }
      walked.add(cursor);
      cursor = byRef.get(cursor)?.parentRef ?? null;
    }
  }

  if (requires !== undefined && requires !== null) {
    if (!Array.isArray(requires)) return { ok: false, error: "fleet.requires must be an array" };
    for (const r of requires) {
      if (!r || typeof r.name !== "string" || !r.name.trim()) {
        return { ok: false, error: "each require needs a name" };
      }
    }
  }

  // Display locale overlay (add-pack-locale-tracks D5): `fleet.i18n` carries
  // secondary-language text for the template's DISPLAY fields only — name,
  // member titles, KPI slot labels. Structure (members/cadence/kpiSlots keys/
  // orchestration edges) is untouched, and content-layer text (promptTemplate,
  // persona) may never ride here. Built-in templates keep their nameKey/
  // titleKey/labelKey mechanism — the two channels coexist, never merge.
  if (section.i18n !== undefined) {
    const i18n = section.i18n;
    if (!i18n || typeof i18n !== "object" || Array.isArray(i18n)) {
      return { ok: false, error: "fleet.i18n must be an object mapping locale tags to display-field overrides" };
    }
    const locales = Object.keys(i18n);
    if (locales.length === 0) {
      return { ok: false, error: "fleet.i18n must carry at least one locale block (omit the key instead)" };
    }
    for (const locale of locales) {
      if (!LOCALE_KEY_RE.test(locale)) {
        return { ok: false, error: `fleet.i18n locale '${locale}' must be a lower-case BCP-47 tag` };
      }
      if (locale === "zh" || locale.startsWith("zh-")) {
        return { ok: false, error: `fleet.i18n may not declare '${locale}' — Chinese is the main track` };
      }
      const block = i18n[locale];
      if (!block || typeof block !== "object" || Array.isArray(block)) {
        return { ok: false, error: `fleet.i18n.${locale} must be an object of display-field overrides` };
      }
      for (const key of Object.keys(block)) {
        if (key !== "name" && key !== "members") {
          return { ok: false, error: `fleet.i18n.${locale} has unknown key '${key}' (only name, members)` };
        }
      }
      if (block.name !== undefined && !displayOverride(block.name)) {
        return { ok: false, error: `fleet.i18n.${locale}.name must be a non-empty string of at most ${LOCALE_DISPLAY_CHARS} characters` };
      }
      if (block.members === undefined) continue;
      if (!block.members || typeof block.members !== "object" || Array.isArray(block.members)) {
        return { ok: false, error: `fleet.i18n.${locale}.members must be an object mapping member refs to overrides` };
      }
      for (const [ref, ov] of Object.entries(block.members)) {
        const member = byRef.get(ref);
        if (!member) {
          return { ok: false, error: `fleet.i18n.${locale}.members references '${ref}', which the template does not declare` };
        }
        if (!ov || typeof ov !== "object" || Array.isArray(ov)) {
          return { ok: false, error: `fleet.i18n.${locale}.members['${ref}'] must be an object of { title, kpiSlots }` };
        }
        for (const key of Object.keys(ov)) {
          if (key !== "title" && key !== "kpiSlots") {
            return {
              ok: false,
              error: `fleet.i18n.${locale}.members['${ref}'] has unknown key '${key}' (only title, kpiSlots — cadence/promptTemplate are content and not localizable)`,
            };
          }
        }
        if (ov.title !== undefined && !displayOverride(ov.title)) {
          return { ok: false, error: `fleet.i18n.${locale}.members['${ref}'].title must be a non-empty string of at most ${LOCALE_DISPLAY_CHARS} characters` };
        }
        if (ov.kpiSlots === undefined) continue;
        if (!ov.kpiSlots || typeof ov.kpiSlots !== "object" || Array.isArray(ov.kpiSlots)) {
          return { ok: false, error: `fleet.i18n.${locale}.members['${ref}'].kpiSlots must be an object mapping slot keys to { label }` };
        }
        const slotKeys = new Set((member.kpiSlots ?? []).map((s) => s?.key).filter((k) => typeof k === "string"));
        for (const [slotKey, slotOv] of Object.entries(ov.kpiSlots)) {
          if (!slotKeys.has(slotKey)) {
            return { ok: false, error: `fleet.i18n.${locale}.members['${ref}'].kpiSlots references '${slotKey}', which member '${ref}' does not declare` };
          }
          if (!slotOv || typeof slotOv !== "object" || Array.isArray(slotOv)) {
            return { ok: false, error: `fleet.i18n.${locale}.members['${ref}'].kpiSlots['${slotKey}'] must be an object of { label }` };
          }
          for (const key of Object.keys(slotOv)) {
            if (key !== "label") {
              return { ok: false, error: `fleet.i18n.${locale}.members['${ref}'].kpiSlots['${slotKey}'] has unknown key '${key}' (only label)` };
            }
          }
          if (slotOv.label !== undefined && !displayOverride(slotOv.label)) {
            return { ok: false, error: `fleet.i18n.${locale}.members['${ref}'].kpiSlots['${slotKey}'].label must be a non-empty string of at most ${LOCALE_DISPLAY_CHARS} characters` };
          }
        }
      }
    }
  }

  // Orchestration section (add-mixed-fleet-packs D3): the SAME validator the
  // live write face uses, with the template members projected into the live
  // member vocabulary (ref stands in for the future member id) — one source,
  // the member set swapped. Present-but-null passes trivially (the live face
  // treats null as "explicitly no edges"); ABSENT short-circuits entirely so
  // the section-less parse output stays byte-identical.
  if (section.orchestration !== undefined) {
    // `parentRef` IS the template's parent link (the provisioner maps it to the
    // member's parentId), so project it — the report-edge rule reads parentId.
    const projected = pending.map((m) => ({
      id: m.ref,
      parentId: m.parentRef ?? null,
      targetKind: TARGET_KIND_TO_MEMBER_KIND[m.target.kind],
    }));
    const check = validateOrchestration({ members: projected, orchestration: section.orchestration });
    if (!check.ok) {
      return {
        ok: false,
        error: `fleet.orchestration: ${check.errors[0].error}`,
        errors: check.errors,
      };
    }
  }

  // 团队级共享工作区（land-fleet-workspace-on-run-domain 2.5.1）：与舰队行同
  // 形状 `{root, members?}`。本段是可选声明；形状不符即拒收（不静默丢弃）。
  let workspace = null;
  if (section.workspace !== undefined && section.workspace !== null) {
    workspace = normalizeFleetWorkspace(section.workspace);
    if (workspace === undefined) {
      return {
        ok: false,
        // The normalizer already rejected a SPECIFIC bad shape (blank root,
        // over-limit root/members, non-array members). Keep its reason — the
        // write faces do — so the deployer hears what to fix instead of a
        // generic shape hint that also fits a valid declaration.
        error: `fleet.workspace: ${workspaceError(section.workspace)}`,
        code: "fleet_workspace_invalid",
      };
    }
  }

  // 团队级 senses 校验（7.1）：裸 URL / 缺节奏 / 缺变化判据逐条拒。
  if (section.senses !== undefined) {
    const v = validateOrgans({ charter: "", hands: {}, senses: section.senses });
    const senseErrs = v.errors.filter((e) => e.entry.startsWith("organs.senses"));
    if (senseErrs.length) {
      return {
        ok: false,
        error: `fleet.senses: ${senseErrs[0].error}`,
        code: "fleet_senses_invalid",
        errors: senseErrs,
      };
    }
  }

  // 团队级 RBAC 声明（team-builder us-tb-rbac-by-preference）：只认
  // userPreferences / teamGrants 两个声明段；未知段 fail-closed 并指明
  // 「待 agent-rbac 裁决」，不默认放行。
  let teamRbac = null;
  if (section.rbac !== undefined && section.rbac !== null) {
    if (!isPlainObject(section.rbac)) {
      return { ok: false, error: `fleet.rbac 必须是对象（${TEAM_RBAC_PENDING}）`, code: "team_rbac_unknown_permission" };
    }
    for (const key of Object.keys(section.rbac)) {
      if (key !== "userPreferences" && key !== "teamGrants") {
        return {
          ok: false,
          error: `fleet.rbac 未知字段 '${key}'（只支持 userPreferences / teamGrants，${TEAM_RBAC_PENDING}）`,
          code: "team_rbac_unknown_permission",
        };
      }
    }
    const user = normalizePermissionLayer(section.rbac.userPreferences, "fleet.rbac.userPreferences");
    if (!user.ok) return { ok: false, error: user.error, code: "team_rbac_unknown_permission" };
    const team = normalizePermissionLayer(section.rbac.teamGrants, "fleet.rbac.teamGrants");
    if (!team.ok) return { ok: false, error: team.error, code: "team_rbac_unknown_permission" };
    teamRbac = { userPreferences: user.items, teamGrants: team.items };
  }

  return {
    ok: true,
    template: {
      name: String(display).trim(),
      ...(cover ? { cover: String(cover) } : {}),
      // 参数槽（无声明段 = null, 与无参数旧模板逐字节同形）。
      ...(paramsParsed.params ? { params: paramsParsed.params } : {}),
      members: pending.map((m) => ({
        ref: m.ref,
        title: String(m.title ?? m.titleKey).trim(),
        parentRef: m.parentRef ?? null,
        target: m.target,
        kpiSlots: (m.kpiSlots ?? []).map((s) => ({ ...s, label: String(s.label ?? s.labelKey).trim() })),
        cadence: m.cadence ?? null,
        // Runtime config (enrich-fleet-template-member-config): carried verbatim
        // or null — NEVER a platform default. Null = inherit, exactly as the
        // live write face treats an undeclared dimension.
        model: m.model ?? null,
        fallbackModel: m.fallbackModel ?? null,
        effort: m.effort ?? null,
        contextBudget: m.contextBudget ?? null,
        carrier: m.carrier ?? null,
        inputPolicy: m.inputPolicy ?? null,
        // 并行份数与工作台（fleet-run-concurrency）：未声明即 null，不填默认。
        concurrency: m.concurrency ?? null,
        workbench: m.workbench ?? null,
        // 逐岗记忆机制 + 章程：规范化后带过（未声明 = null，不填默认）。
        // 装台器把整份声明落 fleet_members.memory；guidance 同时进 agent 文档。
        memory: memberMemoryByRef.has(m.ref) ? memberMemoryByRef.get(m.ref) : null,
        // 逐岗 RBAC 声明：只在模板真的声明时出现在输出里（旧模板形状不变）。
        ...(m.rbac !== undefined ? { rbac: m.rbac } : {}),
        // 逐岗知库权限：只在模板真的声明时出现在输出里（旧模板形状不变）。
        ...(memberKnowledgeByRef.has(m.ref) ? { knowledge: memberKnowledgeByRef.get(m.ref) } : {}),
        // 逐岗消息通知机制：只在模板真的声明时出现在输出里（旧模板形状不变）。
        ...(memberNotificationByRef.has(m.ref) ? { notification: memberNotificationByRef.get(m.ref) } : {}),
        // Execution harness (carry-member-harness-in-templates): conditional so
        // absent = byte-identical to pre-change parse output.
        ...(m.harness ? { harness: m.harness } : {}),
        // 成员依赖的来源 pack（us-yz-workspace-export）：只在声明时出现，旧模板
        // 输出形状不变。
        ...(typeof m.packId === "string" && m.packId.trim() ? { packId: m.packId.trim() } : {}),
      })),
      requires: (requires ?? []).map((r) => ({ kind: r.kind ?? "a2a", name: String(r.name).trim(), optional: r.optional === true })),
      // 团队级感官（enrich-fleet-template-member-config 7.1）：一支团队盯哪些具名
      // 读面、多久看一次、什么算变化。**放在 fleet 层而不是成员层**：一支队的
      // 情报源是协作事实（`fleet-intel-gather` 就是团队共用层），写进成员段会
      // 重复 N 份并各自漂移。校验复用 `lib/agent-role.js` 的 validateOrgans，
      // 只取 senses 那一支——同一个口径，不重写一遍。
      ...(section.senses !== undefined ? { senses: section.senses } : {}),
      ...(section.orchestration !== undefined ? { orchestration: section.orchestration } : {}),
      ...(workspace ? { workspace } : {}),
      ...(teamRbac ? { rbac: teamRbac } : {}),
      ...(teamKnowledgeGrants ? { knowledge: { grants: teamKnowledgeGrants } } : {}),
      ...(teamMemoryGrants ? { memory: { grants: teamMemoryGrants } } : {}),
    },
  };
}

// The export whitelist (3.3): the ONLY fields an exported manifest carries.
// Reports, decisions, sessions, owners, credentials never enter this shape.
// The live orchestration section survives verbatim (spec: 导出保留现役编导
// 段) — its edges already speak member ids, and the export's refs ARE those
// ids, so the section re-parses as a template unchanged.
export function exportFleetToTemplate(fleet, members, { plugins = [], sourcePack = null } = {}) {
  // Team plugin declaration (add-fleet-plugin-declaration 4.1): the exported
  // template carries the same `plugins[]` the source pack declared, so a pack is
  // self-describing wherever it travels. Shape only — whether the receiving
  // machine bakes them is the IMPORT face's question, not the exporter's.
  const memberFor = (targetKind) =>
    targetKind === "cluster"
      ? "existing-cluster"
      : targetKind === "a2a"
        ? "existing-a2a"
        : targetKind === "tool" || targetKind === "bot" || targetKind === "auditor"
          ? targetKind
          : "existing-persona";
  // 成员依赖的来源 pack（us-yz-workspace-export）：模板实例化出来的岗位在
  // 实库行上没有自己的 packId，但它们的角色预设出自来源包。用已安装包的模板
  // 段找出哪些 target 是包内预设（pack-preset / auditor），把这些岗位的
  // packId 挂到导出的成员上；否则产出的团队搬到别的 workspace 时无从判断
  // 依赖缺不缺。
  const sourcePackId =
    typeof sourcePack?.packId === "string" && sourcePack.packId.trim() ? sourcePack.packId.trim() : null;
  const packBackedTargetIds = new Set();
  for (const tm of Array.isArray(sourcePack?.manifest?.fleet?.members) ? sourcePack.manifest.fleet.members : []) {
    if (tm?.target?.kind === "pack-preset" && typeof tm.target.presetId === "string") {
      packBackedTargetIds.add(tm.target.presetId);
    }
    if (tm?.target?.kind === "auditor" && typeof tm.target.id === "string") {
      packBackedTargetIds.add(tm.target.id);
    }
  }
  const memberPackId = (m) => {
    if (typeof m.packId === "string" && m.packId.trim()) return m.packId.trim();
    if (sourcePackId && packBackedTargetIds.has(m.targetId)) return sourcePackId;
    return null;
  };
  return {
    fleet: {
      name: fleet.name,
      members: members.map((m) => {
        const packId = memberPackId(m);
        return {
          ref: m.id,
          title: m.title,
          parentRef: members.find((x) => x.id === m.parentId)?.id ?? null,
          target: { kind: memberFor(m.targetKind), id: m.targetId },
          kpiSlots: m.kpiSlots ?? [],
          ...(m.cadence
            ? { cadence: { cron: m.cadence.cron, tz: m.cadence.tz ?? null, promptTemplate: m.cadence.promptTemplate } }
            : {}),
          // harness (carry-member-harness-in-templates): conditional so absent =
          // byte-identical to pre-change export.
          ...(m.harness ? { harness: m.harness } : {}),
          // 成员依赖的来源 pack（us-yz-workspace-export）: conditional so absent =
          // byte-identical to pre-change export; present → import checks install.
          ...(packId ? { packId } : {}),
          // 整体编制导出（us-yz-workspace-export）：岗位调优与协作约束随团队走，
          // 导入后才能成立同构团队（模型/备选模型/effort/上下文预算/载体/输入
          // 策略/并行份数/工作台）。条件写入：未设过的岗位旧导出形状不变。
          ...(m.model ? { model: m.model } : {}),
          ...(m.fallbackModel ? { fallbackModel: m.fallbackModel } : {}),
          ...(m.effort ? { effort: m.effort } : {}),
          ...(Number.isFinite(m.contextBudget) ? { contextBudget: m.contextBudget } : {}),
          ...(m.carrier ? { carrier: m.carrier } : {}),
          ...(m.inputPolicy ? { inputPolicy: m.inputPolicy } : {}),
          ...(Number.isFinite(m.concurrency) ? { concurrency: m.concurrency } : {}),
          ...(m.workbench ? { workbench: m.workbench } : {}),
          // 逐岗知库权限（us-tb-member-knowledge-role）：conditional so absent =
          // byte-identical to pre-change export; present → round-trips verbatim.
          ...(m.knowledge ? { knowledge: m.knowledge } : {}),
          // 逐岗记忆机制 + 章程（us-tb-member-memory-choice）：present → round-trips.
          ...(m.memory ? { memory: m.memory } : {}),
          // 逐岗消息通知机制（us-tb-member-notify-choice）：present → round-trips.
          ...(m.notification ? { notification: m.notification } : {}),
        };
      }),
      requires: [],
      // Declaration travels with the template (4.1). Absent ⇒ byte-identical to
      // the pre-change export.
      ...(Array.isArray(plugins) && plugins.length > 0
        ? { plugins: plugins.map((p) => (p?.version ? { id: p.id, version: p.version } : { id: p.id })) }
        : {}),
      ...(fleet.orchestration ? { orchestration: fleet.orchestration } : {}),
      // Fleet-level shared disk round-trips (land-fleet-workspace-on-run-domain).
      ...(fleet.workspace ? { workspace: fleet.workspace } : {}),
      // 团队级知库授权（us-tb-member-knowledge-role）：随舰队行 round-trip，
      // 保证导出的模板能重新通过「岗位声明不得超出团队授权」的校验。
      ...(Array.isArray(fleet.knowledgeGrants) && fleet.knowledgeGrants.length
        ? { knowledge: { grants: fleet.knowledgeGrants } }
        : {}),
      // 团队级记忆授权（us-tb-member-memory-choice）：随舰队行 round-trip，
      // 保证导出的模板能重新通过「岗位记忆机制不得超出团队授权」的校验。
      ...(fleet.memoryGrants ? { memory: { grants: fleet.memoryGrants } } : {}),
    },
  };
}

// ── 团队导出产物的导入依赖预检（us-yz-workspace-export A2）─────────────────
//
// 逐项核对成员声明的外部依赖在目标环境是否齐备：
//   · pack —— member.packId（来源包的预设角色）或 target.kind=pack-preset
//     的 target.packId：目标机必须已安装该 pack，否则整单拒收；
//   · model / fallbackModel —— 目标机已知模型名册（modelRoster 数组）里必须
//     有该模型；modelRoster 为 null 表示名册不可知（旧 runner 无心跳字段），
//     与 agent-serving 的 modelChoiceError 同一口径放宽，不误杀；空数组 =
//     已知为空的名册，所有声明模型都会被点名。
//
// 返回 { ok, missing }，missing 逐项带 kind + 依赖标识 + 引用它的成员 ref，
// 多个缺失一次列全（不挤牙膏），调用方据此拒收整个导入且不落任何一行。
export function checkFleetTemplateDependencies(template, { getInstalledPack = null, modelRoster = null } = {}) {
  const packRefs = new Map();
  const modelRefs = new Map();
  const addRef = (map, key, ref) => {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(ref);
  };
  for (const m of Array.isArray(template?.members) ? template.members : []) {
    const ref = typeof m?.ref === "string" ? m.ref : "?";
    const packId =
      m?.target?.kind === "pack-preset"
        ? m.target.packId
        : typeof m?.packId === "string" && m.packId.trim()
          ? m.packId.trim()
          : null;
    if (packId) addRef(packRefs, String(packId), ref);
    for (const key of ["model", "fallbackModel"]) {
      const model = m?.[key];
      if (typeof model === "string" && model.trim()) addRef(modelRefs, model.trim(), ref);
    }
  }
  const missing = [];
  if (typeof getInstalledPack === "function") {
    for (const [packId, refs] of packRefs) {
      let installed = null;
      try {
        installed = getInstalledPack(packId);
      } catch {
        installed = null;
      }
      if (!installed) {
        missing.push({
          kind: "pack",
          packId,
          refs: [...refs],
          error: `pack '${packId}' is not installed in the target workspace`,
        });
      }
    }
  }
  if (Array.isArray(modelRoster)) {
    for (const [model, refs] of modelRefs) {
      if (!modelRoster.includes(model)) {
        missing.push({
          kind: "model",
          model,
          refs: [...refs],
          error: `model '${model}' is not available in the target workspace (available: ${modelRoster.join(", ") || "none"})`,
        });
      }
    }
  }
  return { ok: missing.length === 0, missing };
}

// Promotion draft (fix-fleet-promotion-forks-running-state): the Studio draft
// forks the RUNNING instance — member rows + fleet orchestration — never the
// installed pack's template manifest. That is what keeps the owner's tuned
// model/cadence/kpiSlots/workbench and the instantiated param values, and why
// no `{{param}}` placeholder can leak back into the draft. Skills/mcpServers
// are the pack segments actually mounted (absent when the pack was uninstalled,
// in which case the running member rows still carry the team).
export function buildPromotionContent({
  fleet,
  members = [],
  installedManifest = null,
  installedVersion = null,
  promotedBy = null,
} = {}) {
  const exported = exportFleetToTemplate(fleet, members);
  return {
    kind: "team",
    boundary: { name: `${fleet.name}（晋升稿）`, oneLine: installedManifest?.description ?? "", outOfScope: "" },
    dataSources: [],
    fleet: exported.fleet,
    // agents carry the per-post running config verbatim (title/kind/model/
    // fallbackModel/effort/cadence/kpiSlots/workbench ...).
    agents: members.map((m) => ({
      id: m.id,
      name: m.title,
      kind: m.targetKind ?? null,
      model: m.model ?? null,
      fallbackModel: m.fallbackModel ?? null,
      effort: m.effort ?? null,
      contextBudget: m.contextBudget ?? null,
      kpiSlots: m.kpiSlots ?? [],
      cadence: m.cadence ?? null,
      harness: m.harness ?? null,
      workbench: m.workbench ?? null,
      inputPolicy: m.inputPolicy ?? null,
    })),
    mcpServers: Array.isArray(installedManifest?.mcpServers) ? installedManifest.mcpServers : [],
    skills: Array.isArray(installedManifest?.skills) ? installedManifest.skills : [],
    monitoring: {},
    acceptance: [],
    board: {},
    // Provenance rides the document (spec: provenance 如实记录来源实例与时间).
    _promotion: {
      sourceFleetId: fleet.id,
      sourceFleetName: fleet.name,
      sourcePackId: fleet?.sourceTemplate?.packId ?? null,
      sourcePackVersion: installedVersion,
      promotedBy,
      promotedAt: new Date().toISOString(),
      forkScope: "preset/config/skills",
      excluded: ["记忆", "会话历史"],
    },
  };
}
