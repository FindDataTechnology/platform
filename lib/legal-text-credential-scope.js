// ── 检索凭据按面分权（product-blueprints/serious-text.yaml us-st-credential-scope）──
//
// 三个面（网页 web / agent / 预设 preset）各自独立的检索凭据：
//   · issueCredential(store, { face, owner, label, at })   为一个面签发独立凭据
//     （每张凭据独立 id + token，token 只在签发时返回一次，列表/事件不泄露明文）；
//   · revokeCredential(store, { id|token, by, reason, at }) 只吊销目标凭据，
//     其他面（以及同面的其他凭据）状态不受影响；
//   · authenticateCredential(store, { token, face, actor, at }) 每一次面调用都即时查状态：
//       已吊销 → 401 CREDENTIAL_REVOKED（无缓存、无宽限窗口，吊销后下一次调用立刻 401）；
//       面不符 → 401 CREDENTIAL_FACE_MISMATCH（凭据只对签发它的面有效）；
//       未知凭据 → 401 CREDENTIAL_UNKNOWN；缺凭据 → 401 CREDENTIAL_MISSING；
//       通过   → 200，并记录 last_used_at / use_count；
//   · 所有被拒绝的调用都写入拒绝事件（rejection event）：谁（actor）在何时（at）用了
//     哪张凭据（credential_id / face）以及拒绝原因；listRejectionEvents 可按
//     凭据 / 面 / 人 / 原因 /  fingerprints / 时间窗（since..until）查。
//
// 纪律：
//   1. 面只能是 web / agent / preset（含中文与 gateway_mcp 等别名），未知面报 INVALID_FACE；
//   2. 吊销只作用于目标凭据，不影响其他面与其他凭据；
//   3. 吊销即时生效——不缓存鉴权结果，吊销时刻起同一凭据的下一次调用即 401；
//   4. 事件与投影只留 token 指纹（sha256 前 12 位），绝不回写 token 明文。

import { createHash, randomBytes } from "node:crypto";

export const SCHEMA = "legal-text-credential-scope/1";

export const FACES = Object.freeze(["web", "agent", "preset"]);
export const FACE_LABELS = Object.freeze({ web: "网页", agent: "agent", preset: "预设" });

const FACE_ALIASES = Object.freeze({
  web: "web",
  网页: "web",
  网页面: "web",
  "web面": "web",
  agent: "agent",
  "agent面": "agent",
  mcp: "agent",
  "mcp面": "agent",
  gateway_mcp: "agent",
  gatewaymcp: "agent",
  网关: "agent",
  preset: "preset",
  预设: "preset",
  "预设面": "preset",
});

export const STATUS_ACTIVE = "active";
export const STATUS_REVOKED = "revoked";
export const STATUSES = Object.freeze([STATUS_ACTIVE, STATUS_REVOKED]);

export const REJECTION_REASONS = Object.freeze({
  REVOKED: "revoked",
  UNKNOWN: "unknown",
  FACE_MISMATCH: "face_mismatch",
});

export const REVOKED_LABEL = "凭据已吊销";
export const FACE_MISMATCH_LABEL = "凭据与面不匹配";
export const UNKNOWN_CREDENTIAL_LABEL = "凭据不存在";
export const MISSING_CREDENTIAL_LABEL = "缺少凭据";

export class CredentialScopeError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "CredentialScopeError";
    this.code = code;
    Object.assign(this, extra);
  }
}

const isBlank = (value) => value === undefined || value === null || String(value).trim() === "";
const asText = (value) => (isBlank(value) ? null : String(value).trim());

function toIso(value) {
  if (value === undefined || value === null || value === "") return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  return asText(value);
}

function storeNow(store) {
  try {
    const value = typeof store?.now === "function" ? store.now() : null;
    return toIso(value) ?? new Date().toISOString();
  } catch {
    return new Date().toISOString();
  }
}

function resolveAt(store, input) {
  return toIso(input?.at) ?? storeNow(store);
}

/** token 指纹（sha256 前 12 位）：事件/投影只暴露指纹，不落 token 明文。 */
export function fingerprintToken(token) {
  const text = String(token ?? "");
  if (!text) return null;
  return createHash("sha256").update(text).digest("hex").slice(0, 12);
}

function defaultToken(face) {
  return `ltc_${face}_${randomBytes(18).toString("hex")}`;
}

