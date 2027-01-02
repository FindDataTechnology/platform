// ── facet governance: Action Governance CLI (action-governance/1) ─────────────
//
//   facet governance modes [--dir <dir>]
//   facet governance show <id> [--dir <dir>]
//   facet governance actions [--dir <dir>]
//   facet governance validate [--dir <dir>] [--file <file>]
//   facet governance decide --action <a> --resource <r> [--ability <a>] [--effect read|reversible|irreversible]
//        [--modes m1,m2] [--params <json> | --params-file <file>] [--checks <json>]
//        [--subject <principal>] [--rbac allow|deny] [--approval-id <id[,id]>]
//        [--workspace <w>] [--project <p>] [--service <s>] [--dir <dir>] [--url <pg-url>]
//   facet governance request-approval --action <a> --resource <r> [--ability <a>] [--effect ...]
//        [--modes m1,m2] [--params ...] [--checks ...] [--subject <p>] [--rbac allow|deny]
//        [--actor <requester>] [--owner <owner>] [--title <t>] [--summary <s>] [--item-id <id>]
//   facet governance consume-approval --id <itemId> --receipt <receipt> [--actor <id>]
//
// Output is one JSON object per line. Approval items live in the shared attention
// queue (`action_approval`) and are decided via `facet attention approve/reject`.

import fs from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { createCollabAttentionStore } from "../../lib/collab-attention-store.js";
import {
  ActionGovernanceError,
  GOVERNANCE_BINDINGS_SCHEMA,
  GOVERNANCE_EFFECTS,
  GOVERNANCE_MODE_SCHEMA,
  ACTION_DESCRIPTOR_SCHEMA,
  BUILTIN_GOVERNANCE_MODES,
  evaluateActionGovernance,
  validateActionDescriptor,
  validateGovernanceBindings,
  validateGovernanceMode,
} from "../../lib/action-governance.js";
import {
  findActionDescriptor,
  findGovernanceMode,
  loadGovernanceConfig,
  resolveGovernanceModes,
} from "../../lib/action-governance-config.js";
import {
  consumeActionApproval,
  createActionApprovalItem,
  loadActionApproval,
} from "../../lib/action-governance-approval.js";

export const GOVERNANCE_USAGE = [
  "usage: facet governance <modes|show|actions|validate|decide|request-approval|consume-approval> [options]",
  "",
  "  modes [--dir <dir>]",
  "  show <id> [--dir <dir>]",
  "  actions [--dir <dir>]",
  "  validate [--dir <dir>] [--file <file>]",
  "  decide --action <a> --resource <r> [--ability <a>] [--effect read|reversible|irreversible]",
  "         [--modes m1,m2] [--params <json>|--params-file <file>] [--checks <json>]",
  "         [--subject <p>] [--rbac allow|deny] [--approval-id <id[,id]>]",
  "         [--workspace <w>] [--project <p>] [--service <s>] [--dir <dir>] [--url <pg-url>]",
  "  request-approval --action <a> --resource <r> [--ability <a>] [--effect read|reversible|irreversible]",
  "         [--modes m1,m2] [--params <json>|--params-file <file>] [--checks <json>] [--rbac allow|deny]",
  "         [--actor <requester>] [--owner <owner>] [--title <t>] [--summary <s>] [--item-id <id>]",
  "  consume-approval --id <itemId> --receipt <receipt> [--actor <id>] [--url <pg-url>]",
  "",
  "built-in modes: " + BUILTIN_GOVERNANCE_MODES.map((m) => m.id).join(", "),
  "effects: " + GOVERNANCE_EFFECTS.join("/"),
].join("\n");

const BOOLEAN_FLAGS = new Set(["help", "json"]);

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (typeof token !== "string") continue;
    if (token === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
      if (BOOLEAN_FLAGS.has(name)) {
        flags[name] = eq >= 0 ? token.slice(eq + 1) !== "false" : true;
        continue;
      }
      let value;
      if (eq >= 0) value = token.slice(eq + 1);
      else if (i + 1 < argv.length) {
        value = argv[i + 1];
        i += 1;
      } else {
        throw Object.assign(new Error(`--${name} 需要一个值`), { code: "USAGE" });
      }
      flags[name] = value;
    } else {
      positional.push(token);
    }
  }
  return { flags, positional };
}

