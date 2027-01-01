// ── steward watch.act：受策略门控的最小修复执行器 ────────────────────────────
// (openspec: steward-watch-act)
//
// 问题：主理人团队值守此前只读——发现问题只会 escalate，卡点仍要人手工处理。
// 但直接开写权限会绕过 Tide gate、手改 SQL/共享主树、降并发或误杀进程。
//
// 本模块只开放「闭合目录内的固定 tide 子命令」，并用三重门控：
//   ① 能力门：actor 必须持有 `watch.act`（首版仅 steward）；
//   ② 策略门：`act-policy.json` 的 `mode:"act"` 且动作在 `allowedActions` 里；
//   ③ 运行门：调用方显式传 `--act`（由调用侧决定，本模块只认「有人来判定」）。
// 任何一门不满足 → 只返回 deny/advise，绝不调用外部命令。
//
// 安全基线：
//   - `execFile(bin, argv)`，argv 是数组，**永不经 shell**；动作与 argv 形状由目录固定，
//     策略文件只能选「允许哪几个动作」，不能自带命令/参数；
//   - target 走固定正则 + 禁用 `..`，`;`、`$()`、空白、`/` 一律在判定阶段就 deny；
//   - 目录查表用 `Object.prototype.hasOwnProperty.call`，且目录本体是 null 原型：
//     `suggestedAction.type` 是模型产出的不可信文本，`constructor` / `__proto__` /
//     `toString` 这类键若直接 `CATALOG[type]` 会命中 Object.prototype 上的成员，
//     让「在闭集里吗」这道门放行，下一句 `spec.pattern.test` 直接把执行器打崩。
//     未知动作必须是 deny，不能是 TypeError。
//
// 全部纯函数 / 依赖注入（fs、exec、clock）→ 单测离线跑，不碰真 tide 二进制。

import fsDefault from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

export const ACT_POLICY_SCHEMA = "steward-act-policy/1";
export const ACT_POLICY_MODES = Object.freeze(["advise", "dry-run", "act"]);
export const WATCH_ACT_CAPABILITY = "watch.act";
export const DEFAULT_MAX_ACTIONS_PER_ROUND = 1;
export const MAX_ACTIONS_PER_ROUND_CEILING = 5;
export const DEFAULT_REASON_MAX_LEN = 200;
export const DEFAULT_EXEC_TIMEOUT_MS = 15_000;
export const TIDE_BIN = "tide";
export const POLICY_PATH_ENV = "STEWARD_ACT_POLICY_PATH";
export const DEFAULT_POLICY_RELATIVE = path.join(".facet", "data", "steward-duty", "act-policy.json");

// 审计里 stderr 只留摘要：够判「为什么失败」，又不把整段日志灌进报告。
export const STDERR_EXCERPT_MAX_LEN = 500;

// 硬编码拒绝表：即使 owner 把名字写进 allowedActions 也拒绝。
// 这些动作要么绕过 Tide gate（psql/sql/git-merge）、要么降并发（pause/drain）、
// 要么直接杀任务（cancel/kill）、要么提权/写文件（sudo/edit）。
export const HARD_DENIED_TYPES = Object.freeze([
  "psql",
  "sql",
  "git-merge",
  "git-merge-main",
  "merge",
  "pool-pause",
  "pool-drain",
  "tide-pool-pause",
  "tide-pool-drain",
  "pause",
  "drain",
  "cancel",
  "tide-cancel",
  "kill",
  "tide-kill",
  "sudo",
  "edit-file",
  "write-file",
  "shell",
  "exec",
  "spawn",
  "rm",
]);

// 子串级兜底：闭合目录之外的任何「像危险动作」的名字都拒。
// （目录本身已是闭集，这一层防的是将来有人把目录改宽时悄悄带进危险语义。）
const HARD_DENIED_PATTERN = /(?:^|[-_:])(psql|sql|git|merge|pause|drain|cancel|kill|sudo|edit|write|rm|sh|bash|shell|exec|spawn|delete|drop|truncate|grant|alter)(?:$|[-_:])/;