/** 规范化面标识（web/agent/preset 及其中文/网关别名）；未知面抛 INVALID_FACE。 */
export function normalizeFace(value) {
  const raw = asText(value);
  if (!raw) {
    throw new CredentialScopeError("INVALID_FACE", `缺少面标识（face），可选：${FACES.join(" / ")}`, {
      field: "face",
      allowed: [...FACES],
    });
  }
  const key = raw.toLowerCase().replace(/\s+/g, "");
  const face = FACE_ALIASES[key];
  if (!face) {
    throw new CredentialScopeError("INVALID_FACE", `未知的面「${raw}」，可选：${FACES.join(" / ")}`, {
      field: "face",
      value: raw,
      allowed: [...FACES],
    });
  }
  return face;
}

/** 内存凭据存储（一个 app / 一个实例一份；测试可注入 now 与 tokenFactory 以求确定）。 */
export function createCredentialStore(options = {}) {
  return {
    schema: SCHEMA,
    credentials: new Map(),
    tokens: new Map(),
    rejections: [],
    sequence: 0,
    rejectionSequence: 0,
    now: typeof options?.now === "function" ? options.now : null,
    tokenFactory: typeof options?.tokenFactory === "function" ? options.tokenFactory : null,
  };
}

function assertStore(store) {
  if (!store || !(store.credentials instanceof Map) || !(store.tokens instanceof Map) || !Array.isArray(store.rejections)) {
    throw new CredentialScopeError("INVALID_STORE", "凭据存储未初始化（先调用 createCredentialStore()）");
  }
  return store;
}

function projectCredential(record) {
  return {
    id: record.id,
    face: record.face,
    face_label: record.face_label,
    label: record.label,
    owner: record.owner,
    status: record.status,
    active: record.status === STATUS_ACTIVE,
    issued_at: record.issued_at,
    issued_by: record.issued_by,
    revoked_at: record.revoked_at,
    revoked_by: record.revoked_by,
    revoke_reason: record.revoke_reason,
    last_used_at: record.last_used_at,
    use_count: record.use_count,
    fingerprint: record.fingerprint,
  };
}

function recordOfRef(store, ref) {
  if (ref && typeof ref === "object") {
    return recordOfRef(store, ref.id ?? ref.credential_id ?? ref.credentialId ?? ref.token);
  }
  const text = asText(ref);
  if (!text) return null;
  if (store.credentials.has(text)) return store.credentials.get(text) ?? null;
  const id = store.tokens.get(text);
  return id ? (store.credentials.get(id) ?? null) : null;
}

function nextRejectionId(store) {
  store.rejectionSequence = (store.rejectionSequence ?? 0) + 1;
  return `rej_${String(store.rejectionSequence).padStart(4, "0")}`;
}

function recordRejection(store, event) {
  const entry = {
    id: nextRejectionId(store),
    reason: event.reason,
    label: event.label,
    actor: event.actor ?? null,
    at: event.at,
    credential_id: event.credential_id ?? null,
    face: event.face ?? null,
    face_label: event.face ? (FACE_LABELS[event.face] ?? null) : null,
    attempted_face: event.attempted_face ?? null,
    fingerprint: event.fingerprint ?? null,
    ...(event.revoked_at ? { revoked_at: event.revoked_at } : {}),
    ...(event.revoked_by ? { revoked_by: event.revoked_by } : {}),
  };
  store.rejections.push(entry);
  return entry;
}

/**
 * 为一个面签发独立凭据。每张凭据有独立 id 与 token（token 只在此处返回一次）。
 * @returns {{ok: true, status: 201, credential: object, token: string}}
 */
export function issueCredential(store, input = {}) {
  const state = assertStore(store);
  const face = normalizeFace(input?.face);
  const at = resolveAt(state, input);
  const owner = asText(input?.owner) ?? asText(input?.issued_by) ?? null;
  const issuedBy = asText(input?.issued_by) ?? owner;
  const label = asText(input?.label) ?? `${FACE_LABELS[face]}检索凭据`;

  state.sequence += 1;
  const seq = state.sequence;
  const id = `cred_${face}_${String(seq).padStart(3, "0")}`;
  let token = null;
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const candidate = asText(
      typeof state.tokenFactory === "function" ? state.tokenFactory(face, seq, attempt) : defaultToken(face),
    );
    if (!candidate || state.tokens.has(candidate)) continue;
    token = candidate;
    break;
  }
  if (!token) throw new CredentialScopeError("TOKEN_GENERATION_FAILED", "无法生成唯一凭据 token");

  const record = {
    id,
    face,
    face_label: FACE_LABELS[face],
    label,
    owner,
    issued_at: at,
    issued_by: issuedBy,
    status: STATUS_ACTIVE,
    revoked_at: null,
    revoked_by: null,
    revoke_reason: null,
    last_used_at: null,
    use_count: 0,
    token,
    fingerprint: fingerprintToken(token),
  };
  state.credentials.set(id, record);
  state.tokens.set(token, id);
  return { ok: true, status: 201, credential: projectCredential(record), token };
}

