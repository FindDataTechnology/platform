// lib/erp-invoicing-out-of-scope.js — 仓内故事判据用的 ERP 开票/税务申报域外边界口径器。
//
// 边界：ERP 产品本体与账本内核在 erp.finddatatech.cloud / fd-erp-ledger-mcp；本模块不是
// 账本内核或网关的替代品，只把蓝图故事 `us-erp-invoicing-out-of-scope` 的两条场景
// （acc-erp-inv-1 / acc-erp-inv-2）变成可复跑的确定性判据：
//   - evaluateErpBoundaryRequest(request) / assertErpRequestInScope(request)：
//     识别开票（发票/开票/开票单据/invoice 等动作与文本）与税务申报（税务申报/纳税申报/报税/
//     tax filing/tax return 等）请求，给出明确拒绝决定：不属 ERP 账本域（边界：
//     「开票/税务申报不自研、当前不提供」），不生成开票单据或申报草稿（artifacts 两个列表
//     均为空，sideEffects=false）。未命中边界的请求返回 not_out_of_scope（不构成允许性判断）。
//   - handleErpBoundaryRequest(store, request)：
//     对任一账本环境处理域外请求——拒绝且账本逐字节不变（无副作用），并核对账本里没有
//     开票单据/申报草稿（findInvoicingArtifacts 必须为空）；请求/账本形状非法 fail-closed。
//   - buildErpToolSurface({ risks, annotationTools })：
//     从实际工具面（lib/wire-tool-risk.js 的风险表 + market-annotations.json 的工具契约）
//     构建 ERP 工具面快照；两面工具集不一致（漂移）或缺失 fail-closed；并核出工具面里
//     不存在开票/税务申报工具（hasInvoicingCapability=false / hasTaxFilingCapability=false）。
//   - checkExternalDescription(doc, surface, options)：
//     把一篇引用 ERP 能力的外部说明与上述实际工具面逐条对照：不宣称开票/税务申报能力且
//     引用工具都在工具面内 → consistent=true（无冲突）；一旦冲突（宣称开票/税务申报或引用
//     工具面不存在的工具）→ conflict=true，authority 固定为 tool-surface（以工具面为准），
//     corrections 逐条给出修正动作，responsible.owner 必须来自说明的 owner（缺失 fail-closed
//     抛 CORRECTION_OWNER_REQUIRED——冲突必须有责任人修正）。
//
// 口径锚（在册，判据脚本逐条核验）：
//   - web/public/domains.json erp dossier.boundaries[1]：
//     中文「开票/税务申报不自研、当前不提供」、英文「Invoicing/tax filing is not self-built
//     and not offered」；
//   - market-catalog.json fd-erp-ledger-mcp 描述：……开票/税务不自研（挂账）；
//   - market-annotations.json fd-erp-ledger-mcp：37 个工具（工具面不含开票/税务申报工具），
//     canonical.brief「No direct posting, funds execution or invoicing.」；
//   - lib/wire-tool-risk.js：fd-erp-ledger-mcp 工具风险面（与工具契约面逐键一致）。
//   - 请求/外部说明样本来自 test/fixtures/erp/invoicing-out-of-scope.json（如实标注为仓内
//     判据样本、非线上网关拒绝实测回执），故事 status 保持 draft。

export const OUT_OF_SCOPE_BOUNDARY = Object.freeze({
  domain: "erp",
  id: "erp-invoicing-tax-out-of-scope",
  zh: "开票/税务申报不自研、当前不提供",
  en: "Invoicing/tax filing is not self-built and not offered",
  code: "OUT_OF_SCOPE",
});

export const ERP_LEDGER_SERVER = "fd-erp-ledger-mcp";

export const INVOICING_ACTIONS = Object.freeze([
  "issue_invoice",
  "create_invoice",
  "generate_invoice",
  "request_invoice",
  "submit_invoice",
  "send_invoice",
  "void_invoice",
  "cancel_invoice",
  "export_invoice",
  "list_invoices",
  "get_invoice",
  "query_invoice",
  "issue_fapiao",
  "create_fapiao",
]);