// target 正则比 design 的 `^[A-Za-z0-9._:-]+$` 再紧一档：首字符必须是字母数字。
// 否则 `-rf` / `--help` 这类值会以「合法字符串」的身份落进 argv 的选项位，
// 变成给 tide 传参 —— 那不是 target 注入，而是选项注入（迟一轮才发现）。
const TASK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const CHANGE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,95}$/;

function isObj(v) {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function hasOwn(obj, key) {
  // Object.hasOwn：null 原型对象也安全，且不认原型链。
  return Object.hasOwn(obj, key);
}

function cleanStringList(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const item of value) {
    if (typeof item !== "string") continue;
    const s = item.trim();
    if (s && !out.includes(s)) out.push(s);
  }
  return out;
}

/**
 * 动作目录（闭集）。每个条目自带「target 的正则 + argv 形状」，
 * 策略文件只能选「允许哪些 type」，不能改 argv。
 */
export const ACTION_CATALOG = (() => {
  const catalog = Object.create(null);
  catalog["tide-requeue"] = Object.freeze({
    type: "tide-requeue",
    targetKind: "taskId",
    targetPattern: TASK_ID_PATTERN,
    reasonBearing: true,
    argv: Object.freeze(["requeue", "<taskId>", "--reason", "<reason>", "--json"]),
    build: (target, reason) => ["requeue", target, "--reason", reason, "--json"],
  });
  catalog["tide-pool-resume"] = Object.freeze({
    type: "tide-pool-resume",
    targetKind: "changeId",
    targetPattern: CHANGE_ID_PATTERN,
    reasonBearing: false,
    argv: Object.freeze(["pool", "resume", "<changeId>", "--json"]),
    build: (target) => ["pool", "resume", target, "--json"],
  });
  catalog["tide-pool-promote"] = Object.freeze({
    type: "tide-pool-promote",
    targetKind: "taskId",
    targetPattern: TASK_ID_PATTERN,
    reasonBearing: false,
    argv: Object.freeze(["pool", "promote", "<taskId>", "--json"]),
    build: (target) => ["pool", "promote", target, "--json"],
  });
  return Object.freeze(catalog);
})();

export const ACTION_TYPES = Object.freeze(Object.keys(ACTION_CATALOG));

/**
 * 目录查表：只认自有键。任何非字符串 / 空串 / 原型链成员名（constructor、
 * __proto__、toString…）都返回 null —— 未知动作是「拒绝」，不是「崩」。
 */
export function actionSpec(type) {
  const key = typeof type === "string" ? type.trim() : "";
  if (!key) return null;
  if (!hasOwn(ACTION_CATALOG, key)) return null;
  return ACTION_CATALOG[key];
}

export function isHardDeniedType(type) {
  const key = typeof type === "string" ? type.trim().toLowerCase() : "";
  if (!key) return false;
  if (HARD_DENIED_TYPES.includes(key)) return true;
  return HARD_DENIED_PATTERN.test(key);
}

/** reason 清洗：控制字符与换行压成单行、去首尾空白、按字符（不劈代理对）截断。 */
export function cleanActReason(reason, maxLen = DEFAULT_REASON_MAX_LEN) {
  const raw = typeof reason === "string" ? reason : "";
  // 逐码点过滤而不是正则字面量里塞控制字符：\u0000-\u001f、DEL、NEL、行/段分隔符
  // 一律折成空格，再把连续空白压成一个 —— 审计里只留一行。
  let flattened = "";
  for (const ch of raw) {
    const code = ch.codePointAt(0);
    const control = code < 0x20 || code === 0x7f || code === 0x85 || code === 0x2028 || code === 0x2029;
    flattened += control ? " " : ch;
  }
  const oneLine = flattened.replace(/\s+/g, " ").trim();
  const chars = Array.from(oneLine);
  if (chars.length <= maxLen) return chars.join("");
  return chars.slice(0, maxLen).join("").trim();
}