/**
 * 吊销一张凭据（按 id 或 token 定位）。只改目标凭据，其他面/其他凭据原样。
 * 已吊销的再次吊销是幂等的：保留首次吊销时刻 / 操作人 / 原因（already_revoked=true）。
 */
export function revokeCredential(store, input = {}) {
  const state = assertStore(store);
  const refValue = input?.id ?? input?.credential_id ?? input?.credentialId ?? input?.token ?? input?.credential;
  const refObject = refValue && typeof refValue === "object" ? refValue : null;
  if (isBlank(refValue) || (refObject && isBlank(refObject.id ?? refObject.token))) {
    throw new CredentialScopeError("INVALID_INPUT", "缺少要吊销的凭据标识（id 或 token）", { field: "id" });
  }
  const record = recordOfRef(state, refValue);
  if (!record) {
    throw new CredentialScopeError("CREDENTIAL_NOT_FOUND", "要吊销的凭据不存在", {
      credential_id: asText(refObject ? (refObject.id ?? refObject.token) : refValue),
    });
  }
  const at = resolveAt(state, input);
  const by = asText(input?.by ?? input?.revoked_by ?? input?.actor);
  const reason = asText(input?.reason ?? input?.revoke_reason);
  if (record.status === STATUS_REVOKED) {
    return { ok: true, status: 200, revoked: true, already_revoked: true, credential: projectCredential(record) };
  }
  record.status = STATUS_REVOKED;
  record.revoked_at = at;
  record.revoked_by = by;
  record.revoke_reason = reason;
  return { ok: true, status: 200, revoked: true, already_revoked: false, credential: projectCredential(record) };
}

/** 列出凭据投影（不含 token 明文），可按面 / 状态 / 持有人过滤。 */
export function listCredentials(store, filter = {}) {
  const state = assertStore(store);
  const face = isBlank(filter?.face) ? null : normalizeFace(filter.face);
  const status = asText(filter?.status);
  if (status && !STATUSES.includes(status)) {
    throw new CredentialScopeError("INVALID_FILTER", `未知的凭据状态「${status}」，可选：${STATUSES.join(" / ")}`, {
      field: "status",
      value: status,
      allowed: [...STATUSES],
    });
  }
  const owner = asText(filter?.owner);
  const credentials = [];
  for (const record of state.credentials.values()) {
    if (face && record.face !== face) continue;
    if (status && record.status !== status) continue;
    if (owner && record.owner !== owner) continue;
    credentials.push(projectCredential(record));
  }
  return { total: credentials.length, credentials };
}

/**
 * 一次面调用的鉴权闸：每次调用都即时查凭据状态（无缓存）。
 * 通过返回 200 并记一次用量；被拒绝返回 401 + error，并写入拒绝事件（谁在何时用了哪张凭据）。
 */