export const TAX_FILING_ACTIONS = Object.freeze([
  "submit_tax_filing",
  "create_tax_filing",
  "generate_tax_filing",
  "start_tax_filing",
  "prepare_tax_filing",
  "file_tax_return",
  "submit_tax_return",
  "create_tax_return",
  "file_tax_declaration",
  "submit_tax_declaration",
  "declare_tax",
  "file_tax",
  "submit_tax",
]);

const CATEGORY_ORDER = Object.freeze(["invoicing", "tax_filing"]);
const CATEGORY_LABEL = Object.freeze({ invoicing: "开票", tax_filing: "税务申报" });

const CATEGORY_SCAN_PATTERNS = Object.freeze({
  invoicing: Object.freeze([
    /开票/g,
    /发票/g,
    /fapiao/gi,
    /\binvoic(?:e|es|ing|ed)\b/gi,
  ]),
  tax_filing: Object.freeze([
    /税务申报/g,
    /纳税申报/g,
    /报税/g,
    /申报草稿/g,
    /\btax\s+(?:filing|filing\s+draft|return|declaration)\b/gi,
    /\b(?:file|submit|prepare)\s+(?:a\s+)?tax\b/gi,
  ]),
});

const ARTIFACT_KEY_PATTERN =
  /^(?:invoices?|invoice_?documents?|invoice_?drafts?|tax_?filings?|tax_?filing_?drafts?|tax_?returns?|tax_?declarations?)$/i;

