// lib/recruiter-commitment.js —— career us-h-recruiter-write-commitment：
// 招聘方立可裁承诺（人定边界与判据）（纯函数，零 IO；CLI 在 scripts/recruiter-commitment.mjs）
//
// 故事：作为可核招聘方（要可裁决的录用依据），把岗位写成承诺，边界、判据、期限、
// 在险额由我逐条审定，以便发出去的承诺代表真实意图，判据能红、经得起复核。
//   - acc-h-commit-1：招聘方要招人或外包一件事 → 审定承诺：
//       · deliver/refuse 正反两面逐条可编辑（editDraftItem：按条 set / add / remove）；
//       · 每条判据必须带 counterCase（写不出反例的判据被拒，rejectedCriteria 逐条点名）；
//       · 期限（deadline）与在险额（atRisk）必填；
//       · 缺项 → status=refused / missing[] 点名；审定通过 → issue 登记进
//         commitment-ledger（cm-* 内容寻址）。
//   - acc-h-commit-2：承诺发出后想改判据 → amendCommitment 拒绝并提示
//       「想换判据 = 重新立一份承诺」；原承诺带原判据与原裁决在账本里原样留存（不改账本）；
//       要换判据只能 restate 重新立一份新承诺（新 cm-*，老承诺仍带原判据与裁决留存）。
//
// 边界：本模块在招聘方立契入口层额外强制 counterCase 与发出后冻结；不改
// lib/commitment-ledger.js 的账本 schema 与底层判据版本化能力（供陈旧扫描等既有故事复用）。
import {
  CommitmentLedgerError,
  countsOf,
  emptyLedger,
  normalizeLedger,
  registerCommitment,
} from "./commitment-ledger.js";

export const SCHEMA = "recruiter-commitment/v1";
export const DRAFT_SCHEMA = "recruiter-commitment-draft/v1";
export const SIDES = Object.freeze(["deliver", "refuse"]);
export const ACTIONS = Object.freeze(["set", "add", "remove"]);
export const IMMUTABLE_PROMPT = "想换判据 = 重新立一份承诺";

export class RecruiterCommitmentError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "RecruiterCommitmentError";
    this.code = code;
    Object.assign(this, details);
  }
}

function fail(code, message, details = {}) {
  throw new RecruiterCommitmentError(code, message, details);
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function trimmed(value) {
  return typeof value === "string" ? value.trim() : "";
}

function optionalText(value, field) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string" || value.trim() === "") {
    fail("INVALID_FIELD", `${field} 必须是非空字符串`);
  }
  return value.trim();
}

function normalizeList(raw, side, missing) {
  let items;
  if (raw === undefined || raw === null) items = [];
  else if (typeof raw === "string") items = [raw];
  else if (Array.isArray(raw)) items = raw;
  else fail("INVALID_FIELD", `${side} 必须是字符串或字符串数组`);
  const out = [];
  items.forEach((item, i) => {
    if (typeof item !== "string") fail("INVALID_FIELD", `${side}[${i}] 必须是非空字符串`);
    const text = item.trim();
    if (text === "") fail("INVALID_FIELD", `${side}[${i}] 必须是非空字符串`);
    out.push(text);
  });
  if (out.length === 0 && missing) missing.push(side);
  return out;
}

function normalizeCriteria(raw, missing, rejectedCriteria) {
  if (raw === undefined || raw === null) {
    if (missing) missing.push("criteria");
    return [];
  }
  if (!Array.isArray(raw)) fail("INVALID_FIELD", "criteria 必须是数组");
  if (raw.length === 0) {
    if (missing) missing.push("criteria");
    return [];
  }
  const out = [];
  raw.forEach((rc, i) => {
    if (!isPlainObject(rc)) fail("INVALID_FIELD", `criteria[${i}] 必须是对象`);
    const criterion = trimmed(rc.criterion ?? rc.name);
    const kind = trimmed(rc.kind);
    const statement = trimmed(rc.statement);
    const counterCase = trimmed(rc.counterCase ?? rc.counter_case);
    if (criterion === "") missing?.push(`criteria[${i}].criterion`);
    if (kind === "") missing?.push(`criteria[${i}].kind`);
    if (counterCase === "") {
      missing?.push(`criteria[${i}].counterCase`);
      rejectedCriteria?.push({
        index: i,
        criterion: criterion || `criteria[${i}]`,
        code: "COUNTERCASE_REQUIRED",
        reason: `判据「${criterion || `criteria[${i}]`}」写不出 counterCase（反例），拒绝立契`,
      });
    }
    const def = { criterion, kind };
    if (statement !== "") def.statement = statement;
    if (counterCase !== "") def.counterCase = counterCase;
    if (rc.version !== undefined && rc.version !== null) {
      const version = Number(rc.version);
      if (!Number.isInteger(version) || version < 1) {
        fail("INVALID_FIELD", `criteria[${i}].version 必须是正整数`);
      }
      def.version = version;
    }
    out.push(def);
  });
  return out;
}