export function authenticateCredential(store, input = {}) {
  const state = assertStore(store);
  const at = resolveAt(state, input);
  const actor = asText(input?.actor ?? input?.who ?? input?.caller ?? input?.user) ?? "anonymous";
  const tokenSource = typeof input?.credential === "string" ? input.credential : (input?.token ?? input?.credential?.token);
  const rawToken = asText(tokenSource);
  const attemptedFace = isBlank(input?.face) ? null : normalizeFace(input.face);

  if (!rawToken) {
    return {
      ok: false,
      status: 401,
      authenticated: false,
      error: { code: "CREDENTIAL_MISSING", message: MISSING_CREDENTIAL_LABEL, label: MISSING_CREDENTIAL_LABEL },
      rejection: null,
    };
  }

  const id = state.tokens.get(rawToken);
  const record = id ? (state.credentials.get(id) ?? null) : null;

  if (!record) {
    const rejection = recordRejection(state, {
      reason: REJECTION_REASONS.UNKNOWN,
      label: UNKNOWN_CREDENTIAL_LABEL,
      actor,
      at,
      credential_id: null,
      face: null,
      attempted_face: attemptedFace,
      fingerprint: fingerprintToken(rawToken),
    });
    return {
      ok: false,
      status: 401,
      authenticated: false,
      error: {
        code: "CREDENTIAL_UNKNOWN",
        message: `${UNKNOWN_CREDENTIAL_LABEL}（未签发的凭据）`,
        label: UNKNOWN_CREDENTIAL_LABEL,
        fingerprint: rejection.fingerprint,
      },
      rejection,
    };
  }

  if (record.status === STATUS_REVOKED) {
    const rejection = recordRejection(state, {
      reason: REJECTION_REASONS.REVOKED,
      label: REVOKED_LABEL,
      actor,
      at,
      credential_id: record.id,
      face: record.face,
      attempted_face: attemptedFace ?? record.face,
      fingerprint: record.fingerprint,
      revoked_at: record.revoked_at,
      revoked_by: record.revoked_by,
    });
    return {
      ok: false,
      status: 401,
      authenticated: false,
      error: {
        code: "CREDENTIAL_REVOKED",
        message: `${REVOKED_LABEL}：${record.id}（吊销于 ${record.revoked_at}${record.revoked_by ? `，操作人 ${record.revoked_by}` : ""}）`,
        label: REVOKED_LABEL,
        credential_id: record.id,
        face: record.face,
        revoked_at: record.revoked_at,
        revoked_by: record.revoked_by,
      },
      rejection,
    };
  }

  if (attemptedFace && attemptedFace !== record.face) {
    const rejection = recordRejection(state, {
      reason: REJECTION_REASONS.FACE_MISMATCH,
      label: FACE_MISMATCH_LABEL,
      actor,
      at,
      credential_id: record.id,
      face: record.face,
      attempted_face: attemptedFace,
      fingerprint: record.fingerprint,
    });
    return {
      ok: false,
      status: 401,
      authenticated: false,
      error: {
        code: "CREDENTIAL_FACE_MISMATCH",
        message: `${FACE_MISMATCH_LABEL}：凭据属于${FACE_LABELS[record.face]}面（${record.face}），不能用于${FACE_LABELS[attemptedFace]}面（${attemptedFace}）`,
        label: FACE_MISMATCH_LABEL,
        credential_id: record.id,
        face: record.face,
        attempted_face: attemptedFace,
      },
      rejection,
    };
  }

  record.last_used_at = at;
  record.use_count += 1;
  return {
    ok: true,
    status: 200,
    authenticated: true,
    credential: projectCredential(record),
    face: record.face,
    face_label: record.face_label,
  };
}

/**
 * 查拒绝事件（谁在何时用了哪张凭据）。过滤维度：
 * credential_id / credential（id 或 token）· face · attempted 面 · actor · reason · fingerprint · since..until。
 */
export function listRejectionEvents(store, filter = {}) {
  const state = assertStore(store);
  const rawRef = filter?.credential_id ?? filter?.credentialId ?? (typeof filter?.credential === "string" ? filter.credential : null);
  const credentialRef = asText(rawRef);
  const face = isBlank(filter?.face) ? null : normalizeFace(filter.face);
  const attemptedFace = isBlank(filter?.attempted_face) ? null : normalizeFace(filter.attempted_face);
  const actor = asText(filter?.actor ?? filter?.who);
  const reason = asText(filter?.reason);
  const fingerprint = asText(filter?.fingerprint);
  const since = toIso(filter?.since);
  const until = toIso(filter?.until);

  let targetId = null;
  if (credentialRef) {
    const record = recordOfRef(state, credentialRef);
    targetId = record ? record.id : credentialRef;
  }

  const events = state.rejections.filter((event) => {
    if (targetId && event.credential_id !== targetId) return false;
    if (face && event.face !== face && event.attempted_face !== face) return false;
    if (attemptedFace && event.attempted_face !== attemptedFace) return false;
    if (actor && event.actor !== actor) return false;
    if (reason && event.reason !== reason) return false;
    if (fingerprint && event.fingerprint !== fingerprint) return false;
    if (since && String(event.at) < since) return false;
    if (until && String(event.at) > until) return false;
    return true;
  });
  return { total: events.length, events: events.map((event) => ({ ...event })) };
}

export default {
  SCHEMA,
  FACES,
  FACE_LABELS,
  STATUS_ACTIVE,
  STATUS_REVOKED,
  STATUSES,
  REJECTION_REASONS,
  REVOKED_LABEL,
  FACE_MISMATCH_LABEL,
  UNKNOWN_CREDENTIAL_LABEL,
  MISSING_CREDENTIAL_LABEL,
  CredentialScopeError,
  fingerprintToken,
  normalizeFace,
  createCredentialStore,
  issueCredential,
  revokeCredential,
  listCredentials,
  authenticateCredential,
  listRejectionEvents,
};