function formatError(err) {
  return {
    ok: false,
    error: {
      code: err?.code ?? "GOVERNANCE_FAILED",
      message: String(err?.message ?? err),
      ...(err?.details ? { details: err.details } : {}),
    },
  };
}

function usageError(message) {
  return Object.assign(new Error(message), { code: "USAGE" });
}

function readJsonishFile(file) {
  const text = fs.readFileSync(path.resolve(file), "utf8");
  if (/\.ya?ml$/i.test(file)) return parseYaml(text);
  return JSON.parse(text);
}

function parseParams(flags) {
  if (flags.params !== undefined && flags["params-file"] !== undefined) {
    throw usageError("--params 与 --params-file 只能给一个");
  }
  if (flags["params-file"] !== undefined) return readJsonishFile(flags["params-file"]);
  if (flags.params !== undefined) {
    try {
      return JSON.parse(flags.params);
    } catch (err) {
      throw usageError(`--params 不是合法 JSON：${err?.message ?? err}`);
    }
  }
  return null;
}

function parseChecks(flags) {
  if (flags.checks === undefined) return {};
  let parsed;
  try {
    parsed = JSON.parse(flags.checks);
  } catch (err) {
    throw usageError(`--checks 不是合法 JSON：${err?.message ?? err}`);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw usageError("--checks 必须是 JSON 对象");
  return parsed;
}

function parseRbac(flags) {
  if (flags.rbac === undefined) return undefined;
  const raw = String(flags.rbac).trim().toLowerCase();
  if (["allow", "true", "yes", "1"].includes(raw)) return true;
  if (["deny", "false", "no", "0"].includes(raw)) return false;
  throw usageError("--rbac 只接受 allow 或 deny");
}

function csv(value) {
  if (value === undefined || value === null) return [];
  return String(value).split(",").map((v) => v.trim()).filter(Boolean);
}

function buildRequest(flags, config) {
  const action = String(flags.action ?? "").trim();
  const resource = String(flags.resource ?? "").trim();
  if (!action) throw usageError("--action 必填");
  if (!resource) throw usageError("--resource 必填");
  const descriptor = findActionDescriptor(config, action);
  const ability = flags.ability === undefined ? descriptor?.ability ?? null : String(flags.ability).trim();
  const effect = flags.effect === undefined ? descriptor?.effect ?? "reversible" : String(flags.effect).trim();
  if (!GOVERNANCE_EFFECTS.includes(effect)) throw usageError(`--effect 必须是 ${GOVERNANCE_EFFECTS.join("/")}`);
  return {
    action,
    ability: ability || null,
    resource,
    effect,
    params: parseParams(flags),
    subject: flags.subject === undefined ? null : String(flags.subject),
    checks: parseChecks(flags),
  };
}

function contextFor(flags, request) {
  return {
    workspace: flags.workspace ?? null,
    project: flags.project ?? null,
    service: flags.service ?? null,
    ability: request.ability ?? null,
    action: request.action,
    effect: request.effect,
    resource: request.resource,
    subject: request.subject ?? null,
  };
}

async function ensureStore(deps, flags, env) {
  if (deps.store) return { store: deps.store, close: async () => {} };
  const store = createCollabAttentionStore({ url: flags.url ?? null, env });
  return { store, close: async () => { try { await store.close?.(); } catch { /* ignore */ } } };
}

async function loadApprovals(store, flags) {
  const ids = [...csv(flags["approval-id"]), ...csv(flags["approval-ids"])];
  if (!ids.length) return [];
  const out = [];
  for (const id of ids) {
    const loaded = await loadActionApproval({ store, itemId: id });
    if (loaded.approval) out.push(loaded.approval);
    else out.push({ id, status: "approval_not_found" });
  }
  return out;
}

function validateStandaloneFile(file) {
  const parsed = readJsonishFile(file);
  const errors = [];
  const checkOne = (doc, index = null) => {
    const pathPrefix = index === null ? "" : `[${index}]`;
    if (!doc || typeof doc !== "object") { errors.push({ file, path: pathPrefix, message: "必须是对象" }); return; }
    const schema = doc.schema;
    if (schema === GOVERNANCE_MODE_SCHEMA) {
      const res = validateGovernanceMode(doc);
      for (const e of res.errors) errors.push({ file, path: `${pathPrefix}${e.path ? `.${e.path}` : ""}`, message: e.message });
    } else if (schema === GOVERNANCE_BINDINGS_SCHEMA || (Array.isArray(doc.bindings) && !schema)) {
      const res = validateGovernanceBindings({ schema: GOVERNANCE_BINDINGS_SCHEMA, ...doc });
      for (const e of res.errors) errors.push({ file, path: `${pathPrefix}${e.path ? `.${e.path}` : ""}`, message: e.message });
    } else if (schema === ACTION_DESCRIPTOR_SCHEMA) {
      const res = validateActionDescriptor(doc);
      for (const e of res.errors) errors.push({ file, path: `${pathPrefix}${e.path ? `.${e.path}` : ""}`, message: e.message });
    } else if (Array.isArray(doc.modes) || Array.isArray(doc.bindings) || Array.isArray(doc.actions)) {
      for (const key of ["modes", "bindings", "actions"]) {
        if (!Array.isArray(doc[key])) continue;
        doc[key].forEach((entry, i) => { checkOne(entry, `${key}[${i}]`); });
      }
      return;
    } else {
      errors.push({ file, path: pathPrefix, message: "无法识别 schema（需 governance-mode/1、governance-bindings/1 或 action-descriptor/1）" });
    }
  };
  if (Array.isArray(parsed)) parsed.forEach((doc, i) => { checkOne(doc, i); });
  else checkOne(parsed);
  return { file, ok: errors.length === 0, errors };
}

export async function governanceMain(argv = [], deps = {}) {
  const log = deps.log ?? ((line) => console.log(line));
  const logError = deps.error ?? ((line) => console.error(line));
  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    logError(JSON.stringify(formatError(err)));
    return 2;
  }
  const { flags, positional } = parsed;
  if (flags.help || positional.length === 0) {
    log(GOVERNANCE_USAGE);
    return flags.help ? 0 : 2;
  }
  const cmd = positional[0];
  const allowed = new Set(["modes", "show", "actions", "validate", "decide", "request-approval", "consume-approval"]);
  if (!allowed.has(cmd)) {
    logError(JSON.stringify(formatError(usageError(`未知子命令：${cmd}`))));
    return 2;
  }
  const env = process.env;
  const now = deps.now !== undefined ? Number(deps.now) : Date.now();
  let storeHandle = null;

  try {
    if (cmd === "modes") {
      const config = loadGovernanceConfig({ dir: flags.dir ?? null, env });
      const builtinIds = new Set(BUILTIN_GOVERNANCE_MODES.map((m) => m.id));
      log(JSON.stringify({
        ok: config.ok,
        schema: "facet-governance-modes/1",
        dir: config.dir,
        count: config.modes.length,
        modes: config.modes.map((mode) => ({
          id: mode.id,
          version: mode.version,
          title: mode.title,
          description: mode.description,
          aliases: mode.aliases ?? [],
          builtin: builtinIds.has(mode.id),
          ruleCount: mode.rules.length,
        })),
        errors: config.errors,
      }));
      return config.ok ? 0 : 1;
    }

    if (cmd === "show") {
      const id = flags.id ?? positional[1];
      if (!id) throw usageError("show 需要模式 id");
      const config = loadGovernanceConfig({ dir: flags.dir ?? null, env });
      log(JSON.stringify({ ok: true, schema: "facet-governance-mode/1", mode: findGovernanceMode(config, id), errors: config.errors }));
      return 0;
    }

    if (cmd === "actions") {
      const config = loadGovernanceConfig({ dir: flags.dir ?? null, env });
      log(JSON.stringify({ ok: config.ok, schema: "facet-governance-actions/1", dir: config.dir, count: config.actions.length, actions: config.actions, errors: config.errors }));
      return config.ok ? 0 : 1;
    }

    if (cmd === "validate") {
      if (flags.file) {
        const res = validateStandaloneFile(flags.file);
        log(JSON.stringify({ ok: res.ok, schema: "facet-governance-validate/1", ...res }));
        return res.ok ? 0 : 1;
      }
      const config = loadGovernanceConfig({ dir: flags.dir ?? null, env });
      log(JSON.stringify({ ok: config.ok, schema: "facet-governance-validate/1", dir: config.dir, modeCount: config.modes.length, bindingCount: config.bindings.length, actionCount: config.actions.length, errors: config.errors }));
      return config.ok ? 0 : 1;
    }

    if (cmd === "decide" || cmd === "request-approval") {
      const config = loadGovernanceConfig({ dir: flags.dir ?? null, env });
      if (!config.ok) {
        throw new ActionGovernanceError("GOVERNANCE_CONFIG_INVALID", "governance 配置有错误，拒绝评估", config.errors);
      }
      const request = buildRequest(flags, config);
      const modeIds = csv(flags.modes ?? flags.mode);
      const resolved = resolveGovernanceModes({ config, modeIds, context: contextFor(flags, request) });
      const rbac = parseRbac(flags);
      let approvals = [];
      if (cmd === "decide" && (flags["approval-id"] || flags["approval-ids"])) {
        storeHandle = await ensureStore(deps, flags, env);
        approvals = await loadApprovals(storeHandle.store, flags);
      }
      const decision = evaluateActionGovernance({
        ...request,
        rbac,
        modes: resolved.modes,
        approvals,
        checks: request.checks,
        now,
      });

      if (cmd === "decide") {
        log(JSON.stringify({ ok: true, ...decision, bindingIds: resolved.bindingIds, configDir: config.dir }));
        return 0;
      }

      // request-approval: only creates a queue item when the decision needs a human.
      if (decision.decision === "require_checks") {
        throw new ActionGovernanceError("GOVERNANCE_CHECKS_REQUIRED", "当前决策需要先通过检查，再请求审批", { missingChecks: decision.missingChecks, requirements: decision.requirements });
      }
      if (decision.decision !== "require_approval") {
        throw new ActionGovernanceError("GOVERNANCE_APPROVAL_NOT_REQUIRED", `当前决策是 ${decision.decision}，不需要人工审批`, { decision });
      }
      storeHandle = storeHandle ?? await ensureStore(deps, flags, env);
      const requester = flags.actor ?? flags.subject ?? "owner@local";
      const res = await createActionApprovalItem({
        store: storeHandle.store,
        decision,
        request,
        requester,
        owner: flags.owner ?? "owner@local",
        title: flags.title ?? null,
        summary: flags.summary ?? null,
        itemId: flags["item-id"] ?? null,
        now,
      });
      log(JSON.stringify({
        ok: true,
        schema: "facet-governance-approval/1",
        created: res.created,
        item: res.item,
        decision,
        next: `facet attention approve --id ${res.item.itemId} --actor user:<批准人>`,
      }));
      return 0;
    }

    if (cmd === "consume-approval") {
      const id = flags.id ?? positional[1];
      if (!id) throw usageError("consume-approval 需要 --id");
      const receipt = flags.receipt;
      if (!receipt) throw usageError("consume-approval 需要 --receipt（执行回执 id）");
      storeHandle = await ensureStore(deps, flags, env);
      const res = await consumeActionApproval({
        store: storeHandle.store,
        itemId: id,
        receipt: String(receipt),
        actor: flags.actor ?? null,
        now,
      });
      log(JSON.stringify({ ok: true, schema: "facet-governance-approval-consume/1", itemId: res.item.itemId, consumedAt: res.consumedAt, metadata: res.item.metadata }));
      return 0;
    }

    return 2;
  } catch (err) {
    logError(JSON.stringify(formatError(err)));
    return err?.code === "USAGE" || err?.code === "GOVERNANCE_INVALID" ? 2 : 1;
  } finally {
    try { await storeHandle?.close?.(); } catch { /* ignore */ }
  }
}