/**
 * 逐条编辑承诺草案的 deliver/refuse 正反两面（不改入参，返回新草案）。
 * edit: { side: "deliver"|"refuse", action: "set"|"add"|"remove", index?, text? }
 * - set: 必填 index（0 起）与非空 text，替换该条；
 * - add: 非空 text；index 省略则追加，否则在该位置插入；
 * - remove: 必填 index，删除该条。
 */
export function editDraftItem(draftInput, edit = {}) {
  if (!isPlainObject(draftInput)) fail("INVALID_FIELD", "承诺草案必须是对象");
  if (!isPlainObject(edit)) fail("INVALID_FIELD", "编辑指令必须是对象");
  const side = trimmed(edit.side);
  if (!SIDES.includes(side)) fail("INVALID_FIELD", `side 必须是 ${SIDES.join("|")}：${String(edit.side)}`);
  const action = trimmed(edit.action);
  if (!ACTIONS.includes(action)) fail("INVALID_FIELD", `action 必须是 ${ACTIONS.join("|")}：${String(edit.action)}`);

  const list = normalizeList(draftInput[side], side);
  const text = trimmed(edit.text);
  let index;
  if (edit.index !== undefined && edit.index !== null && edit.index !== "") {
    index = Number(edit.index);
    if (!Number.isInteger(index)) fail("INVALID_FIELD", `index 必须是整数：${String(edit.index)}`);
  }

  let before = null;
  let after = null;
  let resultIndex = null;
  if (action === "set") {
    if (text === "") fail("INVALID_FIELD", "set 需要非空 text");
    if (index === undefined || index < 0 || index >= list.length) {
      fail("INDEX_OUT_OF_RANGE", `${side}[${String(edit.index)}] 越界（共 ${list.length} 条）`);
    }
    before = list[index];
    after = text;
    list[index] = text;
    resultIndex = index;
  } else if (action === "add") {
    if (text === "") fail("INVALID_FIELD", "add 需要非空 text");
    if (index === undefined) {
      list.push(text);
      resultIndex = list.length - 1;
    } else {
      if (index < 0 || index > list.length) {
        fail("INDEX_OUT_OF_RANGE", `${side} 插入位置越界：${index}（共 ${list.length} 条）`);
      }
      list.splice(index, 0, text);
      resultIndex = index;
    }
    after = text;
  } else {
    if (index === undefined || index < 0 || index >= list.length) {
      fail("INDEX_OUT_OF_RANGE", `${side}[${String(edit.index)}] 越界（共 ${list.length} 条）`);
    }
    before = list[index];
    list.splice(index, 1);
    resultIndex = index;
  }

  const next = {
    ...draftInput,
    deliver: Array.isArray(draftInput.deliver)
      ? [...draftInput.deliver]
      : draftInput.deliver === undefined || draftInput.deliver === null
        ? []
        : draftInput.deliver,
    refuse: Array.isArray(draftInput.refuse)
      ? [...draftInput.refuse]
      : draftInput.refuse === undefined || draftInput.refuse === null
        ? []
        : draftInput.refuse,
  };
  next[side] = list;
  return { ok: true, side, action, index: resultIndex, before, after, draft: next };
}

/**
 * 审定承诺草案：deliver/refuse 正反两面非空、每条判据带 counterCase、期限与在险额必填。
 * 通不过返回 status=refused / code / missing[] / rejectedCriteria[]（不抛错）；
 * 通过返回 status=approved 与归一化后的 draft（直接可交 issueCommitment 登记）。
 */