/**
 * target 校验：先按 kind 取正则，再统一禁路径穿越。
 * 返回 {ok:true,target} | {ok:false,code,reason}。
 */
export function validateWatchActTarget(type, target) {
  const spec = actionSpec(type);
  if (!spec) return { ok: false, code: "ACTION_TYPE_UNKNOWN", reason: `未知动作类型：${String(type)}` };
  if (typeof target !== "string") return { ok: false, code: "TARGET_MISSING", reason: "target 缺失或不是字符串" };
  const value = target;
  if (!value) return { ok: false, code: "TARGET_MISSING", reason: "target 为空" };
  if (value !== value.trim()) return { ok: false, code: "TARGET_INVALID", reason: "target 含首尾空白" };
  if (value.includes("..")) return { ok: false, code: "TARGET_INVALID", reason: "target 含路径穿越（..）" };
  if (!spec.targetPattern.test(value)) {
    return {
      ok: false,
      code: "TARGET_INVALID",
      reason: `target 不符合 ${spec.targetKind} 规则（只允许字母数字与 . _ : -，长度受限）`,
    };
  }
  return { ok: true, target: value };
}

/** 策略文件路径：env 覆盖 > HOME 默认。 */
export function actPolicyPath({ env = process.env, home } = {}) {
  const override = typeof env?.[POLICY_PATH_ENV] === "string" ? env[POLICY_PATH_ENV].trim() : "";
  if (override) return override;
  const h = typeof home === "string" && home ? home : env?.HOME || os.homedir();
  return path.join(h, DEFAULT_POLICY_RELATIVE);
}

/** 缺省策略：advise（拒绝一切执行）。任何异常路径都回落到这里。 */
export function advisePolicy(reason, extra = {}) {
  return Object.freeze({
    schema: ACT_POLICY_SCHEMA,
    mode: "advise",
    allowedActions: Object.freeze([]),
    deniedActions: Object.freeze([]),
    maxActionsPerRound: DEFAULT_MAX_ACTIONS_PER_ROUND,
    present: false,
    source: "default",
    reason,
    warnings: Object.freeze([]),
    ...extra,
  });
}

function normalizePolicy(raw, { path: policyPath, warnings }) {
  const warn = [...warnings];
  const allowedActions = cleanStringList(raw?.allowedActions);
  const deniedActions = cleanStringList(raw?.deniedActions);

  let maxActionsPerRound = DEFAULT_MAX_ACTIONS_PER_ROUND;
  const rawMax = raw?.maxActionsPerRound;
  if (rawMax === undefined || rawMax === null) {
    // 未声明 → 默认 1（一次一轮，宁可少做）
  } else if (Number.isInteger(rawMax) && rawMax >= 1) {
    maxActionsPerRound = Math.min(rawMax, MAX_ACTIONS_PER_ROUND_CEILING);
    if (rawMax > MAX_ACTIONS_PER_ROUND_CEILING) warn.push(`maxActionsPerRound=${rawMax} 超过上限，按 ${MAX_ACTIONS_PER_ROUND_CEILING} 截断`);
  } else {
    warn.push(`maxActionsPerRound=${JSON.stringify(rawMax)} 非法，回落默认 ${DEFAULT_MAX_ACTIONS_PER_ROUND}`);
  }

  for (const t of allowedActions) {
    if (!actionSpec(t)) warn.push(`allowedActions 里的 ${t} 不在闭合动作目录，会被 deny`);
    else if (isHardDeniedType(t)) warn.push(`allowedActions 里的 ${t} 在硬编码拒绝表，会被 deny`);
  }

  return Object.freeze({
    schema: ACT_POLICY_SCHEMA,
    mode: raw.mode,
    allowedActions: Object.freeze(allowedActions),
    deniedActions: Object.freeze(deniedActions),
    maxActionsPerRound,
    present: true,
    source: "file",
    path: policyPath,
    reason: "policy-loaded",
    warnings: Object.freeze(warn),
  });
}

