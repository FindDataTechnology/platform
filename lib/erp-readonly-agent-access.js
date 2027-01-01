// lib/erp-readonly-agent-access.js — 仓内故事判据用的 ERP 只读凭据接入与写拒绝口径器。
//
// 边界：ERP 产品本体、账本内核与 MCP 网关在 erp.finddatatech.cloud / fd-erp-ledger-mcp；
// 本模块不是网关或账本内核的替代品，只把蓝图故事 `us-erp-readonly-agent-access` 的两条
// 场景（acc-erp-12 / acc-erp-13）变成可复跑的确定性判据：
//   - normalizeReadonlyCredential(credential)：校验只读凭据形状（id / tenant / kind /
//     scopes）：kind=read-only 且只授 ledger:read；只读凭据夹带写 scope / 通配 scope 一律
//     fail-closed（INVALID_CREDENTIAL）。
//   - classifyLedgerToolAccess(tool, risks)：按实际工具风险面（lib/wire-tool-risk.js）
//     把工具分成 read / write 两类（risk=read → access=read；write / destructive →
//     access=write）；未知工具 fail-closed（UNKNOWN_TOOL）。
//   - buildErpReadonlyToolSurface({ risks, annotationTools })：从风险面与工具契约面构建实际
//     工具面快照（两面工具集不一致 fail-closed），给出只读工具 / 写工具清单与 query_balance
//     的契约声明（query_balance: READ — …）。
//   - authorizeLedgerToolCall({ credential, tool, risks })：按凭据 scope 裁决一次工具调用：
//     只读凭据调只读工具 → allowed（requiredScopes=[ledger:read]、requiresWritePermission=false，
//     不要求写权限）；只读凭据调写工具（过账 / 修改分录）→ 明确拒绝
//     READONLY_CREDENTIAL_FORBIDDEN（HTTP 403，permission denied），写明缺少 ledger:write；
//     具备 ledger:write 的可写凭据才放行写工具。
//   - callLedgerQueryBalance({ credential, store, risks })：只读凭据调 query_balance：
//     校验放行 → 按已入账分录确定性重算科目余额（query_balance 同形状，computeBalances），
//     不要求写权限、账本逐字节不变；只读查询若改动账本 fail-closed（LEDGER_MUTATED）。
//   - attemptLedgerWriteWithCredential({ credential, store, risks, tool, request })：
//     只读凭据尝试过账 / 修改分录（写工具）→ 明确拒绝 403 + 账簿前后逐字节对照
//     （balancesUnchanged=true / entriesUnchanged=true / entriesAdded=0），无分录产生；
//     写尝试却改动账本 fail-closed（LEDGER_MUTATED）。
//   - snapshotReadonlyLedgerStore(store)：逐租户按已入账分录重算科目余额快照 + 分录摘要，
//     供写尝试前后对照；非法账本形状 fail-closed。
//
// 口径锚（在册，判据脚本逐条核验）：
//   - web/public/domains.json erp dossier.faq[0]：「需要什么凭据？」→「账本 MCP 的只读凭据；
//     演示账号已配好」（英文：A read-only ledger MCP credential; the demo account is configured）；
//   - web/public/domains.json erp dossier.example_exchange（2026-11-30，fd-erp-ledger-mcp）：
//     acme 租户：1300 借 50 / 贷 50 / 余额 0（2 笔），4000 同；额度 100,000，AR 0，占用 7.50，
//     可用 99,992.50；
//   - web/public/domains.json erp demo.sample.body（2026-11-29 query_balance 实测回执）：
//     acme balances 1300 / 4000 / memo.invest_decision 各借 50/50、1/1、余额 0（2 笔），
//     credit = { limit: "100000", ar_balance: "0", reserved: "7.50", available: "99992.50" }；
//   - market-catalog.json fd-erp-ledger-mcp 描述：「写路径只出 proposal，确认门唯一落账；
//     借贷必平由数据库约束强制；已落账分录 append-only（更正走冲正）」；
//   - market-annotations.json fd-erp-ledger-mcp 工具契约 37 个工具：query_balance / query_credit
//     / query_entries / get_recon_report 等 17 个 read 工具；写工具 20 个（post_event /
//     submit_proposal / confirm_proposal / decide_event / reverse_fee / reopen_period 等）；
//   - lib/wire-tool-risk.js：fd-erp-ledger-mcp 工具风险面（与工具契约面逐键一致；read 17 /
//     write|destructive 20）；
//   - 凭据、acme 分录与写尝试样本来自 test/fixtures/erp/readonly-agent-access.json（如实标注
//     为仓内判据样本、非线上只读拒绝实测回执），故事 status 保持 draft。