export function reviewDraft(input = {}) {
  if (!isPlainObject(input)) fail("INVALID_FIELD", "承诺草案必须是对象");
  const missing = [];
  const rejectedCriteria = [];

  const deliver = normalizeList(input.deliver, "deliver", missing);
  const refuse = normalizeList(input.refuse, "refuse", missing);
  const criteria = normalizeCriteria(input.criteria, missing, rejectedCriteria);

  let deadline = null;
  if (input.deadline === undefined || input.deadline === null || String(input.deadline).trim() === "") {
    missing.push("deadline");
  } else {
    const ms = Date.parse(String(input.deadline));
    if (!Number.isFinite(ms)) fail("INVALID_FIELD", `deadline 不是合法时间：${String(input.deadline)}`);
    deadline = new Date(ms).toISOString();
  }

  let atRisk = null;
  const rawAtRisk = input.atRisk ?? input.at_risk;
  if (rawAtRisk === undefined || rawAtRisk === null || rawAtRisk === "") {
    missing.push("atRisk");
  } else {
    const n = Number(rawAtRisk);
    if (!Number.isFinite(n) || n < 0) {
      fail("INVALID_FIELD", `atRisk 必须是 >= 0 的数字：${String(rawAtRisk)}`);
    }
    atRisk = n;
  }

  const executorKind = optionalText(input.executorKind ?? input.executor_kind, "executorKind");
  const sourceId = optionalText(input.sourceId ?? input.source_id, "sourceId");

  const checks = {
    deliver: deliver.length > 0,
    refuse: refuse.length > 0,
    criteria: criteria.length > 0,
    counterCases: criteria.length > 0 && rejectedCriteria.length === 0,
    deadline: deadline !== null,
    atRisk: atRisk !== null,
  };
  const uniqueMissing = [...new Set(missing)];
  const onlyCounterCases =
    rejectedCriteria.length > 0 &&
    uniqueMissing.every((item) => /^criteria\[\d+\]\.counterCase$/.test(item));

  if (uniqueMissing.length > 0) {
    const code = onlyCounterCases ? "COUNTERCASE_REQUIRED" : "COMMITMENT_DRAFT_INCOMPLETE";
    const rejectedNames = rejectedCriteria.map((item) => `${item.criterion}(counterCase)`).join("、");
    return {
      ok: false,
      status: "refused",
      code,
      schema: SCHEMA,
      missing: uniqueMissing,
      rejectedCriteria,
      checks,
      draft: null,
      report:
        `承诺草案未通过审定，拒绝立契；缺项：${uniqueMissing.join("、")}` +
        (rejectedNames ? `；写不出 counterCase 的判据：${rejectedNames}` : ""),
    };
  }

  const draft = {
    schema: DRAFT_SCHEMA,
    deliver,
    refuse,
    criteria,
    deadline,
    atRisk,
  };
  if (executorKind !== undefined) draft.executorKind = executorKind;
  if (sourceId !== undefined) draft.sourceId = sourceId;

  return {
    ok: true,
    status: "approved",
    code: null,
    schema: SCHEMA,
    missing: [],
    rejectedCriteria: [],
    checks,
    draft,
    report:
      "承诺草案通过审定：deliver/refuse 正反两面齐备、每条判据带 counterCase、期限与在险额必填。",
  };
}

/**
 * 审定并立契：审定通过 → 登记进 commitment-ledger（cm-* 内容寻址，同内容幂等）。
 * 审定不通过 → refused（issued:false），账本原样不变。
 */
export function issueCommitment(ledgerInput, draftInput, opts = {}) {
  const ledger = normalizeLedger(ledgerInput);
  const review = reviewDraft(draftInput);
  if (!review.ok) {
    return {
      ok: false,
      status: "refused",
      code: review.code,
      schema: SCHEMA,
      missing: review.missing,
      rejectedCriteria: review.rejectedCriteria,
      checks: review.checks,
      issued: false,
      added: false,
      commitmentId: null,
      commitment: null,
      criteria: [],
      counts: countsOf(ledger),
      ledger,
      ledgerChanged: false,
      review,
      report: review.report,
    };
  }

  let res;
  try {
    res = registerCommitment(ledger, review.draft, { now: opts.now });
  } catch (err) {
    if (err instanceof CommitmentLedgerError) {
      fail(err.code, err.message, { cause: err });
    }
    throw err;
  }
  return {
    ok: true,
    status: "issued",
    code: null,
    schema: SCHEMA,
    issued: true,
    added: res.added,
    duplicate: !res.added,
    commitmentId: res.record.id,
    commitment: res.record,
    criteria: res.criteria ?? [],
    counts: countsOf(res.ledger),
    ledger: res.ledger,
    ledgerChanged: res.added,
    review,
    report: res.added
      ? `承诺已审定并立契：${res.record.id}`
      : `同内容承诺已存在，返回原记录（幂等）：${res.record.id}`,
  };
}