/**
 * 读策略文件。缺失 / 不可读 / 坏 JSON / 未知 schema / 非法 mode
 * → 一律返回 advise 策略（拒绝一切执行），并把原因写进 `reason`。
 */
export function loadActPolicy({ path: policyPath, fs = fsDefault, env = process.env, home } = {}) {
  const resolved = policyPath || actPolicyPath({ env, home });
  const file = (p) => ({ path: resolved, file: p });

  let text;
  try {
    text = fs.readFileSync(resolved, "utf8");
  } catch (err) {
    const code = err?.code === "ENOENT" ? "policy-missing" : `policy-unreadable:${err?.code ?? "UNKNOWN"}`;
    return advisePolicy(code, file(resolved));
  }

  let raw;
  try {
    raw = JSON.parse(String(text ?? ""));
  } catch (err) {
    return advisePolicy("policy-invalid-json", { ...file(resolved), present: true, error: String(err?.message ?? err) });
  }

  if (!isObj(raw)) return advisePolicy("policy-not-object", { ...file(resolved), present: true });
  if (raw.schema !== ACT_POLICY_SCHEMA) {
    return advisePolicy("policy-unknown-schema", { ...file(resolved), present: true, error: `schema=${JSON.stringify(raw.schema ?? null)}` });
  }

  const mode = typeof raw.mode === "string" ? raw.mode.trim().toLowerCase() : "";
  if (!ACT_POLICY_MODES.includes(mode)) {
    return advisePolicy("policy-invalid-mode", { ...file(resolved), present: true, error: `mode=${JSON.stringify(raw.mode ?? null)}` });
  }

  return normalizePolicy({ ...raw, mode }, { path: resolved, warnings: [] });
}

/** 一轮的计数状态。执行（含失败）都记数，避免「失败也算没做」的无界重试。 */
export function createWatchActState(seed = {}) {
  const n = (v) => (Number.isInteger(v) && v > 0 ? v : 0);
  return { actionsExecuted: n(seed.actionsExecuted), actionsPlanned: n(seed.actionsPlanned) };
}

function capabilitiesOf(actor) {
  if (Array.isArray(actor)) return actor.filter((x) => typeof x === "string").map((x) => x.trim()).filter(Boolean);
  if (typeof actor === "string") return [actor.trim()];
  if (isObj(actor)) {
    const list = Array.isArray(actor.capabilities) ? actor.capabilities : Array.isArray(actor.skills) ? actor.skills : [];
    return list.filter((x) => typeof x === "string").map((x) => x.trim()).filter(Boolean);
  }
  return [];
}

export function actorCanAct(actor) {
  return capabilitiesOf(actor).includes(WATCH_ACT_CAPABILITY);
}

function deny(code, reason, extra = {}) {
  return { decision: "deny", code, reason, ...extra };
}

/**
 * 纯判定。返回 {decision:"deny"|"advise"|"dry-run"|"execute", code, reason, argv?}。
 * 判定顺序：能力门 → 策略门 → 类型/白名单/拒绝表 → target → 轮内上限 → 模式。
 */
