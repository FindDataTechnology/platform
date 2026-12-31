// Tide development-mode method layer.
//
// A mode manifest (`modes/<id>/mode.json`, schema tide-development-mode/1)
// may carry an optional `method` block. Planning/execution stays in the mode
// manifest; `method` declares the engineering philosophy that gives the
// stages meaning: ordered stages, gates, roles, and how pinned documents map
// onto stages.
//
// This layer is declarative and prompt-facing. It does not add a second
// scheduler: the sprint kernel still owns queues, worktrees, ACP sessions,
// integration, landing, and the board/API. Template rendering/materialization
// stays in the external object-template engine; FACET only pins the reference
// and carries the declaration through modeSnapshot/digest.

import { GATE_CHECKS } from "./development-gates.js";
import { normalizeBindings, summarizeBindings } from "./development-bindings.js";
import { applyStageOverride } from "./development-stage-overrides.js";

export const METHOD_STAGE_RE = /^[a-z][a-z0-9-]{0,31}$/;
const METHOD_ID_RE = /^[a-z][a-z0-9-]{0,63}$/;
const GATE_ID_RE = /^[a-z][a-z0-9-]{0,63}$/;
const ROLE_ID_RE = /^[a-z][a-z0-9-]{0,63}$/;
const GATE_TYPES = new Set(["auto", "manual", "judge"]);
const STAGE_EXECUTION_MODES = new Set(["single", "serial"]);
const MAX_STAGES = 16;
const MAX_GATES = 32;
const MAX_ROLES = 16;
const MAX_CRITERIA = 16;
const MAX_PRACTICES = 12;
const MAX_TEXT = 2000;
const MAX_STAGE_METHOD = 64;
const MAX_RUBRIC = 4000;
const MAX_JUDGE_TIMEOUT_MS = 3_600_000;
const JUDGE_CONFIG_KEYS = new Set(["command", "harness", "rubric", "timeoutMs", "auto"]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function text(value) {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeStringList(raw, prefix, errors, { maxItems = MAX_CRITERIA, maxLen = 500 } = {}) {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    errors.push(`${prefix} must be an array of strings when provided`);
    return [];
  }
  if (raw.length > maxItems) errors.push(`${prefix} must contain at most ${maxItems} entries`);
  const out = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (typeof item !== "string" || !item.trim()) {
      errors.push(`${prefix}[${i}] must be a non-empty string`);
      continue;
    }
    const value = item.trim();
    if (value.length > maxLen) {
      errors.push(`${prefix}[${i}] is too long (${value.length} > ${maxLen} chars)`);
      continue;
    }
    out.push(value);
  }
  return out;
}

/**
 * Validate/normalize the optional `method` block of a mode manifest.
 * `documents` is the already-normalized top-level documents array; when a
 * method declares stages, every document stage must name one of them.
 */