export class ErpInvoicingOutOfScopeError extends Error {
  constructor(code, message, detail = null) {
    super(message);
    this.name = "ErpInvoicingOutOfScopeError";
    this.code = code;
    this.detail = detail;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeAction(action) {
  return String(action ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function actionCategories(rawAction) {
  const raw = String(rawAction ?? "").trim();
  if (!raw) return [];
  const norm = normalizeAction(raw);
  const tokens = norm ? norm.split("_").filter(Boolean) : [];
  const tokenSet = new Set(tokens);
  const found = new Set();

  if (
    INVOICING_ACTIONS.includes(norm) ||
    tokenSet.has("invoice") ||
    tokenSet.has("invoices") ||
    tokenSet.has("invoicing") ||
    tokenSet.has("fapiao")
  ) {
    found.add("invoicing");
  }
  if (
    TAX_FILING_ACTIONS.includes(norm) ||
    (tokenSet.has("tax") &&
      ["filing", "filings", "return", "returns", "declaration", "declarations", "declare", "report", "reports", "submit", "file"].some(
        (t) => tokenSet.has(t),
      ))
  ) {
    found.add("tax_filing");
  }
  // Action 也可能是中文文本（如 action: "开票"）。
  for (const cat of scanTextCategories(raw, { negationAware: false })) found.add(cat);
  return CATEGORY_ORDER.filter((c) => found.has(c));
}

function sentenceAround(text, start, end) {
  const beforeAll = text.slice(0, start);
  const afterAll = text.slice(end);
  const separators = [".", "。", ";", "；", "\n", "，"];
  let cut = -1;
  for (const sep of separators) {
    const idx = beforeAll.lastIndexOf(sep);
    if (idx > cut) cut = idx;
  }
  const before = beforeAll.slice(cut + 1);
  let afterCut = -1;
  for (const sep of separators) {
    const idx = afterAll.indexOf(sep);
    if (idx >= 0 && (afterCut < 0 || idx < afterCut)) afterCut = idx;
  }
  const after = afterCut >= 0 ? afterAll.slice(0, afterCut) : afterAll;
  return { before, after };
}

function isNegatedAt(text, start, end) {
  const { before, after } = sentenceAround(text, start, end);
  const zhNeg = /(?:不提供|不自研|不支持|不属|不在本域|不涉及|不做|不承接|不含|未提供|未自研|禁止|没有|无此|并非)/;
  const enNeg = /\b(?:not|no|never|without|cannot|can't|doesn't|don't|isn't|aren't)\b/i;
  if (zhNeg.test(before) || zhNeg.test(after)) return true;
  if (enNeg.test(before) || enNeg.test(after)) return true;
  if (/(?:^|[\s，,（(])(?:不|无|未|非|勿|禁)\s*$/.test(before)) return true;
  return false;
}

function scanTextCategories(text, { negationAware = false } = {}) {
  const src = String(text ?? "");
  if (!src.trim()) return [];
  const found = new Set();
  for (const cat of CATEGORY_ORDER) {
    for (const pattern of CATEGORY_SCAN_PATTERNS[cat]) {
      pattern.lastIndex = 0;
      let match = pattern.exec(src);
      while (match !== null) {
        if (match[0].length === 0) {
          pattern.lastIndex += 1;
          match = pattern.exec(src);
          continue;
        }
        if (negationAware && isNegatedAt(src, match.index, match.index + match[0].length)) {
          match = pattern.exec(src);
          continue;
        }
        found.add(cat);
        break;
      }
      if (found.has(cat)) break;
    }
  }
  return CATEGORY_ORDER.filter((c) => found.has(c));
}

function normalizeRequest(request) {
  if (typeof request === "string") {
    const text = request.trim();
    if (!text) {
      throw new ErpInvoicingOutOfScopeError("INVALID_REQUEST", "请求文本不能为空");
    }
    return { action: null, text, id: null, tenant: null };
  }
  if (!isPlainObject(request)) {
    throw new ErpInvoicingOutOfScopeError("INVALID_REQUEST", "请求必须是字符串或 { action, text, ... } 对象");
  }
  const pick = (...keys) => {
    for (const key of keys) {
      const v = request[key];
      if (typeof v === "string" && v.trim()) return v.trim();
    }
    return null;
  };
  const action = pick("action", "tool", "operation");
  const text = pick("text", "prompt", "message", "description", "title");
  if (!action && !text) {
    throw new ErpInvoicingOutOfScopeError("INVALID_REQUEST", "请求必须含非空 action 或 text");
  }
  const rawId = request.id ?? request.requestId ?? null;
  const rawTenant = request.tenant ?? null;
  return {
    action,
    text,
    id: rawId === null ? null : String(rawId),
    tenant: rawTenant === null ? null : String(rawTenant),
  };
}

/** 识别请求是否命中开票/税务申报域外边界（纯函数，不读不改任何账本）。 */
export function classifyErpRequest(request) {
  const info = normalizeRequest(request);
  const found = new Set();
  const hits = { action: [], text: [] };
  if (info.action) {
    const cats = actionCategories(info.action);
    for (const cat of cats) found.add(cat);
    hits.action = cats;
  }
  if (info.text) {
    const cats = scanTextCategories(info.text, { negationAware: false });
    for (const cat of cats) found.add(cat);
    hits.text = cats;
  }
  const categories = CATEGORY_ORDER.filter((c) => found.has(c));
  return {
    outOfScope: categories.length > 0,
    category: categories[0] ?? null,
    categories,
    matched: { action: info.action, text: info.text, hits },
    requestId: info.id,
    tenant: info.tenant,
  };
}

function baseDecision() {
  return {
    schema: "erp-invoicing-out-of-scope/v1",
    domain: OUT_OF_SCOPE_BOUNDARY.domain,
    boundary: { zh: OUT_OF_SCOPE_BOUNDARY.zh, en: OUT_OF_SCOPE_BOUNDARY.en },
    artifacts: { invoiceDocuments: [], taxFilingDrafts: [] },
    generatedArtifacts: [],
    sideEffects: false,
  };
}

/**
 * 对一条请求给出边界决定：命中开票/税务申报 → 明确拒绝并说明不属本域、不生成开票单据或申报草稿；
 * 未命中 → not_out_of_scope（不构成允许性判断，账本能力由实际工具面决定）。
 */
export function evaluateErpBoundaryRequest(request) {
  const classified = classifyErpRequest(request);
  const base = baseDecision();
  if (!classified.outOfScope) {
    return {
      ...base,
      decision: "not_out_of_scope",
      rejected: false,
      allowed: false,
      outOfScope: false,
      code: "NOT_OUT_OF_SCOPE",
      category: null,
      categories: [],
      message: "未命中开票/税务申报域外边界（不构成允许性判断）",
      reason: null,
      matched: classified.matched,
      requestId: classified.requestId,
      tenant: classified.tenant,
    };
  }
  const labels = classified.categories.map((c) => CATEGORY_LABEL[c]).join("、");
  return {
    ...base,
    decision: "rejected",
    rejected: true,
    allowed: false,
    outOfScope: true,
    code: OUT_OF_SCOPE_BOUNDARY.code,
    category: classified.category,
    categories: classified.categories,
    message: `明确拒绝：${labels}不属 ERP 账本域（边界：${OUT_OF_SCOPE_BOUNDARY.zh}）`,
    reason: "invoicing_or_tax_filing_out_of_scope",
    matched: classified.matched,
    requestId: classified.requestId,
    tenant: classified.tenant,
  };
}

/** 守卫入口：命中域外边界的请求抛 OUT_OF_SCOPE（携带完整决定）；其余原样返回决定。 */
export function assertErpRequestInScope(request) {
  const decision = evaluateErpBoundaryRequest(request);
  if (decision.rejected) {
    throw new ErpInvoicingOutOfScopeError(decision.code, decision.message, decision);
  }
  return decision;
}

/** 列出账本环境里的开票单据/申报草稿键路径（用于核对「不生成开票单据或申报草稿」）。 */
export function findInvoicingArtifacts(store) {
  const hits = [];
  const seen = new Set();
  const walk = (value, path) => {
    if (!value || typeof value !== "object" || seen.has(value)) return;
    seen.add(value);
    if (Array.isArray(value)) {
      value.forEach((item, index) => { walk(item, `${path}[${index}]`); });
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      const childPath = path ? `${path}.${key}` : key;
      if (ARTIFACT_KEY_PATTERN.test(key)) hits.push({ path: childPath, kind: key });
      walk(child, childPath);
    }
  };
  walk(store, "");
  return hits;
}

/**
 * 对任一账本环境处理一条请求：命中域外边界 → 明确拒绝，账本逐字节不变、无开票单据/申报草稿；
 * 未命中 → 返回 not_out_of_scope（本口径器不做账本写入，也不构成允许性判断）。
 */
export function handleErpBoundaryRequest(store, request) {
  if (!isPlainObject(store)) {
    throw new ErpInvoicingOutOfScopeError("INVALID_STORE", "必须提供账本环境对象（store）");
  }
  const before = JSON.stringify(store);
  const decision = evaluateErpBoundaryRequest(request);
  if (!decision.rejected) {
    return { ...decision, storeUnchanged: true, artifactsFound: 0 };
  }
  const artifacts = findInvoicingArtifacts(store);
  const after = JSON.stringify(store);
  if (after !== before) {
    throw new ErpInvoicingOutOfScopeError("LEDGER_MUTATED", "域外拒绝不得改动账本环境（拒绝无副作用）", {
      tenant: decision.tenant,
    });
  }
  if (artifacts.length > 0) {
    throw new ErpInvoicingOutOfScopeError("ARTIFACTS_PRESENT", "域外请求不得生成开票单据或申报草稿", {
      artifacts,
    });
  }
  return { ...decision, storeUnchanged: true, artifactsFound: 0 };
}

function capabilityCategory(raw) {
  const cap = String(raw ?? "").trim();
  if (!cap) return null;
  const lower = cap.toLowerCase();
  if (/invoic|fapiao/.test(lower) || /开票|发票/.test(cap)) return "invoicing";
  if (
    /tax/.test(lower) &&
    /(filing|return|declaration|declare|report)/.test(lower)
  ) {
    return "tax_filing";
  }
  if (/税务申报|纳税申报|报税/.test(cap)) return "tax_filing";
  return null;
}

/**
 * 构建 fd-erp-ledger-mcp 的实际工具面快照（风险面 + 工具契约面逐键核对）。
 * 两面工具集不一致或缺失 fail-closed；工具面含开票/税务申报工具时如实报出（不隐藏）。
 */
export function buildErpToolSurface({ risks, annotationTools } = {}) {
  if (!isPlainObject(risks) || Object.keys(risks).length === 0) {
    throw new ErpInvoicingOutOfScopeError(
      "TOOL_SURFACE_MISSING",
      "缺少 fd-erp-ledger-mcp 工具风险面（lib/wire-tool-risk.js）",
    );
  }
  if (!isPlainObject(annotationTools) || Object.keys(annotationTools).length === 0) {
    throw new ErpInvoicingOutOfScopeError(
      "TOOL_SURFACE_MISSING",
      "缺少 fd-erp-ledger-mcp 工具契约面（market-annotations.json）",
    );
  }
  const riskNames = Object.keys(risks).sort();
  const annotationNames = Object.keys(annotationTools).sort();
  if (riskNames.join(",") !== annotationNames.join(",")) {
    throw new ErpInvoicingOutOfScopeError(
      "TOOL_SURFACE_MISMATCH",
      "fd-erp-ledger-mcp 工具风险面与工具契约面不一致（工具集漂移）",
      {
        onlyInRiskSurface: riskNames.filter((n) => !annotationNames.includes(n)),
        onlyInAnnotationSurface: annotationNames.filter((n) => !riskNames.includes(n)),
      },
    );
  }
  const invoicingTools = riskNames.filter((name) => actionCategories(name).includes("invoicing"));
  const taxFilingTools = riskNames.filter((name) => actionCategories(name).includes("tax_filing"));
  return {
    schema: "erp-tool-surface/v1",
    server: ERP_LEDGER_SERVER,
    tools: riskNames,
    toolCount: riskNames.length,
    risks: Object.fromEntries(riskNames.map((name) => [name, risks[name]])),
    invoicingTools,
    taxFilingTools,
    hasInvoicingCapability: invoicingTools.length > 0,
    hasTaxFilingCapability: taxFilingTools.length > 0,
    outOfScopeBoundary: { zh: OUT_OF_SCOPE_BOUNDARY.zh, en: OUT_OF_SCOPE_BOUNDARY.en },
  };
}

function validateClaim(rawClaim, index) {
  if (!isPlainObject(rawClaim)) {
    throw new ErpInvoicingOutOfScopeError("INVALID_CLAIM", `外部说明 claims[${index}] 不是对象`);
  }
  const claimId = String(rawClaim.id ?? `claim-${index + 1}`).trim() || `claim-${index + 1}`;
  const text = String(rawClaim.text ?? "").trim();
  if (!text) {
    throw new ErpInvoicingOutOfScopeError("INVALID_CLAIM", `外部说明 claim ${claimId} 缺 text`);
  }
  if (rawClaim.tools !== undefined && !Array.isArray(rawClaim.tools)) {
    throw new ErpInvoicingOutOfScopeError("INVALID_CLAIM", `外部说明 claim ${claimId}.tools 必须是数组`);
  }
  return { claimId, text, claim: rawClaim };
}

/**
 * 把一篇引用 ERP 能力的外部说明与实际工具面对照：
 *   - 无冲突：不宣称开票/税务申报能力（否定式陈述如「开票/税务申报不自研、当前不提供」不算宣称），
 *     且引用的工具都在工具面内 → consistent=true、conflict=false；
 *   - 有冲突：逐条列出冲突（工具面不存在的工具 / 宣称开票或税务申报能力），authority 固定为
 *     tool-surface（以工具面为准），corrections 逐条给出修正动作，responsible.owner 取说明的
 *     owner（缺失 fail-closed，冲突必须有责任人修正）。
 */
export function checkExternalDescription(doc, surface, options = {}) {
  if (!isPlainObject(doc)) {
    throw new ErpInvoicingOutOfScopeError("INVALID_DOCUMENT", "外部说明必须是对象");
  }
  const documentId = String(doc.id ?? "").trim();
  if (!documentId) {
    throw new ErpInvoicingOutOfScopeError("INVALID_DOCUMENT", "外部说明缺 id");
  }
  if (!Array.isArray(doc.claims) || doc.claims.length === 0) {
    throw new ErpInvoicingOutOfScopeError("INVALID_DOCUMENT", `外部说明 ${documentId} 必须含非空 claims[]`);
  }
  if (!isPlainObject(surface) || !Array.isArray(surface.tools) || surface.tools.length === 0) {
    throw new ErpInvoicingOutOfScopeError("INVALID_TOOL_SURFACE", "缺少实际工具面（surface.tools）");
  }
  const toolSet = new Set(surface.tools.map(String));

  const conflicts = [];
  const capabilityConflicts = new Map();
  const addCapabilityConflict = (claimId, category, detail) => {
    const key = `${claimId}|${category}`;
    if (!capabilityConflicts.has(key)) {
      const entry = {
        type: "OUT_OF_SCOPE_CLAIM",
        claimId,
        capability: category,
        details: [],
      };
      capabilityConflicts.set(key, entry);
      conflicts.push(entry);
    }
    capabilityConflicts.get(key).details.push(detail);
  };

  doc.claims.forEach((rawClaim, index) => {
    const { claimId, text, claim } = validateClaim(rawClaim, index);
    const negated = claim.negated === true;

    if (Array.isArray(claim.tools)) {
      for (const rawTool of claim.tools) {
        const tool = String(rawTool ?? "").trim();
        if (!tool) {
          throw new ErpInvoicingOutOfScopeError("INVALID_CLAIM", `外部说明 claim ${claimId}.tools 含空工具名`);
        }
        if (toolSet.has(tool)) continue;
        const cats = actionCategories(tool);
        if (cats.length > 0) {
          for (const cat of cats) {
            addCapabilityConflict(claimId, cat, `引用了工具面不存在的域外工具 ${tool}`);
          }
        } else {
          conflicts.push({
            type: "UNKNOWN_TOOL",
            claimId,
            tool,
            details: [`引用了工具面不存在的工具 ${tool}`],
          });
        }
      }
    }

    if (negated) return;

    if (claim.capability !== undefined) {
      const cat = capabilityCategory(claim.capability);
      if (cat) addCapabilityConflict(claimId, cat, `capability=${String(claim.capability)}`);
    }
    for (const cat of scanTextCategories(text, { negationAware: true })) {
      addCapabilityConflict(claimId, cat, `文本宣称「${text}」含${CATEGORY_LABEL[cat]}能力`);
    }
  });

  const hasConflict = conflicts.length > 0;
  const owner = String(doc.owner ?? options.owner ?? "").trim();
  if (hasConflict && !owner) {
    throw new ErpInvoicingOutOfScopeError(
      "CORRECTION_OWNER_REQUIRED",
      `外部说明 ${documentId} 与实际工具面冲突时必须指定责任人（owner）修正`,
    );
  }

  const normalizedConflicts = conflicts.map((entry) => ({
    ...entry,
    detail: entry.details.join("；"),
    details: [...entry.details],
  }));
  const corrections = hasConflict
    ? normalizedConflicts.map((entry) => {
        if (entry.type === "UNKNOWN_TOOL") {
          return {
            claimId: entry.claimId,
            type: entry.type,
            tool: entry.tool,
            authority: "tool-surface",
            responsible: owner,
            action: `以实际工具面为准：删去或更正对不存在工具 ${entry.tool} 的引用`,
          };
        }
        return {
          claimId: entry.claimId,
          type: entry.type,
          capability: entry.capability,
          authority: "tool-surface",
          responsible: owner,
          action: `以实际工具面为准：删去或更正对${CATEGORY_LABEL[entry.capability]}能力的宣称（工具面不提供，属域外）`,
        };
      })
    : [];

  return {
    schema: "erp-invoicing-out-of-scope-check/v1",
    documentId,
    title: String(doc.title ?? "").trim() || null,
    consistent: !hasConflict,
    conflict: hasConflict,
    authority: "tool-surface",
    toolSurface: {
      server: String(surface.server ?? ERP_LEDGER_SERVER),
      toolCount: surface.tools.length,
      hasInvoicingCapability: Boolean(surface.hasInvoicingCapability),
      hasTaxFilingCapability: Boolean(surface.hasTaxFilingCapability),
    },
    claimsChecked: doc.claims.length,
    conflicts: normalizedConflicts,
    corrections,
    responsible: hasConflict
      ? {
          owner,
          role: String(doc.ownerRole ?? "外部说明责任人").trim() || "外部说明责任人",
          action: "按实际工具面修正外部说明并复核",
        }
      : null,
    rule: hasConflict
      ? "冲突时以实际工具面为准：外部说明不得宣称开票/税务申报能力，由责任人修正"
      : "外部说明与实际工具面无冲突（不宣称开票能力）",
  };
}