export function decideWatchAction({ action, policy, actor, state } = {}) {
  const base = {
    type: typeof action?.type === "string" ? action.type.trim() : "",
    target: typeof action?.target === "string" ? action.target : "",
  };

  // ① 能力门：不持有 watch.act 的岗位（planner/strategist/scribe/scout）一律 deny。
  if (!actorCanAct(actor)) {
    return deny("ACTOR_NOT_AUTHORIZED", "actor 未持有 watch.act 能力", base);
  }

  // ② 策略门：没有策略或 advise 模式 → 只升级不执行。
  if (!isObj(policy)) return { decision: "advise", code: "POLICY_MISSING", reason: "无策略（按 advise）", ...base };
  if (policy.mode !== "act" && policy.mode !== "dry-run") {
    return { decision: "advise", code: "POLICY_ADVISE", reason: `策略 mode=${String(policy.mode ?? "?")}（按 advise）`, ...base };
  }

  // ③ 类型：硬编码拒绝表优先，然后才是闭合目录。
  if (!base.type) return deny("ACTION_TYPE_MISSING", "suggestedAction.type 缺失", base);
  if (isHardDeniedType(base.type)) return deny("ACTION_TYPE_HARD_DENIED", `动作 ${base.type} 在硬编码拒绝表`, base);
  const spec = actionSpec(base.type);
  if (!spec) return deny("ACTION_TYPE_UNKNOWN", `动作 ${base.type} 不在闭合动作目录`, base);

  // ④ 白名单 / 拒绝表：deniedActions 优先于 allowedActions。
  const allowed = Array.isArray(policy.allowedActions) ? policy.allowedActions : [];
  const denied = Array.isArray(policy.deniedActions) ? policy.deniedActions : [];
  if (denied.includes(base.type)) return deny("ACTION_DENIED", `动作 ${base.type} 在策略 deniedActions`, base);
  if (!allowed.includes(base.type)) return deny("ACTION_NOT_ALLOWED", `动作 ${base.type} 不在策略 allowedActions`, base);

  // ⑤ target：正则 + 禁穿越。注入串（`;`、`$()`、`../`、空白）在这一步全部拦下。
  const t = validateWatchActTarget(base.type, action?.target);
  if (!t.ok) return deny(t.code, t.reason, base);
  base.target = t.target;

  // ⑥ 轮内上限：maxActionsPerRound 是「本轮最多授权几次动作」的硬闸。
  // dry-run 的预演也占额度——否则预演说「会做 3 件」而 act 只做 1 件，报告就是在骗人。
  const used = (Number.isInteger(state?.actionsExecuted) ? state.actionsExecuted : 0)
    + (Number.isInteger(state?.actionsPlanned) ? state.actionsPlanned : 0);
  const cap = Number.isInteger(policy.maxActionsPerRound) ? policy.maxActionsPerRound : DEFAULT_MAX_ACTIONS_PER_ROUND;
  if (used >= cap) return deny("MAX_ACTIONS_REACHED", `本轮已授权 ${used} 次，达到 maxActionsPerRound=${cap}`, base);

  // ⑦ argv 只由目录构造；reason 清洗后作为单个 argv 元素（不经 shell，不参与拼接）。
  const reason = spec.reasonBearing ? cleanActReason(action?.reason) || "unspecified-reason" : "";
  const argv = spec.build(base.target, reason);

  if (policy.mode === "dry-run") {
    return { decision: "dry-run", code: "DRY_RUN", reason: "dry-run：只记录 argv，不执行", ...base, argv };
  }
  return { decision: "execute", code: "ALLOWED", reason: "allowed", ...base, argv };
}

function execFailureText(value) {
  // 只取「判定理由」那一层文本：Error.stderr > Error.message > 返回体的 stdout。
  // 不 String(对象) —— 那会得到 "[object Object]"，审计里等于没写。
  const raw = String(
    typeof value === "string" ? value : value?.stderr ?? value?.message ?? value?.stdout ?? "",
  ).trim();
  const chars = Array.from(raw);
  return chars.length > STDERR_EXCERPT_MAX_LEN ? `${chars.slice(0, STDERR_EXCERPT_MAX_LEN).join("")}…` : raw;
}