export function normalizeMethod(raw, { errors = [], documents = [] } = {}) {
  if (raw === undefined) return null;
  if (!isPlainObject(raw)) {
    errors.push("method must be an object when provided");
    return null;
  }

  const id = text(raw.id);
  if (!METHOD_ID_RE.test(id)) errors.push("method.id must match /^[a-z][a-z0-9-]{0,63}$/");
  const name = text(raw.name);
  if (!name) errors.push("method.name must be a non-empty string");
  const description = text(raw.description);
  if (description.length > MAX_TEXT) errors.push(`method.description is too long (${description.length} > ${MAX_TEXT} chars)`);
  let stageExecution = null;
  if (raw.stageExecution !== undefined) {
    const value = text(raw.stageExecution);
    if (!STAGE_EXECUTION_MODES.has(value)) errors.push(`method.stageExecution must be one of ${[...STAGE_EXECUTION_MODES].join(", ")}`);
    else stageExecution = value;
  }

  const rawStages = raw.stages;
  const stages = [];
  const stageIds = new Set();
  if (!Array.isArray(rawStages) || rawStages.length === 0) {
    errors.push("method.stages must contain at least one stage");
  } else {
    if (rawStages.length > MAX_STAGES) errors.push(`method.stages must contain at most ${MAX_STAGES} entries`);
    for (let i = 0; i < rawStages.length; i += 1) {
      const item = rawStages[i];
      const prefix = `method.stages[${i}]`;
      if (!isPlainObject(item)) {
        errors.push(`${prefix} must be an object`);
        continue;
      }
      const stageId = text(item.id);
      if (!METHOD_STAGE_RE.test(stageId)) errors.push(`${prefix}.id must match ${METHOD_STAGE_RE}`);
      if (stageId) {
        if (stageIds.has(stageId)) errors.push(`${prefix}.id duplicates another stage: ${stageId}`);
        stageIds.add(stageId);
      }
      const title = text(item.title);
      if (!title) errors.push(`${prefix}.title must be a non-empty string`);
      const intent = text(item.intent);
      if (!intent) errors.push(`${prefix}.intent must be a non-empty string`);
      else if (intent.length > MAX_TEXT) errors.push(`${prefix}.intent is too long (${intent.length} > ${MAX_TEXT} chars)`);
      const exitCriteria = normalizeStringList(item.exitCriteria, `${prefix}.exitCriteria`, errors);
      if (item.method !== undefined && typeof item.method !== "string") errors.push(`${prefix}.method must be a string when provided`);
      const stageMethod = text(item.method);
      if (stageMethod.length > MAX_STAGE_METHOD) errors.push(`${prefix}.method is too long (${stageMethod.length} > ${MAX_STAGE_METHOD} chars)`);
      const practices = normalizeStringList(item.practices, `${prefix}.practices`, errors, { maxItems: MAX_PRACTICES, maxLen: 300 });
      const stageRole = item.role === undefined ? "" : text(item.role);
      if (item.role !== undefined && (typeof item.role !== "string" || !ROLE_ID_RE.test(stageRole))) {
        errors.push(`${prefix}.role must match ${ROLE_ID_RE}`);
      }
      stages.push({
        id: stageId,
        title,
        intent,
        exitCriteria,
        ...(stageMethod ? { method: stageMethod } : {}),
        ...(practices.length ? { practices } : {}),
        ...(stageRole ? { role: stageRole } : {}),
      });
    }
  }

  const gates = [];
  if (raw.gates !== undefined) {
    if (!Array.isArray(raw.gates)) {
      errors.push("method.gates must be an array when provided");
    } else {
      if (raw.gates.length > MAX_GATES) errors.push(`method.gates must contain at most ${MAX_GATES} entries`);
      const gateIds = new Set();
      for (let i = 0; i < raw.gates.length; i += 1) {
        const item = raw.gates[i];
        const prefix = `method.gates[${i}]`;
        if (!isPlainObject(item)) {
          errors.push(`${prefix} must be an object`);
          continue;
        }
        const gateId = text(item.id);
        if (!GATE_ID_RE.test(gateId)) errors.push(`${prefix}.id must match ${GATE_ID_RE}`);
        if (gateId) {
          if (gateIds.has(gateId)) errors.push(`${prefix}.id duplicates another gate: ${gateId}`);
          gateIds.add(gateId);
        }
        const stage = text(item.stage);
        if (!METHOD_STAGE_RE.test(stage)) errors.push(`${prefix}.stage must match ${METHOD_STAGE_RE}`);
        else if (stageIds.size && !stageIds.has(stage)) errors.push(`${prefix}.stage references unknown method stage: ${stage}`);
        const title = text(item.title);
        if (!title) errors.push(`${prefix}.title must be a non-empty string`);
        const type = text(item.type);
        if (!GATE_TYPES.has(type)) errors.push(`${prefix}.type must be one of ${[...GATE_TYPES].join(", ")}`);
        if (typeof item.required !== "boolean") errors.push(`${prefix}.required must be a boolean`);
        const gateDescription = text(item.description);
        if (gateDescription.length > MAX_TEXT) errors.push(`${prefix}.description is too long (${gateDescription.length} > ${MAX_TEXT} chars)`);
        let check = null;
        if (item.check !== undefined) {
          check = text(item.check);
          if (type !== "auto") errors.push(`${prefix}.check is only allowed for auto gates`);
          else if (!GATE_CHECKS.includes(check)) errors.push(`${prefix}.check must be one of ${GATE_CHECKS.join(", ")}`);
        }
        let command = null;
        if (item.command !== undefined) {
          command = text(item.command);
          if (!command) errors.push(`${prefix}.command must be a non-empty string when provided`);
          else if (command.length > 1000) errors.push(`${prefix}.command is too long (${command.length} > 1000 chars)`);
          if (type !== "auto") errors.push(`${prefix}.command is only allowed for auto gates`);
        }
        let judge = null;
        if (item.judge !== undefined) {
          if (type !== "judge") {
            errors.push(`${prefix}.judge is only allowed for judge gates`);
          } else if (!isPlainObject(item.judge)) {
            errors.push(`${prefix}.judge must be an object when provided`);
          } else {
            for (const key of Object.keys(item.judge)) {
              if (!JUDGE_CONFIG_KEYS.has(key)) errors.push(`${prefix}.judge.${key} is not supported`);
            }
            const judgeCommand = item.judge.command === undefined ? "" : text(item.judge.command);
            if (item.judge.command !== undefined && !judgeCommand) errors.push(`${prefix}.judge.command must be a non-empty string when provided`);
            else if (judgeCommand.length > 1000) errors.push(`${prefix}.judge.command is too long (${judgeCommand.length} > 1000 chars)`);
            const harness = item.judge.harness === undefined ? "" : text(item.judge.harness);
            if (item.judge.harness !== undefined && !harness) errors.push(`${prefix}.judge.harness must be a non-empty string when provided`);
            else if (harness.length > 64) errors.push(`${prefix}.judge.harness is too long (${harness.length} > 64 chars)`);
            const rubric = item.judge.rubric === undefined ? "" : text(item.judge.rubric);
            if (item.judge.rubric !== undefined && typeof item.judge.rubric !== "string") errors.push(`${prefix}.judge.rubric must be a string when provided`);
            else if (rubric.length > MAX_RUBRIC) errors.push(`${prefix}.judge.rubric is too long (${rubric.length} > ${MAX_RUBRIC} chars)`);
            if (item.judge.auto !== undefined && typeof item.judge.auto !== "boolean") {
              errors.push(`${prefix}.judge.auto must be a boolean when provided`);
            }
            let timeoutMs = null;
            if (item.judge.timeoutMs !== undefined) {
              const rawTimeout = Number(item.judge.timeoutMs);
              if (!Number.isInteger(rawTimeout) || rawTimeout < 1000 || rawTimeout > MAX_JUDGE_TIMEOUT_MS) {
                errors.push(`${prefix}.judge.timeoutMs must be an integer between 1000 and ${MAX_JUDGE_TIMEOUT_MS}`);
              } else {
                timeoutMs = rawTimeout;
              }
            }
            if (!judgeCommand && !harness) errors.push(`${prefix}.judge must provide command or harness when configured`);
            if (judgeCommand && harness) errors.push(`${prefix}.judge.command and judge.harness are mutually exclusive`);
            if (judgeCommand || harness) {
              judge = {
                ...(judgeCommand ? { command: judgeCommand } : {}),
                ...(harness ? { harness } : {}),
                ...(rubric ? { rubric } : {}),
                ...(timeoutMs ? { timeoutMs } : {}),
                ...(item.judge.auto === true ? { auto: true } : {}),
              };
            }
          }
        }
        gates.push({
          id: gateId,
          stage,
          title,
          type,
          required: Boolean(item.required),
          ...(gateDescription ? { description: gateDescription } : {}),
          ...(check ? { check } : {}),
          ...(command ? { command } : {}),
          ...(judge ? { judge } : {}),
        });
      }
    }
  }

  const roles = [];
  const roleIds = new Set();
  if (raw.roles !== undefined) {
    if (!Array.isArray(raw.roles)) {
      errors.push("method.roles must be an array when provided");
    } else {
      if (raw.roles.length > MAX_ROLES) errors.push(`method.roles must contain at most ${MAX_ROLES} entries`);
      for (let i = 0; i < raw.roles.length; i += 1) {
        const item = raw.roles[i];
        const prefix = `method.roles[${i}]`;
        if (!isPlainObject(item)) {
          errors.push(`${prefix} must be an object`);
          continue;
        }
        const roleId = text(item.id);
        if (!ROLE_ID_RE.test(roleId)) errors.push(`${prefix}.id must match ${ROLE_ID_RE}`);
        if (roleId) {
          if (roleIds.has(roleId)) errors.push(`${prefix}.id duplicates another role: ${roleId}`);
          roleIds.add(roleId);
        }
        const title = text(item.title);
        if (!title) errors.push(`${prefix}.title must be a non-empty string`);
        const responsibility = text(item.responsibility);
        if (!responsibility) errors.push(`${prefix}.responsibility must be a non-empty string`);
        else if (responsibility.length > MAX_TEXT) errors.push(`${prefix}.responsibility is too long (${responsibility.length} > ${MAX_TEXT} chars)`);
        roles.push({ id: roleId, title, responsibility });
      }
    }
  }
  for (let i = 0; i < stages.length; i += 1) {
    const stageRole = stages[i].role;
    if (stageRole && ROLE_ID_RE.test(stageRole) && !roleIds.has(stageRole)) {
      errors.push(`method.stages[${i}].role references unknown role: ${stageRole}`);
    }
  }

  for (let i = 0; i < documents.length; i += 1) {
    const doc = documents[i];
    if (!doc?.stage) continue;
    if (stageIds.size && !stageIds.has(doc.stage)) {
      errors.push(`documents[${i}].stage references unknown method stage: ${doc.stage}`);
    }
  }

  const bindings = normalizeBindings(raw.bindings, { errors });
  const roleEndpointIds = bindings?.a2a?.roleEndpoints ? Object.keys(bindings.a2a.roleEndpoints) : [];
  for (const roleId of roleEndpointIds) {
    if (!roleIds.has(roleId)) errors.push(`method.bindings.a2a.roleEndpoints references unknown role: ${roleId}`);
  }

  return { id, name, description, ...(stageExecution ? { stageExecution } : {}), stages, gates, roles, ...(bindings ? { bindings } : {}) };
}