function snapshotCommitment(ledger, id) {
  const c = ledger.commitments.find((item) => item && item.id === id);
  if (!c) return null;
  const latestByName = new Map();
  for (const cr of ledger.criteria) {
    if (!cr || cr.commitmentId !== id || typeof cr.criterion !== "string") continue;
    const cur = latestByName.get(cr.criterion);
    if (!cur || Number(cr.version) > Number(cur.version)) latestByName.set(cr.criterion, cr);
  }
  const criteria = [...latestByName.values()]
    .sort((a, b) => a.criterion.localeCompare(b.criterion))
    .map((cr) => {
      const out = { criterion: cr.criterion, version: cr.version, kind: cr.kind };
      if (cr.statement !== undefined) out.statement = cr.statement;
      if (cr.counterCase !== undefined) out.counterCase = cr.counterCase;
      return out;
    });
  const verdicts = ledger.verdicts
    .filter((v) => v && v.commitmentId === id)
    .map((v) => ({
      ...v,
      criterionVersions: v.criterionVersions ? { ...v.criterionVersions } : {},
      evidence: Array.isArray(v.evidence) ? [...v.evidence] : [],
      missing: Array.isArray(v.missing) ? [...v.missing] : [],
      staleReasons: Array.isArray(v.staleReasons) ? [...v.staleReasons] : [],
    }));
  const out = {
    id: c.id,
    deliver: Array.isArray(c.deliver) ? [...c.deliver] : [],
    refuse: Array.isArray(c.refuse) ? [...c.refuse] : [],
    criteria,
    criteriaVersion: { ...(c.criteriaVersion ?? {}) },
    deadline: c.deadline,
    atRisk: c.atRisk,
    createdAt: c.createdAt,
    verdicts,
  };
  if (c.executorKind !== undefined) out.executorKind = c.executorKind;
  if (c.sourceId !== undefined) out.sourceId = c.sourceId;
  return out;
}

/**
 * 承诺发出后尝试改判据/条款 → 一律拒绝，提示「想换判据 = 重新立一份承诺」；
 * 不修改账本，原承诺带原判据与原裁决原样留存（original 快照）。
 */
export function amendCommitment(ledgerInput, input = {}) {
  const ledger = normalizeLedger(ledgerInput);
  if (!isPlainObject(input)) fail("INVALID_FIELD", "修改请求必须是对象");
  const commitmentId = trimmed(input.commitmentId ?? input.commitment_id ?? input.id);
  if (commitmentId === "") fail("INVALID_FIELD", "commitmentId 不能为空");
  const original = snapshotCommitment(ledger, commitmentId);
  if (!original) fail("COMMITMENT_NOT_FOUND", `承诺不存在：${commitmentId}`);

  const patch = isPlainObject(input.changes)
    ? input.changes
    : isPlainObject(input.patch)
      ? input.patch
      : input;
  const keys = ["deliver", "refuse", "criteria", "deadline", "atRisk", "at_risk"].filter((key) =>
    Object.hasOwn(patch, key),
  );
  if (keys.length === 0) {
    fail("INVALID_FIELD", "修改请求必须包含 deliver/refuse/criteria/deadline/atRisk 之一");
  }
  const touchesCriteria = Object.hasOwn(patch, "criteria");
  const code = touchesCriteria ? "CRITERIA_FROZEN_AFTER_ISSUE" : "COMMITMENT_FROZEN_AFTER_ISSUE";
  const message =
    `${IMMUTABLE_PROMPT}（承诺 ${commitmentId} 已发出，判据与条款冻结，不可原地修改；` +
    "老承诺带原判据与裁决留存。要换判据请重新立一份新承诺。）";

  return {
    ok: false,
    status: "rejected",
    code,
    schema: SCHEMA,
    message,
    hint: IMMUTABLE_PROMPT,
    requiresNewCommitment: true,
    rejected: true,
    commitmentId,
    requested: keys,
    ledgerChanged: false,
    original,
    ledger,
    report: message,
  };
}