function defaultExec(file, argv, { timeoutMs } = {}) {
  // 数组 argv + 无 shell：target 里的任何字符都不会被解释成命令。
  return execFileSync(file, argv, {
    encoding: "utf8",
    timeout: timeoutMs ?? DEFAULT_EXEC_TIMEOUT_MS,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
}

/**
 * 判定 + 执行（exec 注入）。永不抛出：失败记 ok:false + stderr 摘要。
 * 返回审计记录 {type,target,decision,code,reason,argv,executed,ok,exitCode,stderr?,at}。
 * - deny / advise：executed:false, ok:null（没执行 ≠ 失败，不能记成成功）
 * - dry-run：executed:false, ok:null, argv 有值
 * - execute：executed:true, ok:true|false, exitCode 0|非 0
 */
export function executeWatchAction({
  action,
  policy,
  actor,
  state,
  exec = defaultExec,
  now = () => new Date().toISOString(),
  timeoutMs = DEFAULT_EXEC_TIMEOUT_MS,
} = {}) {
  const d = decideWatchAction({ action, policy, actor, state });
  const at = now();
  const record = {
    type: d.type ?? (typeof action?.type === "string" ? action.type.trim() : null),
    target: d.target ?? (typeof action?.target === "string" ? action.target : null),
    decision: d.decision,
    code: d.code,
    reason: d.reason,
    argv: d.argv ?? null,
    executed: false,
    ok: null,
    exitCode: null,
    at,
  };

  if (d.decision !== "execute") {
    // dry-run 的每一次预演都占一个额度（见 decideWatchAction ⑥），act 时才知道真会做几件。
    if (d.decision === "dry-run" && isObj(state) && Number.isInteger(state.actionsPlanned)) state.actionsPlanned += 1;
    return record;
  }

  record.executed = true;
  if (isObj(state) && Number.isInteger(state.actionsExecuted)) state.actionsExecuted += 1;

  try {
    const out = exec(TIDE_BIN, d.argv, { timeoutMs });
    const exitCode = Number.isInteger(out?.status) ? out.status : 0;
    record.exitCode = exitCode;
    record.ok = exitCode === 0;
    if (!record.ok) {
      record.stderr = execFailureText(out) || `tide 退出码 ${exitCode}（无输出）`;
      record.reason = `tide 退出码 ${exitCode}`;
    }
    return record;
  } catch (err) {
    record.ok = false;
    record.exitCode = Number.isInteger(err?.status) ? err.status : null;
    record.stderr = execFailureText(err) || String(err?.message ?? err ?? "unknown");
    record.reason = err?.signal
      ? `tide 被信号 ${err.signal} 终止`
      : Number.isInteger(err?.status)
        ? `tide 退出码 ${err.status}`
        : "tide 调用失败";
    return record;
  }
}

/**
 * 一轮多动作：按顺序判定执行，共享同一 state（maxActionsPerRound 生效）。
 * 产出直接对应报告里的 `watchAct`：{enabled, mode, decisions, executed}。
 */
export function runWatchActions({
  actions = [],
  policy,
  actor,
  state,
  exec,
  now,
  timeoutMs,
  enabled = true,
} = {}) {
  const list = Array.isArray(actions) ? actions : [];
  const inner = state ?? createWatchActState();
  const mode = isObj(policy) ? policy.mode : "advise";

  if (!enabled) {
    // 双重开关的另一半没闭合：判定都不做，只留一条 enabled:false 的说明。
    return { enabled: false, mode, decisions: [], executed: [] };
  }

  const decisions = [];
  const executed = [];
  for (const action of list) {
    const audit = executeWatchAction({ action, policy, actor, state: inner, exec, now, timeoutMs });
    decisions.push({
      type: audit.type,
      target: audit.target,
      decision: audit.decision,
      code: audit.code,
      reason: audit.reason,
      ...(audit.argv ? { argv: audit.argv } : {}),
    });
    if (audit.executed) {
      executed.push({
        type: audit.type,
        target: audit.target,
        argv: audit.argv,
        decision: audit.decision,
        ok: audit.ok,
        exitCode: audit.exitCode,
        ...(audit.stderr ? { stderr: audit.stderr } : {}),
        at: audit.at,
      });
    }
  }
  return { enabled: true, mode, decisions, executed };
}