export function summarizeMethod(method) {
  if (!method || typeof method !== "object") return null;
  const bindings = summarizeBindings(method.bindings);
  return {
    id: method.id ?? null,
    name: method.name ?? null,
    description: method.description ?? "",
    ...(method.stageExecution ? { stageExecution: method.stageExecution } : {}),
    stages: Array.isArray(method.stages)
      ? method.stages.map((s) => ({
        id: s.id,
        title: s.title,
        intent: s.intent,
        exitCriteria: Array.isArray(s.exitCriteria) ? [...s.exitCriteria] : [],
        ...(s.method ? { method: s.method } : {}),
        ...(Array.isArray(s.practices) && s.practices.length ? { practices: [...s.practices] } : {}),
        ...(s.role ? { role: s.role } : {}),
      }))
      : [],
    gates: Array.isArray(method.gates)
      ? method.gates.map((g) => ({
        id: g.id,
        stage: g.stage,
        title: g.title,
        type: g.type,
        required: Boolean(g.required),
        ...(g.description ? { description: g.description } : {}),
        ...(g.check ? { check: g.check } : {}),
        ...(g.command ? { command: g.command } : {}),
        ...(g.judge ? { judge: { ...g.judge } } : {}),
      }))
      : [],
    roles: Array.isArray(method.roles)
      ? method.roles.map((r) => ({ id: r.id, title: r.title, responsibility: r.responsibility }))
      : [],
    ...(bindings ? { bindings } : {}),
  };
}