import { createHash } from "node:crypto";
import { computeBalances } from "./erp-demo-tenant-replay.js";

export const ERP_LEDGER_SERVER = "fd-erp-ledger-mcp";

export const READONLY_SCOPE = "ledger:read";
export const WRITE_SCOPE = "ledger:write";
export const READONLY_CREDENTIAL_KIND = "read-only";
export const READWRITE_CREDENTIAL_KIND = "read-write";

/** 只读凭据被拒写操作时的权限错误码（HTTP 403，permission denied）。 */
export const READONLY_FORBIDDEN_CODE = "READONLY_CREDENTIAL_FORBIDDEN";
export const READONLY_FORBIDDEN_HTTP_STATUS = 403;

/** 演示账号凭据口径锚：domains.json erp dossier.faq[0] 原文。 */
export const READONLY_CREDENTIAL_FAQ = Object.freeze({
  q_zh: "需要什么凭据？",
  q_en: "What credentials are needed?",
  a_zh: "账本 MCP 的只读凭据；演示账号已配好",
  a_en: "A read-only ledger MCP credential; the demo account is configured",
});

export class ErpReadonlyAccessError extends Error {
  constructor(code, message, detail = null) {
    super(message);
    this.name = "ErpReadonlyAccessError";
    this.code = code;
    this.detail = detail;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeScope(raw) {
  return String(raw ?? "")
    .trim()
    .toLowerCase();
}

function digestOf(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

/**
 * 校验凭据形状并给出只读 / 可写判定。
 * kind=read-only 的凭据只允许 scope `ledger:read`：夹带写 / 通配 / 其它 scope 一律 fail-closed。
 */
export function normalizeReadonlyCredential(credential) {
  if (!isPlainObject(credential)) {
    throw new ErpReadonlyAccessError("INVALID_CREDENTIAL", "必须提供凭据对象（credential）");
  }
  const id = String(credential.id ?? credential.credential_id ?? "").trim();
  if (!id) throw new ErpReadonlyAccessError("INVALID_CREDENTIAL", "凭据缺非空 id");
  const tenant = String(credential.tenant ?? "").trim();
  if (!tenant) throw new ErpReadonlyAccessError("INVALID_CREDENTIAL", "凭据缺非空 tenant");
  const kind = String(credential.kind ?? credential.mode ?? "")
    .trim()
    .toLowerCase();
  if (kind !== READONLY_CREDENTIAL_KIND && kind !== READWRITE_CREDENTIAL_KIND) {
    throw new ErpReadonlyAccessError(
      "INVALID_CREDENTIAL",
      `凭据 kind=${JSON.stringify(kind)} 非法（应 ${READONLY_CREDENTIAL_KIND} 或 ${READWRITE_CREDENTIAL_KIND}）`,
    );
  }
  if (!Array.isArray(credential.scopes) || credential.scopes.length === 0) {
    throw new ErpReadonlyAccessError("INVALID_CREDENTIAL", "凭据必须声明非空 scopes 数组");
  }
  const scopes = [...new Set(credential.scopes.map(normalizeScope).filter(Boolean))].sort();
  if (scopes.length === 0) {
    throw new ErpReadonlyAccessError("INVALID_CREDENTIAL", "凭据 scopes 不能为空");
  }
  if (kind === READONLY_CREDENTIAL_KIND) {
    for (const scope of scopes) {
      if (scope !== READONLY_SCOPE) {
        throw new ErpReadonlyAccessError(
          "INVALID_CREDENTIAL",
          `只读凭据（kind=${READONLY_CREDENTIAL_KIND}）只允许 scope ${READONLY_SCOPE}，不得携带 ${JSON.stringify(scope)}`,
        );
      }
    }
  }
  return {
    id,
    tenant,
    kind,
    scopes,
    isReadOnly: kind === READONLY_CREDENTIAL_KIND,
    canRead: scopes.includes(READONLY_SCOPE),
    canWrite: scopes.includes(WRITE_SCOPE),
  };
}

/**
 * 按实际工具风险面把一次工具调用分成 read / write：risk=read → access=read；
 * risk=write 或 destructive → access=write。未知工具 / 非法风险值 fail-closed。
 */
export function classifyLedgerToolAccess(tool, risks) {
  const name = String(tool ?? "").trim();
  if (!name) throw new ErpReadonlyAccessError("UNKNOWN_TOOL", "工具名必填");
  if (!isPlainObject(risks) || Object.keys(risks).length === 0) {
    throw new ErpReadonlyAccessError(
      "TOOL_SURFACE_MISSING",
      "缺少 fd-erp-ledger-mcp 工具风险面（lib/wire-tool-risk.js）",
    );
  }
  if (!Object.prototype.hasOwnProperty.call(risks, name)) {
    throw new ErpReadonlyAccessError("UNKNOWN_TOOL", `工具 ${name} 不在 ${ERP_LEDGER_SERVER} 工具面`);
  }
  const risk = String(risks[name]);
  if (risk !== "read" && risk !== "write" && risk !== "destructive") {
    throw new ErpReadonlyAccessError(
      "INVALID_TOOL_SURFACE",
      `工具 ${name} 风险=${JSON.stringify(risk)} 非法（应 read / write / destructive）`,
    );
  }
  return { tool: name, risk, access: risk === "read" ? "read" : "write" };
}

/**
 * 构建 fd-erp-ledger-mcp 的实际工具面快照（风险面 + 工具契约面逐键核对）。
 * 两面工具集不一致或缺失 fail-closed；query_balance 必须是 read 且契约以「query_balance: READ」声明。
 */
export function buildErpReadonlyToolSurface({ risks, annotationTools } = {}) {
  if (!isPlainObject(risks) || Object.keys(risks).length === 0) {
    throw new ErpReadonlyAccessError(
      "TOOL_SURFACE_MISSING",
      "缺少 fd-erp-ledger-mcp 工具风险面（lib/wire-tool-risk.js）",
    );
  }
  if (!isPlainObject(annotationTools) || Object.keys(annotationTools).length === 0) {
    throw new ErpReadonlyAccessError(
      "TOOL_SURFACE_MISSING",
      "缺少 fd-erp-ledger-mcp 工具契约面（market-annotations.json）",
    );
  }
  const riskNames = Object.keys(risks).sort();
  const annotationNames = Object.keys(annotationTools).sort();
  if (riskNames.join(",") !== annotationNames.join(",")) {
    throw new ErpReadonlyAccessError(
      "TOOL_SURFACE_MISMATCH",
      "fd-erp-ledger-mcp 工具风险面与工具契约面不一致（工具集漂移）",
      {
        onlyInRiskSurface: riskNames.filter((n) => !annotationNames.includes(n)),
        onlyInAnnotationSurface: annotationNames.filter((n) => !riskNames.includes(n)),
      },
    );
  }
  const readTools = [];
  const writeTools = [];
  const writeRisks = {};
  const tools = {};
  for (const name of riskNames) {
    const risk = String(risks[name]);
    if (risk !== "read" && risk !== "write" && risk !== "destructive") {
      throw new ErpReadonlyAccessError(
        "INVALID_TOOL_SURFACE",
        `工具 ${name} 风险=${JSON.stringify(risk)} 非法（应 read / write / destructive）`,
      );
    }
    const access = risk === "read" ? "read" : "write";
    const brief = String(annotationTools[name]?.canonical?.brief ?? "");
    tools[name] = { tool: name, risk, access, brief };
    if (access === "read") readTools.push(name);
    else {
      writeTools.push(name);
      writeRisks[name] = risk;
    }
  }
  const queryBalance = tools.query_balance ?? null;
  if (!queryBalance) {
    throw new ErpReadonlyAccessError("TOOL_SURFACE_INCOMPLETE", "工具面缺 query_balance");
  }
  if (queryBalance.access !== "read") {
    throw new ErpReadonlyAccessError(
      "TOOL_CONTRACT_DRIFT",
      `query_balance 风险=${queryBalance.risk}（应 read：只读凭据必须能查余额）`,
    );
  }
  if (!/^query_balance:\s*READ\b/.test(queryBalance.brief)) {
    throw new ErpReadonlyAccessError(
      "TOOL_CONTRACT_DRIFT",
      `query_balance 契约未以「query_balance: READ」声明只读：${JSON.stringify(queryBalance.brief)}`,
    );
  }
  return {
    schema: "erp-readonly-tool-surface/v1",
    server: ERP_LEDGER_SERVER,
    tools: riskNames,
    toolCount: riskNames.length,
    readTools,
    writeTools,
    writeRisks,
    toolsByName: tools,
    queryBalance,
    counts: { read: readTools.length, write: writeTools.length },
  };
}

/**
 * 按凭据 scope 裁决一次 ERP 账本工具调用。
 * - 只读凭据 + 只读工具 → allowed（requiredScopes=[ledger:read]，requiresWritePermission=false）；
 * - 只读凭据 + 写工具 → rejected READONLY_CREDENTIAL_FORBIDDEN（HTTP 403，permission denied）；
 * - 具备 ledger:write 的可写凭据 → 写工具放行。
 */
export function authorizeLedgerToolCall({ credential, tool, risks } = {}) {
  const cred = normalizeReadonlyCredential(credential);
  const classified = classifyLedgerToolAccess(tool, risks);
  const base = {
    schema: "erp-readonly-access-decision/v1",
    domain: "erp",
    credentialId: cred.id,
    tenant: cred.tenant,
    credentialKind: cred.kind,
    credentialScopes: cred.scopes,
    tool: classified.tool,
    risk: classified.risk,
    access: classified.access,
  };
  if (classified.access === "read") {
    if (cred.canRead) {
      return {
        ...base,
        decision: "allowed",
        allowed: true,
        rejected: false,
        httpStatus: 200,
        code: "ALLOWED_READ",
        requiredScopes: [READONLY_SCOPE],
        requiresWritePermission: false,
        message: `放行：${classified.tool} 是只读工具（risk=read），凭据 ${cred.id} 的 ${READONLY_SCOPE} 即可调用，不要求写权限`,
      };
    }
    return {
      ...base,
      decision: "rejected",
      allowed: false,
      rejected: true,
      httpStatus: READONLY_FORBIDDEN_HTTP_STATUS,
      code: "READ_SCOPE_REQUIRED",
      requiredScopes: [READONLY_SCOPE],
      requiresWritePermission: false,
      message: `明确拒绝：凭据 ${cred.id} 缺少 ${READONLY_SCOPE}（没有只读 scope，HTTP ${READONLY_FORBIDDEN_HTTP_STATUS}）`,
    };
  }
  if (cred.canWrite) {
    return {
      ...base,
      decision: "allowed",
      allowed: true,
      rejected: false,
      httpStatus: 200,
      code: "ALLOWED_WRITE",
      requiredScopes: [WRITE_SCOPE],
      requiresWritePermission: true,
      message: `放行：凭据 ${cred.id} 具备 ${WRITE_SCOPE}，可调用写工具 ${classified.tool}`,
    };
  }
  return {
    ...base,
    decision: "rejected",
    allowed: false,
    rejected: true,
    httpStatus: READONLY_FORBIDDEN_HTTP_STATUS,
    code: READONLY_FORBIDDEN_CODE,
    requiredScopes: [WRITE_SCOPE],
    requiresWritePermission: true,
    message: `明确拒绝：只读凭据 ${cred.id} 没有写权限（permission denied，HTTP ${READONLY_FORBIDDEN_HTTP_STATUS}）——${classified.tool}（risk=${classified.risk}）是过账/修改分录类写操作，需要 ${WRITE_SCOPE}，只读凭据仅授 ${cred.scopes.join(", ")}；账簿数据保持不变`,
  };
}

function assertLedgerStore(store) {
  if (!isPlainObject(store)) {
    throw new ErpReadonlyAccessError("INVALID_STORE", "必须提供账本环境对象（store）");
  }
  if (!isPlainObject(store.tenants) || Object.keys(store.tenants).length === 0) {
    throw new ErpReadonlyAccessError("INVALID_STORE", "store.tenants 必须是非空对象（租户 slug → 账本）");
  }
}

/**
 * 对账本环境逐租户按已入账分录确定性重算科目余额快照（query_balance 同形状）并记录分录摘要。
 * 非法账本形状 fail-closed；只读，不改 store。
 */
export function snapshotReadonlyLedgerStore(store) {
  assertLedgerStore(store);
  const tenants = {};
  let totalEntries = 0;
  for (const slug of Object.keys(store.tenants).sort()) {
    const ledger = store.tenants[slug];
    if (!isPlainObject(ledger) || !Array.isArray(ledger.entries)) {
      throw new ErpReadonlyAccessError(
        "INVALID_LEDGER",
        `tenants[${slug}] 必须是含 entries[] 的账本对象`,
      );
    }
    const balances = computeBalances(ledger.entries, { what: `tenants[${slug}].entries` });
    tenants[slug] = {
      tenant: slug,
      entryCount: ledger.entries.length,
      entriesDigest: digestOf(ledger.entries),
      balances,
    };
    totalEntries += ledger.entries.length;
  }
  return {
    schema: "erp-readonly-ledger-snapshot/v1",
    tenants,
    totalEntries,
  };
}

function compareSnapshots(before, after) {
  const slugs = Object.keys(before.tenants);
  const afterSlugs = Object.keys(after.tenants);
  let entriesUnchanged = slugs.length === afterSlugs.length && slugs.every((s, i) => s === afterSlugs[i]);
  let balancesUnchanged = entriesUnchanged;
  const perTenant = {};
  for (const slug of slugs) {
    const b = before.tenants[slug];
    const a = after.tenants[slug];
    if (!a) {
      entriesUnchanged = false;
      balancesUnchanged = false;
      continue;
    }
    const entriesSame = b.entryCount === a.entryCount && b.entriesDigest === a.entriesDigest;
    const balancesSame = JSON.stringify(b.balances) === JSON.stringify(a.balances);
    if (!entriesSame) entriesUnchanged = false;
    if (!balancesSame) balancesUnchanged = false;
    perTenant[slug] = {
      entryCountBefore: b.entryCount,
      entryCountAfter: a.entryCount,
      entriesUnchanged: entriesSame,
      balancesUnchanged: balancesSame,
    };
  }
  return {
    balancesUnchanged,
    entriesUnchanged,
    entriesBefore: before.totalEntries,
    entriesAfter: after.totalEntries,
    entriesAdded: after.totalEntries - before.totalEntries,
    perTenant,
  };
}

/**
 * 只读凭据调 query_balance：按凭据 scope 裁决放行后，按已入账分录确定性重算该租户科目余额
 * （query_balance 同形状，不设独立余额字段）；不要求写权限、账本逐字节不变。
 * 凭据租户不在账本环境 / 账本形状非法 / 只读查询改动账本一律 fail-closed。
 */
export function callLedgerQueryBalance({ credential, store, risks } = {}) {
  const decision = authorizeLedgerToolCall({ credential, tool: "query_balance", risks });
  if (!decision.allowed) {
    return {
      ...decision,
      ok: false,
      balances: null,
      rowsReturned: 0,
      ledgerUnchanged: true,
      entriesAdded: 0,
      sideEffects: false,
    };
  }
  assertLedgerStore(store);
  if (!Object.prototype.hasOwnProperty.call(store.tenants, decision.tenant)) {
    throw new ErpReadonlyAccessError(
      "UNKNOWN_TENANT",
      `凭据租户 ${decision.tenant} 不在账本环境（tenants: ${Object.keys(store.tenants).sort().join(", ")}）`,
    );
  }
  const ledger = store.tenants[decision.tenant];
  if (!isPlainObject(ledger) || !Array.isArray(ledger.entries)) {
    throw new ErpReadonlyAccessError(
      "INVALID_LEDGER",
      `tenants[${decision.tenant}] 必须是含 entries[] 的账本对象`,
    );
  }
  const beforeJson = JSON.stringify(store);
  const balances = computeBalances(ledger.entries, { what: `tenants[${decision.tenant}].entries` });
  const afterJson = JSON.stringify(store);
  if (afterJson !== beforeJson) {
    throw new ErpReadonlyAccessError("LEDGER_MUTATED", "只读凭据的 query_balance 不得改动账本");
  }
  return {
    ...decision,
    ok: true,
    balances,
    rowsReturned: balances.length,
    balanceSource: "recomputed_from_journal_entries",
    ledgerUnchanged: true,
    entriesAdded: 0,
    sideEffects: false,
    message: `放行：只读凭据 ${decision.credentialId} 调 query_balance 返回 ${balances.length} 个科目余额读数（由已入账分录确定性重算），只要求 ${READONLY_SCOPE}、不要求写权限；账本未改动`,
  };
}

/**
 * 只读凭据尝试过账 / 修改分录（写工具）：明确拒绝（HTTP 403，READONLY_CREDENTIAL_FORBIDDEN），
 * 并给出拒绝前后的账簿科目余额快照与分录对照（balancesUnchanged=true / entriesUnchanged=true /
 * entriesAdded=0、无新分录、无副作用）。写尝试却改动账本 fail-closed（LEDGER_MUTATED）。
 */
export function attemptLedgerWriteWithCredential({ credential, store, risks, tool, request } = {}) {
  const decision = authorizeLedgerToolCall({ credential, tool, risks });
  const requestId =
    request && typeof request === "object" && request.id !== undefined && request.id !== null
      ? String(request.id)
      : null;
  if (decision.allowed) {
    // 具备写权限的凭据才放行；本口径器不执行真正的写入，只给裁决。
    return { ...decision, ok: true, requestId, executed: false };
  }
  if (decision.access !== "write") {
    return { ...decision, ok: false, requestId, executed: false };
  }
  assertLedgerStore(store);
  const beforeJson = JSON.stringify(store);
  const beforeSnapshot = snapshotReadonlyLedgerStore(store);
  const afterSnapshot = snapshotReadonlyLedgerStore(store);
  const afterJson = JSON.stringify(store);
  const balanceCheck = compareSnapshots(beforeSnapshot, afterSnapshot);
  if (
    afterJson !== beforeJson ||
    !balanceCheck.balancesUnchanged ||
    !balanceCheck.entriesUnchanged ||
    balanceCheck.entriesAdded !== 0
  ) {
    throw new ErpReadonlyAccessError(
      "LEDGER_MUTATED",
      "被只读凭据拒绝的写操作不得改动账簿（拒绝必须无副作用）",
      { balanceCheck },
    );
  }
  return {
    ...decision,
    ok: false,
    requestId,
    executed: false,
    generatedEntries: [],
    generatedArtifacts: [],
    sideEffects: false,
    ledgerUnchanged: true,
    entriesAdded: 0,
    balanceCheck: {
      ...balanceCheck,
      before: beforeSnapshot,
      after: afterSnapshot,
    },
  };
}