function sameCommitmentCore(snapshot, draft) {
  const normDef = (c) => ({
    criterion: c.criterion,
    version: c.version ?? 1,
    kind: c.kind,
    ...(c.statement !== undefined ? { statement: c.statement } : {}),
    ...(c.counterCase !== undefined ? { counterCase: c.counterCase } : {}),
  });
  const key = (value) => JSON.stringify(value);
  return (
    key(snapshot.deliver) === key(draft.deliver) &&
    key(snapshot.refuse) === key(draft.refuse) &&
    key(snapshot.deadline) === key(draft.deadline) &&
    key(snapshot.atRisk) === key(draft.atRisk) &&
    key(snapshot.criteria.map(normDef).sort((a, b) => a.criterion.localeCompare(b.criterion))) ===
      key(
        [...draft.criteria]
          .map(normDef)
          .sort((a, b) => a.criterion.localeCompare(b.criterion)),
      )
  );
}

/**
 * 重新立一份承诺（换判据的唯一路径）：新草案审定通过后以新 cm-* 入账；
 * 老承诺不被改写，带原判据与原裁决一起留存；草案与原承诺完全相同 → 拒绝（未换判据）。
 */
export function restateCommitment(ledgerInput, input = {}, opts = {}) {
  const ledger = normalizeLedger(ledgerInput);
  if (!isPlainObject(input)) fail("INVALID_FIELD", "重新立契输入必须是对象");
  const supersedes = trimmed(input.supersedes ?? input.oldCommitmentId ?? input.commitmentId);
  if (supersedes === "") fail("INVALID_FIELD", "supersedes（老承诺 id）不能为空");
  const original = snapshotCommitment(ledger, supersedes);
  if (!original) fail("COMMITMENT_NOT_FOUND", `老承诺不存在：${supersedes}`);

  const review = reviewDraft(input.draft ?? input.commitment ?? input);
  if (!review.ok) {
    return {
      ok: false,
      status: "refused",
      code: review.code,
      schema: SCHEMA,
      missing: review.missing,
      rejectedCriteria: review.rejectedCriteria,
      checks: review.checks,
      restated: false,
      added: false,
      supersedes,
      oldCommitmentId: supersedes,
      newCommitmentId: null,
      commitmentId: null,
      commitment: null,
      oldCommitment: original,
      counts: countsOf(ledger),
      ledger,
      ledgerChanged: false,
      report: review.report,
    };
  }
  if (sameCommitmentCore(original, review.draft)) {
    fail(
      "RESTATE_NOT_CHANGED",
      `新草案与老承诺 ${supersedes} 完全相同，未产生新承诺；${IMMUTABLE_PROMPT}需给出不同判据或条款`,
    );
  }

  let res;
  try {
    res = registerCommitment(ledger, review.draft, { now: opts.now });
  } catch (err) {
    if (err instanceof CommitmentLedgerError) {
      fail(err.code, err.message, { cause: err });
    }
    throw err;
  }
  return {
    ok: true,
    status: "restated",
    code: null,
    schema: SCHEMA,
    restated: true,
    added: res.added,
    duplicate: !res.added,
    supersedes,
    oldCommitmentId: supersedes,
    newCommitmentId: res.record.id,
    commitmentId: res.record.id,
    commitment: res.record,
    oldCommitment: snapshotCommitment(ledger, supersedes),
    retainedOldCommitment: snapshotCommitment(res.ledger, supersedes),
    criteria: res.criteria ?? [],
    counts: countsOf(res.ledger),
    ledger: res.ledger,
    ledgerChanged: res.added,
    report:
      `已按「${IMMUTABLE_PROMPT}」重新立契：新承诺 ${res.record.id}；` +
      `老承诺 ${supersedes} 带原判据与裁决留存。`,
  };
}

/** 读面辅助：返回承诺快照（含原判据与裁决），不存在返回 null。 */
export function commitmentSnapshot(ledgerInput, commitmentId) {
  const ledger = normalizeLedger(ledgerInput);
  const id = trimmed(commitmentId);
  if (id === "") fail("INVALID_FIELD", "commitmentId 不能为空");
  return snapshotCommitment(ledger, id);
}

export { emptyLedger };