/** Human/agent prompt lines for a mode's method block. */
export function methodPromptLines(method, { documents = [], stage = null, overrides = null } = {}) {
  const m = summarizeMethod(method);
  if (m?.stages?.length && overrides && typeof overrides === "object") {
    m.stages = m.stages.map((s) => applyStageOverride(s, overrides[s.id]));
  }
  const focusOverride = stage && overrides && typeof overrides === "object" ? overrides[stage] ?? null : null;
  const hasMethod = Boolean(m && (m.id || m.name));
  const stageId = text(stage) || null;
  const focusIndex = stageId && m ? m.stages.findIndex((s) => s.id === stageId) : -1;
  const focusStage = focusIndex >= 0 ? m.stages[focusIndex] : null;
  const allDocs = Array.isArray(documents) ? documents : [];
  const docs = focusStage ? allDocs.filter((d) => d?.stage === focusStage.id) : allDocs;
  if (!hasMethod && !docs.length) return [];
  const lines = [];
  if (hasMethod) lines.push(`开发方法：${m.name || m.id}（${m.id || "unknown"}）${m.description ? `— ${m.description}` : ""}`);
  if (hasMethod && m.stageExecution === "serial") {
    lines.push("阶段执行方式：serial（阶段断点串行）——一次只执行当前阶段，当前阶段门禁全部通过后才进入下一阶段；不要提前执行后续阶段。");
  }
  if (!hasMethod) {
    if (!docs.length) return lines;
    lines.push("文档交付物（固定 object-template 模板；format=object 的交付物是对象实例）：");
    for (const d of docs) {
      const template = d?.template ?? {};
      const parts = [
        `stage=${d.stage}`,
        `format=${d.format ?? "file"}`,
        ...(d.path ? [`path=${d.path}`] : []),
        ...(d.when ? [`when=${d.when}`] : []),
        `template=${template.id ?? "?"}@${template.version ?? "?"}`,
        `digest=${template.digest ?? "?"}`,
      ];
      lines.push(`- [${d.required ? "必选" : "可选"}] ${d.id} · ${d.title ?? d.id}（${parts.join("，")}）`);
    }
    return lines;
  }
  const stageRoleFor = (roleId) => (roleId && m?.roles?.length ? m.roles.find((r) => r.id === roleId) ?? null : null);
  if (focusStage) {
    lines.push(`当前执行阶段：第 ${focusIndex + 1}/${m.stages.length} 阶段 · ${focusStage.id} · ${focusStage.title}：${focusStage.intent}`);
    if (focusOverride) lines.push(`阶段覆盖：by=${focusOverride.by ?? "operator"}，at=${focusOverride.at ?? "?"}${focusOverride.note ? `，备注=${focusOverride.note}` : ""}；以下当前阶段 method/practices/role/exitCriteria 以覆盖值为准，门禁仍按模式声明执行。`);
    if (focusStage.method) lines.push(`当前阶段方法：${focusStage.method}`);
    const focusRole = stageRoleFor(focusStage.role);
    if (focusStage.role) {
      lines.push(`当前阶段责任角色：${focusStage.role}${focusRole ? ` · ${focusRole.title}：${focusRole.responsibility}` : ""}`);
    }
    if (focusStage.practices?.length) lines.push(`当前阶段实践要点：${focusStage.practices.join("；")}`);
    if (focusStage.exitCriteria?.length) lines.push(`当前阶段退出标准：${focusStage.exitCriteria.join("；")}`);
  } else if (m.stages.length) {
    lines.push("方法阶段：");
    for (let i = 0; i < m.stages.length; i += 1) {
      const s = m.stages[i];
      lines.push(`${i + 1}. ${s.id} · ${s.title}：${s.intent}`);
      if (s.method) lines.push(`   阶段方法：${s.method}`);
      const stageRole = stageRoleFor(s.role);
      if (s.role) lines.push(`   责任角色：${s.role}${stageRole ? ` · ${stageRole.title}` : ""}`);
      if (s.practices?.length) lines.push(`   实践要点：${s.practices.join("；")}`);
      if (s.exitCriteria?.length) lines.push(`   退出标准：${s.exitCriteria.join("；")}`);
    }
  }
  const gates = focusStage ? m.gates.filter((g) => g.stage === focusStage.id) : m.gates;
  if (gates.length) {
    lines.push(focusStage ? "当前阶段门禁：" : "方法门禁：");
    for (const g of gates) {
      const gateMeta = [`stage=${g.stage}`, `type=${g.type}`, ...(g.check ? [`check=${g.check}`] : []), ...(g.command ? [`command=${g.command}`] : [])].join(", ");
      lines.push(`- [${g.required ? "必选" : "可选"}] ${g.id} · ${g.title}（${gateMeta}）${g.description ? `：${g.description}` : ""}`);
    }
  }
  if (m.roles.length) {
    lines.push("方法角色：");
    for (const r of m.roles) lines.push(`- ${r.id} · ${r.title}：${r.responsibility}`);
  }
  if (Array.isArray(docs) && docs.length) {
    lines.push(focusStage ? "当前阶段文档交付物（固定 object-template 模板；format=object 的交付物是对象实例）：" : "文档交付物（固定 object-template 模板；format=object 的交付物是对象实例）：");
    for (const d of docs) {
      const template = d?.template ?? {};
      const parts = [
        `stage=${d.stage}`,
        `format=${d.format ?? "file"}`,
        ...(d.path ? [`path=${d.path}`] : []),
        ...(d.when ? [`when=${d.when}`] : []),
        `template=${template.id ?? "?"}@${template.version ?? "?"}`,
        `digest=${template.digest ?? "?"}`,
      ];
      lines.push(`- [${d.required ? "必选" : "可选"}] ${d.id} · ${d.title ?? d.id}（${parts.join("，")}）`);
    }
    if (docs.some((d) => d.format === "object")) {
      lines.push("对象文档产出规则：");
      lines.push("- format=object 的交付物必须写成 `<path>/instance.json` 对象实例，Tide 会在会话开始前初始化 draft 骨架；在现有骨架上补全 blocks，不要另建 Markdown 文件。");
      lines.push("- 模板文件位于 `objects/templates/<template.id>/<template.version>/`（template.json、blocks.schema.json、prompt.md）；按 blocks.schema.json 填全必填字段，禁止 TODO/TBD/FIXME 等占位符，refs 必须是真实存在的相对路径。");
      lines.push("- 补全后把 instance.json 的 status 改为 `review`（或 `approved`），并在 changelog 追加本次记录；保留 id、template、objectType、kind 字段不变。必选对象缺失或校验失败会被运行时门禁阻断。");
    }
  } else if (focusStage) {
    lines.push(`当前阶段文档交付物：无（阶段 ${focusStage.id} 未绑定文档）。`);
  }
  return lines;
}

export default {
  METHOD_STAGE_RE,
  normalizeMethod,
  summarizeMethod,
  methodPromptLines,
};