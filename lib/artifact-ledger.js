// ── Work artifact ledger (work-artifact/1) ──────────────────────────────────
//
// A card is the unit of execution; an artifact is the unit of human-facing
// outcome. Artifacts are versioned, reviewable, publishable deliverables:
// architecture diagrams, specs, reports, evidence bundles, interactive pages
// and documents. Review decisions bind to the current revision; changing the
// content invalidates prior approval. Publishing is gated by an approval on the
// current revision. The ledger is the shared contract for CLI, HTTP and the
// human collaboration surface.

import crypto from "node:crypto";

export const ARTIFACT_SCHEMA = "work-artifact/1";
export const ARTIFACT_REVIEW_SCHEMA = "work-artifact-review/1";
export const ARTIFACT_EVENT_SCHEMA = "work-artifact-event/1";
export const ARTIFACT_LEDGER_SCHEMA = "artifact-ledger/1";
export const ARTIFACT_SPEC_SCHEMA = "artifact-spec/1";
export const ARTIFACT_PANEL_SCHEMA = "artifact-panel-freshness/1";
export const PANEL_TIME_UNKNOWN_LABEL = "时间未知";
export const PANEL_STALE_LABEL = "陈旧";

export const ARTIFACT_KINDS = Object.freeze([
  "architecture",
  "spec",
  "diagram",
  "document",
  "report",
  "dashboard",
  "form",
  "record-view",
  "evidence",
  "interactive",
  "code",
  "release_note",
  "asset",
  "other",
]);

export const ARTIFACT_AUDIENCES = Object.freeze(["human", "agent", "both"]);
export const ARTIFACT_STATUSES = Object.freeze([
  "draft",
  "in_review",
  "approved",
  "changes_requested",
  "published",
  "archived",
]);
export const ARTIFACT_REVIEW_DECISIONS = Object.freeze(["approve", "reject", "request_change", "comment"]);

export const ARTIFACT_CONTENT_MAX_CHARS = 500_000;

// Renderer registry: what a human sees in the collaboration surface. Human
// readers consume the rendered artifact, never the raw card state.
export const ARTIFACT_RENDERERS = Object.freeze({
  markdown: Object.freeze({
    id: "markdown",
    label: "文档",
    preview: "markdown",
    accepts: "text",
    kinds: ["architecture", "spec", "document", "report", "release_note"],
    extensions: ["md", "mdx", "markdown", "txt"],
  }),
  diagram: Object.freeze({
    id: "diagram",
    label: "图示",
    preview: "diagram",
    accepts: "text",
    kinds: ["diagram", "architecture"],
    extensions: ["mmd", "mermaid", "puml", "plantuml", "d2", "dot", "drawio"],
  }),
  html: Object.freeze({
    id: "html",
    label: "可交互页面",
    preview: "html",
    accepts: "text",
    kinds: ["architecture", "interactive", "dashboard", "form", "record-view"],
    extensions: ["html", "htm"],
  }),
  image: Object.freeze({
    id: "image",
    label: "图片 / SVG",
    preview: "image",
    accepts: "binary-or-svg",
    kinds: ["architecture", "diagram", "asset"],
    extensions: ["png", "jpg", "jpeg", "webp", "gif", "svg"],
  }),
  evidence: Object.freeze({
    id: "evidence",
    label: "证据包",
    preview: "evidence",
    accepts: "json",
    kinds: ["evidence"],
    extensions: ["json"],
  }),
  json: Object.freeze({
    id: "json",
    label: "结构化数据",
    preview: "json",
    accepts: "json",
    kinds: ["report", "document", "dashboard", "form", "record-view", "other"],
    extensions: ["json"],
  }),
  pdf: Object.freeze({
    id: "pdf",
    label: "PDF",
    preview: "pdf",
    accepts: "binary",
    kinds: ["document", "spec", "report"],
    extensions: ["pdf"],
  }),
  code: Object.freeze({
    id: "code",
    label: "代码 / 变更",
    preview: "code",
    accepts: "text",
    kinds: ["code"],
    extensions: ["diff", "patch", "js", "mjs", "ts", "py", "go", "rs", "sql", "json", "yaml", "yml"],
  }),
  link: Object.freeze({
    id: "link",
    label: "外部链接",
    preview: "link",
    accepts: "url",
    kinds: ["architecture", "diagram", "dashboard", "form", "record-view", "interactive", "document", "report", "evidence", "other"],
    extensions: [],
  }),
});

export const ARTIFACT_RENDERER_LIST = Object.freeze(Object.values(ARTIFACT_RENDERERS));

const KIND_LABELS = Object.freeze({
  architecture: "架构",
  spec: "规范",
  diagram: "图表",
  document: "文档",
  report: "报告",
  dashboard: "看板",
  form: "录入表单",
  "record-view": "单记录页",
  evidence: "证据包",
  interactive: "交互页面",
  code: "代码",
  release_note: "发布说明",
  asset: "素材",
  other: "其他",
});

const STATUS_LABELS = Object.freeze({
  draft: "草稿",
  in_review: "待评审",
  approved: "已通过",
  changes_requested: "需修改",
  published: "已发布",
  archived: "已归档",
});

const REVIEW_DECISION_LABELS = Object.freeze({
  approve: "通过",
  reject: "驳回",
  request_change: "要求修改",
  comment: "评论",
});

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{1,119}$/;

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

function text(v) {
  return typeof v === "string" ? v.trim() : "";
}

function hasOwn(obj, key) {
  return Boolean(obj) && Object.hasOwn(obj, key) && obj[key] !== undefined;
}

function pick(raw, keys, fallback) {
  for (const key of keys) {
    if (hasOwn(raw, key)) return raw[key];
  }
  return fallback;
}

function uniqueStrings(list, { max = 50, maxChars = 80 } = {}) {
  const out = [];
  const seen = new Set();
  for (const item of asArray(list)) {
    const s = text(item);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s.slice(0, maxChars));
    if (out.length >= max) break;
  }
  return out;
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export class ArtifactLedgerError extends Error {
  constructor(code, message, details = null) {
    super(message);
    this.name = "ArtifactLedgerError";
    this.code = code;
    if (details) this.details = details;
  }
}

export function artifactKindLabel(kind) {
  return KIND_LABELS[kind] ?? kind ?? "";
}

export function artifactStatusLabel(status) {
  return STATUS_LABELS[status] ?? status ?? "";
}

export function artifactReviewDecisionLabel(decision) {
  return REVIEW_DECISION_LABELS[decision] ?? decision ?? "";
}

export function artifactRendererInfo(renderer) {
  return ARTIFACT_RENDERERS[renderer] ?? null;
}

function extensionOf(value) {
  const s = text(value);
  if (!s) return "";
  let clean = s.split(/[?#]/)[0];
  const slash = clean.lastIndexOf("/");
  if (slash >= 0) clean = clean.slice(slash + 1);
  const dot = clean.lastIndexOf(".");
  return dot >= 0 ? clean.slice(dot + 1).toLowerCase() : "";
}

/** Infer the human renderer from explicit input, kind, content type, content and path/url. */
export function inferArtifactRenderer(raw = {}) {
  const explicit = text(raw.renderer ?? raw.render);
  if (explicit) {
    if (!ARTIFACT_RENDERERS[explicit]) {
      throw new ArtifactLedgerError(
        "ARTIFACT_RENDERER_INVALID",
        `产出物 renderer「${explicit}」不在 ${Object.keys(ARTIFACT_RENDERERS).join("/")} 内`,
      );
    }
    return explicit;
  }
  const kind = text(raw.kind ?? raw.type) || "document";
  const contentType = text(raw.contentType ?? raw.content_type).toLowerCase();
  const content = typeof raw.content === "string" ? raw.content : "";
  const trimmed = content.trimStart();
  const ext = extensionOf(raw.path ?? raw.file ?? raw.url ?? raw.href);
  const looksHtml = trimmed.startsWith("<!doctype html") || trimmed.startsWith("<html") || /<body[\s>]/i.test(trimmed);
  const looksSvg = trimmed.startsWith("<svg");
  const looksMermaid = /^(?:graph|flowchart|sequenceDiagram|classDiagram|stateDiagram|erDiagram|C4Context)\b/i.test(trimmed);
  const hasUrl = Boolean(text(raw.url ?? raw.href));

  if (kind === "evidence") return "evidence";
  if (kind === "code") return "code";
  if (kind === "dashboard" || kind === "interactive" || kind === "form" || kind === "record-view") {
    if (looksHtml || ext === "html" || ext === "htm" || contentType.includes("html")) return "html";
    if (hasUrl && !content) return "link";
    if (trimmed.startsWith("{") || trimmed.startsWith("[") || contentType.includes("json") || ext === "json") return "json";
    return "html";
  }
  if (kind === "architecture" || kind === "diagram") {
    if (hasUrl && !content) return "link";
    if (looksHtml || ext === "html" || ext === "htm" || contentType.includes("html")) return "html";
    if (looksSvg || ext === "svg" || contentType.includes("svg")) return "image";
    if (["png", "jpg", "jpeg", "webp", "gif"].includes(ext) || contentType.startsWith("image/")) return "image";
    if (
      looksMermaid ||
      contentType.includes("mermaid") ||
      ["mmd", "mermaid", "puml", "plantuml", "d2", "dot", "drawio"].includes(ext) ||
      ARTIFACT_RENDERERS.diagram.extensions.includes(ext)
    ) {
      return "diagram";
    }
    if (ext === "md" || ext === "mdx" || ext === "markdown" || contentType.includes("markdown")) return "markdown";
    if (hasUrl && !content) return "link";
    if (hasUrl) return "link";
    return "markdown";
  }
  if (ext === "html" || ext === "htm" || contentType.includes("html") || looksHtml) return "html";
  if (looksSvg || ["png", "jpg", "jpeg", "webp", "gif", "svg"].includes(ext) || contentType.startsWith("image/")) return "image";
  if (ext === "pdf" || contentType === "application/pdf" || contentType.includes("pdf")) return "pdf";
  if (ext === "json" || contentType.includes("json")) return kind === "evidence" ? "evidence" : "json";
  if (ext === "md" || ext === "mdx" || ext === "markdown" || contentType.includes("markdown")) return "markdown";
  if (hasUrl && !content) return "link";
  if (contentType.startsWith("text/plain")) return "markdown";
  return "markdown";
}

function defaultContentType(renderer, kind) {
  switch (renderer) {
    case "markdown":
      return "text/markdown";
    case "html":
      return "text/html";
    case "diagram":
      return "text/plain";
    case "image":
      return "image/svg+xml";
    case "evidence":
      return "application/vnd.facet.evidence+json";
    case "json":
      return "application/json";
    case "pdf":
      return "application/pdf";
    case "code":
      return kind === "code" ? "text/plain" : "text/plain";
    case "link":
      return "text/uri-list";
    default:
      return "text/plain";
  }
}

function normalizeRefList(input, { max = 100, label = "ref" } = {}) {
  const out = [];
  const seen = new Set();
  for (const item of asArray(input)) {
    let entry;
    if (typeof item === "string") {
      entry = { kind: "ref", ref: item.trim() };
    } else if (item && typeof item === "object" && !Array.isArray(item)) {
      const ref = text(item.ref ?? item.id ?? item.url ?? item.href ?? item.path);
      if (!ref) continue;
      entry = {
        kind: text(item.kind ?? item.type) || "ref",
        ref,
        ...(text(item.label ?? item.title) ? { label: text(item.label ?? item.title).slice(0, 200) } : {}),
        ...(text(item.url) ? { url: text(item.url).slice(0, 2000) } : {}),
      };
    } else {
      continue;
    }
    if (!entry.ref) continue;
    entry.ref = entry.ref.slice(0, 2000);
    const key = `${entry.kind}\u0000${entry.ref}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
    if (out.length >= max) break;
  }
  if (out.length === 0 && asArray(input).length > 0) {
    throw new ArtifactLedgerError("ARTIFACT_REF_INVALID", `${label} 中存在无效引用（需要 non-empty ref）`);
  }
  return out;
}

export function makeArtifactId(title = "", { now = Date.now(), fallback = "artifact" } = {}) {
  const slugOf = (value) => text(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const slug = slugOf(title) || slugOf(fallback) || "artifact";
  const suffix = `${Number(now).toString(36)}${crypto.randomBytes(2).toString("hex")}`;
  return `art-${slug}-${suffix}`.slice(0, 120);
}

function normalizeMetadata(value) {
  if (value === undefined) return undefined;
  if (value === null) return {};
  if (typeof value !== "object" || Array.isArray(value)) {
    throw new ArtifactLedgerError("ARTIFACT_METADATA_INVALID", "metadata 必须是对象");
  }
  return value;
}

function sha256Content(content) {
  if (typeof content !== "string" || content.length === 0) return null;
  return sha256(content);
}

/**
 * Normalize an artifact record. Folds existing -> next revision when the
 * semantic fingerprint changes; content changes reset approvals and status.
 */
export function normalizeArtifact(raw = {}, { now = Date.now(), existing = null, actor = null } = {}) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ArtifactLedgerError("ARTIFACT_INVALID", "产出物必须是对象");
  }
  const existingObj = existing && typeof existing === "object" ? existing : null;
  const requestedId = text(pick(raw, ["id", "artifactId", "artifact_id"], existingObj?.id ?? ""));
  const title = text(pick(raw, ["title", "name"], existingObj?.title ?? ""));
  const kindHint = text(pick(raw, ["kind", "type"], existingObj?.kind ?? "document")) || "document";
  const id = requestedId || makeArtifactId(title, { now, fallback: kindHint });
  if (!ID_RE.test(id)) {
    throw new ArtifactLedgerError(
      "ARTIFACT_ID_INVALID",
      `产出物 id「${id}」不合法（2-120 位字母数字 . _ : -）`,
      { artifactId: id },
    );
  }
  if (!title) throw new ArtifactLedgerError("ARTIFACT_TITLE_REQUIRED", "产出物必须给出 title", { artifactId: id });
  if (title.length > 200) throw new ArtifactLedgerError("ARTIFACT_TITLE_TOO_LONG", "title 不能超过 200 字", { artifactId: id });

  const kind = text(pick(raw, ["kind", "type"], existingObj?.kind ?? "document")) || "document";
  if (!ARTIFACT_KINDS.includes(kind)) {
    throw new ArtifactLedgerError(
      "ARTIFACT_KIND_INVALID",
      `产出物 kind「${kind}」不在 ${ARTIFACT_KINDS.join("/")} 内`,
      { artifactId: id },
    );
  }
  const audience = text(pick(raw, ["audience"], existingObj?.audience ?? "human")) || "human";
  if (!ARTIFACT_AUDIENCES.includes(audience)) {
    throw new ArtifactLedgerError(
      "ARTIFACT_AUDIENCE_INVALID",
      `产出物 audience「${audience}」不在 ${ARTIFACT_AUDIENCES.join("/")} 内`,
      { artifactId: id },
    );
  }
  const summaryRaw = pick(raw, ["summary", "subtitle", "description"], existingObj?.summary ?? "");
  if (summaryRaw !== null && typeof summaryRaw !== "string") {
    throw new ArtifactLedgerError("ARTIFACT_SUMMARY_INVALID", "summary 必须是字符串", { artifactId: id });
  }
  const summary = text(summaryRaw).slice(0, 1000);

  const contentRaw = pick(raw, ["content", "body", "markdown", "html"], existingObj?.content ?? null);
  if (contentRaw !== null && contentRaw !== undefined && typeof contentRaw !== "string") {
    throw new ArtifactLedgerError("ARTIFACT_CONTENT_INVALID", "content 必须是字符串", { artifactId: id });
  }
  const content = typeof contentRaw === "string" && contentRaw.length > 0 ? contentRaw : null;
  if (content && content.length > ARTIFACT_CONTENT_MAX_CHARS) {
    throw new ArtifactLedgerError(
      "ARTIFACT_CONTENT_TOO_LARGE",
      `content 超过上限 ${ARTIFACT_CONTENT_MAX_CHARS} 字符`,
      { artifactId: id, length: content.length },
    );
  }
  const pathRaw = pick(raw, ["path", "file"], existingObj?.path ?? null);
  const path = text(pathRaw) || null;
  const urlRaw = pick(raw, ["url", "href", "link"], existingObj?.url ?? null);
  const url = text(urlRaw) || null;
  if (!content && !path && !url) {
    throw new ArtifactLedgerError(
      "ARTIFACT_SOURCE_REQUIRED",
      "产出物至少需要 content、path 或 url 之一",
      { artifactId: id },
    );
  }
  if (url && !/^https?:\/\//i.test(url) && !url.startsWith("/")) {
    throw new ArtifactLedgerError("ARTIFACT_URL_INVALID", "url 必须是 http(s) 或站内 / 路径", { artifactId: id });
  }

  const contentTypeRaw = pick(raw, ["contentType", "content_type"], existingObj?.contentType ?? "");
  if (contentTypeRaw !== null && typeof contentTypeRaw !== "string") {
    throw new ArtifactLedgerError("ARTIFACT_CONTENT_TYPE_INVALID", "contentType 必须是字符串", { artifactId: id });
  }
  let renderer;
  try {
    renderer = inferArtifactRenderer({
      renderer: pick(raw, ["renderer"], existingObj?.renderer ?? null),
      kind,
      contentType: contentTypeRaw || existingObj?.contentType || "",
      content,
      path,
      url,
    });
  } catch (err) {
    if (err instanceof ArtifactLedgerError) throw new ArtifactLedgerError(err.code, err.message, { artifactId: id });
    throw err;
  }
  const contentType = text(contentTypeRaw) || defaultContentType(renderer, kind);

  const sources = normalizeRefList(
    pick(raw, ["sources", "sourceRefs", "source_refs", "provenance"], existingObj?.sources ?? []),
    { max: 100, label: "sources" },
  );
  const evidence = normalizeRefList(
    pick(raw, ["evidence", "evidenceRefs", "evidence_refs"], existingObj?.evidence ?? []),
    { max: 100, label: "evidence" },
  );
  const tags = uniqueStrings(pick(raw, ["tags"], existingObj?.tags ?? []), { max: 30, maxChars: 40 });
  const ownerRaw = pick(raw, ["owner", "author"], existingObj?.owner ?? "");
  const owner = (text(ownerRaw) || text(actor) || "unassigned").slice(0, 120);
  const metadata = normalizeMetadata(pick(raw, ["metadata"], existingObj?.metadata ?? {}));
  // `spec` is the artifact's server-checked definition. Drafts are allowed to
  // carry a malformed spec (草稿随便改); validation happens at publish time.
  const specRaw = pick(raw, ["spec", "definition"], existingObj?.spec ?? null);
  const spec = specRaw === undefined ? null : specRaw;
  const versionInput = pick(raw, ["version"], undefined);
  if (versionInput !== undefined && versionInput !== null && typeof versionInput !== "string") {
    throw new ArtifactLedgerError("ARTIFACT_VERSION_INVALID", "version 必须是字符串", { artifactId: id });
  }
  const requestedVersion = versionInput === undefined || versionInput === null ? null : text(versionInput).slice(0, 80) || null;
  const requestedStatus = text(pick(raw, ["status"], existingObj?.status ?? "draft")) || "draft";
  if (!ARTIFACT_STATUSES.includes(requestedStatus)) {
    throw new ArtifactLedgerError(
      "ARTIFACT_STATUS_INVALID",
      `产出物 status「${requestedStatus}」不在 ${ARTIFACT_STATUSES.join("/")} 内`,
      { artifactId: id },
    );
  }

  const createdAt = Number(existingObj?.createdAt ?? raw.createdAt ?? raw.created_at ?? now) || now;
  const previousFingerprint = existingObj
    ? existingObj.checksum ?? artifactFingerprint(existingObj)
    : null;
  const semantic = {
    kind,
    title,
    summary,
    audience,
    renderer,
    contentType,
    content,
    path,
    url,
    sources,
    evidence,
    tags,
    owner,
    metadata,
    ...(spec !== null ? { spec } : {}),
  };
  const checksum = sha256(JSON.stringify(semantic));
  const isNew = !existingObj;
  const changed = Boolean(existingObj && previousFingerprint !== checksum);
  const revision = isNew ? 1 : changed ? Number(existingObj.revision ?? 1) + 1 : Number(existingObj.revision ?? 1);

  if (isNew && ["approved", "published", "archived"].includes(requestedStatus)) {
    throw new ArtifactLedgerError(
      "ARTIFACT_INITIAL_STATUS_INVALID",
      "新产出物只能以 draft / in_review 登记；通过评审后才能 approved / published",
      { artifactId: id },
    );
  }
  if (!isNew && ["approved", "published", "archived"].includes(requestedStatus) && requestedStatus !== existingObj.status) {
    throw new ArtifactLedgerError(
      "ARTIFACT_STATUS_INVALID",
      "approved / published / archived 状态必须通过评审、发布或归档动作进入，不能直接写入",
      { artifactId: id },
    );
  }

  let status;
  if (isNew) {
    status = requestedStatus === "in_review" ? "in_review" : "draft";
  } else if (changed) {
    status = ["draft", "in_review"].includes(requestedStatus) ? requestedStatus : "draft";
  } else if (hasOwn(raw, "status") && ["draft", "in_review"].includes(requestedStatus)) {
    status = requestedStatus;
  } else {
    status = existingObj.status;
  }

  const version = requestedVersion ?? (changed ? `r${revision}` : existingObj?.version) ?? `r${revision}`;
  const publishedAt = changed ? null : existingObj?.publishedAt ?? null;
  const updatedAt = isNew ? now : changed ? now : Number(existingObj?.updatedAt ?? now);

  return {
    schema: ARTIFACT_SCHEMA,
    id,
    kind,
    title,
    summary,
    audience,
    status,
    version,
    revision,
    renderer,
    contentType,
    content,
    path,
    url,
    sources,
    evidence,
    tags,
    owner,
    metadata,
    ...(spec !== null ? { spec } : {}),
    checksum,
    contentChecksum: sha256Content(content),
    createdBy: existingObj?.createdBy ?? (text(actor) || owner),
    updatedBy: changed || isNew ? text(actor) || owner : existingObj?.updatedBy ?? owner,
    createdAt,
    updatedAt,
    publishedAt,
  };
}

export function artifactFingerprint(artifact = {}) {
  return sha256(
    JSON.stringify({
      kind: artifact.kind ?? "document",
      title: artifact.title ?? "",
      summary: artifact.summary ?? "",
      audience: artifact.audience ?? "human",
      renderer: artifact.renderer ?? "markdown",
      contentType: artifact.contentType ?? "",
      content: artifact.content ?? null,
      path: artifact.path ?? null,
      url: artifact.url ?? null,
      sources: artifact.sources ?? [],
      evidence: artifact.evidence ?? [],
      tags: artifact.tags ?? [],
      owner: artifact.owner ?? "",
      metadata: artifact.metadata ?? {},
      ...(artifact.spec !== null && artifact.spec !== undefined ? { spec: artifact.spec } : {}),
    }),
  );
}

export function normalizeArtifactReview(raw = {}, { artifact, now = Date.now(), actor = null } = {}) {
  if (!artifact || typeof artifact !== "object") {
    throw new ArtifactLedgerError("ARTIFACT_NOT_FOUND", "评审需要已存在的产出物");
  }
  const decision = text(raw.decision);
  if (!ARTIFACT_REVIEW_DECISIONS.includes(decision)) {
    throw new ArtifactLedgerError(
      "ARTIFACT_REVIEW_DECISION_INVALID",
      `decision 必须是 ${ARTIFACT_REVIEW_DECISIONS.join("/")}`,
      { artifactId: artifact.id },
    );
  }
  const noteRaw = raw.note;
  if (noteRaw !== undefined && noteRaw !== null && typeof noteRaw !== "string") {
    throw new ArtifactLedgerError("ARTIFACT_REVIEW_NOTE_INVALID", "note 必须是字符串", { artifactId: artifact.id });
  }
  const note = text(noteRaw).slice(0, 2000);
  const revisionRaw = raw.revision;
  const revision = revisionRaw === undefined || revisionRaw === null ? Number(artifact.revision) : Number(revisionRaw);
  if (!Number.isInteger(revision) || revision !== Number(artifact.revision)) {
    throw new ArtifactLedgerError(
      "ARTIFACT_REVISION_STALE",
      `只能评审当前版本 r${artifact.revision}（收到 r${revisionRaw}）`,
      { artifactId: artifact.id, currentRevision: artifact.revision, requestedRevision: revisionRaw },
    );
  }
  const reviewer = text(raw.actor) || text(actor);
  if (!reviewer) throw new ArtifactLedgerError("ARTIFACT_REVIEW_ACTOR_REQUIRED", "评审必须带 actor", { artifactId: artifact.id });
  const version = text(raw.version) || artifact.version;
  if (version !== artifact.version) {
    throw new ArtifactLedgerError(
      "ARTIFACT_REVISION_STALE",
      `只能评审当前版本 ${artifact.version}（收到 ${version}）`,
      { artifactId: artifact.id, currentVersion: artifact.version, requestedVersion: version },
    );
  }
  const createdAt = Number(raw.createdAt ?? raw.created_at ?? now) || now;
  const reviewId = text(raw.reviewId ?? raw.review_id) || `rv-${sha256(`${artifact.id}:${revision}:${reviewer}:${decision}:${now}:${crypto.randomBytes(4).toString("hex")}`).slice(0, 24)}`;
  return {
    schema: ARTIFACT_REVIEW_SCHEMA,
    reviewId,
    artifactId: artifact.id,
    revision,
    version,
    decision,
    actor: reviewer,
    note,
    createdAt,
  };
}

export function normalizeArtifactEvent(raw = {}) {
  const createdAt = Number(raw.createdAt ?? raw.created_at ?? Date.now()) || Date.now();
  return {
    schema: ARTIFACT_EVENT_SCHEMA,
    eventId: text(raw.eventId ?? raw.event_id) || `ev-${sha256(`${raw.artifactId ?? ""}:${raw.type ?? "event"}:${createdAt}:${crypto.randomBytes(3).toString("hex")}`).slice(0, 24)}`,
    artifactId: text(raw.artifactId ?? raw.artifact_id),
    type: text(raw.type ?? raw.kind) || "updated",
    revision: Number.isInteger(Number(raw.revision)) ? Number(raw.revision) : null,
    version: text(raw.version) || null,
    actor: text(raw.actor) || "unknown",
    details: raw.details && typeof raw.details === "object" && !Array.isArray(raw.details) ? raw.details : {},
    createdAt,
  };
}

export function deriveArtifactReviewState(artifact, reviews = []) {
  const artifactId = artifact?.id ?? "";
  const revision = Number(artifact?.revision ?? 0);
  const version = artifact?.version ?? "";
  const current = asArray(reviews)
    .filter((r) => r && r.artifactId === artifactId && Number(r.revision) === revision && (!r.version || r.version === version))
    .slice()
    .sort((a, b) => Number(a.createdAt ?? 0) - Number(b.createdAt ?? 0));
  const decisions = current.filter((r) => r.decision !== "comment");
  const latestDecision = decisions.length > 0 ? decisions[decisions.length - 1] : null;
  let state = "pending";
  if (latestDecision?.decision === "approve") state = "approved";
  else if (latestDecision?.decision === "reject") state = "rejected";
  else if (latestDecision?.decision === "request_change") state = "changes_requested";
  return {
    state,
    latestDecision,
    reviewCount: current.length,
    currentReviews: current,
  };
}

function specError(field, message, code = "ARTIFACT_SPEC_FIELD_INVALID") {
  return { field, message, code };
}

function validateSpecPanels(panels, field, errors) {
  if (!Array.isArray(panels)) {
    errors.push(specError(field, "panels 必须是数组", "ARTIFACT_SPEC_TYPE_INVALID"));
    return;
  }
  if (panels.length === 0) {
    errors.push(specError(field, "panels 至少需要一个面板", "ARTIFACT_SPEC_EMPTY"));
    return;
  }
  panels.forEach((panel, index) => {
    const at = `${field}[${index}]`;
    if (!panel || typeof panel !== "object" || Array.isArray(panel)) {
      errors.push(specError(at, "面板必须是对象", "ARTIFACT_SPEC_TYPE_INVALID"));
      return;
    }
    if (typeof panel.id !== "string" || !panel.id.trim()) {
      errors.push(specError(`${at}.id`, "面板缺少非空 id", "ARTIFACT_SPEC_FIELD_REQUIRED"));
    }
    if (typeof panel.title !== "string" || !panel.title.trim()) {
      errors.push(specError(`${at}.title`, "面板缺少非空 title", "ARTIFACT_SPEC_FIELD_REQUIRED"));
    }
    if (panel.type !== undefined && (typeof panel.type !== "string" || !panel.type.trim())) {
      errors.push(specError(`${at}.type`, "type 必须是非空字符串"));
    }
  });
}

function validateSpecFields(fields, field, errors, { fieldNames = ["name", "id", "key"] } = {}) {
  if (!Array.isArray(fields)) {
    errors.push(specError(field, "fields 必须是数组", "ARTIFACT_SPEC_TYPE_INVALID"));
    return;
  }
  if (fields.length === 0) {
    errors.push(specError(field, "fields 至少需要一个字段", "ARTIFACT_SPEC_EMPTY"));
    return;
  }
  fields.forEach((entry, index) => {
    const at = `${field}[${index}]`;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      errors.push(specError(at, "字段定义必须是对象", "ARTIFACT_SPEC_TYPE_INVALID"));
      return;
    }
    if (!fieldNames.some((key) => typeof entry[key] === "string" && entry[key].trim())) {
      errors.push(specError(`${at}.${fieldNames[0]}`, "字段缺少非空 name", "ARTIFACT_SPEC_FIELD_REQUIRED"));
    }
    if (typeof entry.type !== "string" || !entry.type.trim()) {
      errors.push(specError(`${at}.type`, "字段缺少非空 type", "ARTIFACT_SPEC_FIELD_REQUIRED"));
    }
  });
}

function validateStructuredSpecShape(spec, field, artifactKind, errors) {
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    errors.push(specError(field, "spec 必须是对象", "ARTIFACT_SPEC_TYPE_INVALID"));
    return;
  }
  if (spec.kind !== undefined) {
    if (typeof spec.kind !== "string" || !ARTIFACT_KINDS.includes(spec.kind)) {
      errors.push(specError(`${field}.kind`, `spec.kind 必须是 ${ARTIFACT_KINDS.join("/")} 之一`));
    }
  }
  const kind = typeof spec.kind === "string" && spec.kind.trim() ? spec.kind.trim() : artifactKind;
  if (kind === "dashboard") {
    if (spec.panels === undefined) {
      errors.push(specError(`${field}.panels`, "dashboard spec 必须包含 panels 数组", "ARTIFACT_SPEC_FIELD_REQUIRED"));
    } else {
      validateSpecPanels(spec.panels, `${field}.panels`, errors);
    }
  } else if (kind === "form") {
    if (spec.fields === undefined) {
      errors.push(specError(`${field}.fields`, "form spec 必须包含 fields 数组", "ARTIFACT_SPEC_FIELD_REQUIRED"));
    } else {
      validateSpecFields(spec.fields, `${field}.fields`, errors);
    }
  } else if (kind === "record-view") {
    if (spec.fields !== undefined) validateSpecFields(spec.fields, `${field}.fields`, errors);
    else if (spec.columns !== undefined) validateSpecFields(spec.columns, `${field}.columns`, errors);
    else errors.push(specError(`${field}.fields`, "record-view spec 必须包含 fields 或 columns 数组", "ARTIFACT_SPEC_FIELD_REQUIRED"));
  } else {
    if (spec.panels !== undefined) validateSpecPanels(spec.panels, `${field}.panels`, errors);
    if (spec.fields !== undefined) validateSpecFields(spec.fields, `${field}.fields`, errors);
  }
}

function parseStructuredContent(artifact) {
  const content = artifact?.content;
  if (typeof content !== "string" || !content.trim()) return { present: false };
  const contentType = text(artifact.contentType).toLowerCase();
  const renderer = text(artifact.renderer);
  const kind = text(artifact.kind);
  const structuredKind = ["dashboard", "form", "record-view"].includes(kind);
  const jsonish =
    contentType.includes("json") ||
    renderer === "json" ||
    renderer === "evidence" ||
    (structuredKind && (content.trimStart().startsWith("{") || content.trimStart().startsWith("[")));
  if (!jsonish) return { present: false };
  try {
    return { present: true, parsed: JSON.parse(content) };
  } catch (err) {
    return { present: true, parseError: err };
  }
}

/**
 * Server-side artifact spec check (artifact-spec/1). Draft saves intentionally
 * skip this gate; publish runs it and reports every non-compliant field.
 */
export function validateArtifactSpec(artifact = {}) {
  const errors = [];
  if (!artifact || typeof artifact !== "object" || Array.isArray(artifact)) {
    return { ok: false, schema: ARTIFACT_SPEC_SCHEMA, errors: [specError("artifact", "产物必须是对象", "ARTIFACT_SPEC_TYPE_INVALID")] };
  }
  const id = text(artifact.id);
  if (!id || !ID_RE.test(id)) errors.push(specError("id", "缺少合法的产物 id", "ARTIFACT_SPEC_FIELD_REQUIRED"));
  const title = text(artifact.title);
  if (!title) errors.push(specError("title", "缺少非空 title", "ARTIFACT_SPEC_FIELD_REQUIRED"));
  else if (title.length > 200) errors.push(specError("title", "title 不能超过 200 字符"));
  const kind = text(artifact.kind);
  if (!ARTIFACT_KINDS.includes(kind)) {
    errors.push(specError("kind", `kind 必须是 ${ARTIFACT_KINDS.join("/")} 之一`));
  }
  const audience = text(artifact.audience || "human");
  if (!ARTIFACT_AUDIENCES.includes(audience)) {
    errors.push(specError("audience", `audience 必须是 ${ARTIFACT_AUDIENCES.join("/")} 之一`));
  }
  const renderer = text(artifact.renderer || "markdown");
  const rendererInfo = ARTIFACT_RENDERERS[renderer];
  if (!rendererInfo) {
    errors.push(specError("renderer", `renderer 必须是 ${Object.keys(ARTIFACT_RENDERERS).join("/")} 之一`));
  }
  const content = artifact.content;
  if (content !== null && content !== undefined && typeof content !== "string") {
    errors.push(specError("content", "content 必须是字符串", "ARTIFACT_SPEC_TYPE_INVALID"));
  } else if (typeof content === "string" && content.length > ARTIFACT_CONTENT_MAX_CHARS) {
    errors.push(specError("content", `content 不能超过 ${ARTIFACT_CONTENT_MAX_CHARS} 字符`));
  }
  if (artifact.path !== null && artifact.path !== undefined && typeof artifact.path !== "string") {
    errors.push(specError("path", "path 必须是字符串", "ARTIFACT_SPEC_TYPE_INVALID"));
  }
  if (artifact.url !== null && artifact.url !== undefined && typeof artifact.url !== "string") {
    errors.push(specError("url", "url 必须是字符串", "ARTIFACT_SPEC_TYPE_INVALID"));
  }
  const hasContent = typeof content === "string" && content.trim().length > 0;
  const hasPath = typeof artifact.path === "string" && artifact.path.trim().length > 0;
  const hasUrl = typeof artifact.url === "string" && artifact.url.trim().length > 0;
  if (!hasContent && !hasPath && !hasUrl) {
    errors.push(specError("content", "至少需要 content / path / url 之一", "ARTIFACT_SPEC_FIELD_REQUIRED"));
  }
  if (artifact.contentType !== undefined && artifact.contentType !== null && typeof artifact.contentType !== "string") {
    errors.push(specError("contentType", "contentType 必须是字符串", "ARTIFACT_SPEC_TYPE_INVALID"));
  }

  if (artifact.spec !== undefined && artifact.spec !== null) {
    validateStructuredSpecShape(artifact.spec, "spec", kind, errors);
  }
  const metaSpec = artifact.metadata && typeof artifact.metadata === "object" && !Array.isArray(artifact.metadata) ? artifact.metadata.spec : undefined;
  if (metaSpec !== undefined && metaSpec !== null) {
    validateStructuredSpecShape(metaSpec, "metadata.spec", kind, errors);
  }

  if (renderer === "html" && hasContent) {
    if (!/<[a-z][\s\S]*>/i.test(content)) {
      errors.push(specError("content", "html 渲染器的 content 必须是 HTML 结构", "ARTIFACT_SPEC_HTML_INVALID"));
    }
  }

  const parsed = parseStructuredContent({ ...artifact, renderer, kind });
  if (parsed.present) {
    if (parsed.parseError) {
      errors.push(specError("content", "content 不是合法 JSON", "ARTIFACT_SPEC_JSON_INVALID"));
    } else {
      const value = parsed.parsed;
      if (kind === "dashboard" || kind === "form" || kind === "record-view") {
        if (!value || typeof value !== "object" || Array.isArray(value)) {
          errors.push(specError("content", `${kind} 的 JSON 内容必须是对象`, "ARTIFACT_SPEC_TYPE_INVALID"));
        } else {
          if (value.spec !== undefined && value.spec !== null) {
            validateStructuredSpecShape(value.spec, "content.spec", kind, errors);
          }
          if (value.panels !== undefined) validateSpecPanels(value.panels, "content.panels", errors);
          if (value.fields !== undefined) validateSpecFields(value.fields, "content.fields", errors);
          if (value.columns !== undefined) validateSpecFields(value.columns, "content.columns", errors);
          if (kind === "dashboard" && value.panels === undefined && !(value.spec && value.spec.panels !== undefined)) {
            errors.push(specError("content.panels", "dashboard 内容必须包含 panels 数组", "ARTIFACT_SPEC_FIELD_REQUIRED"));
          }
          if (kind === "form" && value.fields === undefined && !(value.spec && value.spec.fields !== undefined)) {
            errors.push(specError("content.fields", "form 内容必须包含 fields 数组", "ARTIFACT_SPEC_FIELD_REQUIRED"));
          }
          if (kind === "record-view" && value.fields === undefined && value.columns === undefined && !(value.spec && (value.spec.fields !== undefined || value.spec.columns !== undefined))) {
            errors.push(specError("content.fields", "record-view 内容必须包含 fields 或 columns 数组", "ARTIFACT_SPEC_FIELD_REQUIRED"));
          }
        }
      } else if (renderer === "json" || renderer === "evidence") {
        if (value === null || typeof value !== "object") {
          errors.push(specError("content", `${renderer} 渲染器的 content 必须是 JSON 对象或数组`, "ARTIFACT_SPEC_TYPE_INVALID"));
        }
      }
      if (value && typeof value === "object" && !Array.isArray(value)) {
        if (value.panels !== undefined && kind !== "dashboard" && kind !== "form" && kind !== "record-view") {
          // generic specs may still carry panel lists
          validateSpecPanels(value.panels, "content.panels", errors);
        }
        if (value.fields !== undefined && kind !== "dashboard" && kind !== "form" && kind !== "record-view") {
          validateSpecFields(value.fields, "content.fields", errors);
        }
      }
    }
  }

  return { ok: errors.length === 0, schema: ARTIFACT_SPEC_SCHEMA, errors };
}

// ── Dashboard panel freshness (artifact-panel-freshness/1) ──────────────────
//
// A dashboard artifact's panels carry their own data snapshots. Every panel is
// reviewable with the time its data was actually fetched (`fetchedAt`), and a
// refresh must not make old data look fresh: panels whose snapshot did not
// advance (explicitly kept/stale, still at the previous snapshot's fetchedAt,
// or fetched before the refresh boundary) are marked stale while keeping their
// true fetch time. A panel snapshot with no fetch time is never blanked into
// "fresh": it explicitly says 时间未知.

const PANEL_FETCHED_AT_KEYS = [
  "fetchedAt",
  "fetched_at",
  "dataFetchedAt",
  "data_fetched_at",
  "snapshotAt",
  "snapshot_at",
  "asOf",
  "as_of",
];

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function firstPanelTimestamp(object) {
  if (!isPlainObject(object)) return undefined;
  for (const key of PANEL_FETCHED_AT_KEYS) {
    if (hasOwn(object, key) && object[key] !== null && object[key] !== "") return object[key];
  }
  for (const nestedKey of ["snapshot", "data", "meta", "metadata"]) {
    const nested = object[nestedKey];
    if (!isPlainObject(nested)) continue;
    for (const key of PANEL_FETCHED_AT_KEYS) {
      if (hasOwn(nested, key) && nested[key] !== null && nested[key] !== "") return nested[key];
    }
  }
  return undefined;
}

function panelTimestampMs(value) {
  if (value === undefined || value === null || value === "") return null;
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : null;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return null;
    // 10-digit epoch seconds are normalized to ms; 13-digit values are already ms.
    return value < 1e12 ? Math.trunc(value * 1000) : Math.trunc(value);
  }
  if (typeof value === "string") {
    const s = value.trim();
    if (!s) return null;
    if (/^\d{10,13}$/.test(s)) return panelTimestampMs(Number(s));
    const ms = Date.parse(s);
    return Number.isFinite(ms) ? ms : null;
  }
  return null;
}

function panelEntry(raw, index) {
  const panel = isPlainObject(raw) ? raw : {};
  const id = text(panel.id ?? panel.key ?? panel.name) || `panel-${index + 1}`;
  const title = text(panel.title ?? panel.label ?? panel.name);
  return {
    ...panel,
    id,
    ...(title ? { title } : {}),
    ...(text(panel.type) ? { type: text(panel.type) } : {}),
  };
}

function panelMarkedStale(panel) {
  if (!isPlainObject(panel)) return false;
  if (panel.kept === true || panel.stale === true || panel.status === "stale") return true;
  if (panel.freshness === "stale") return true;
  return isPlainObject(panel.freshness) && (panel.freshness.state === "stale" || panel.freshness.stale === true);
}

/** Extract dashboard panel snapshots from content JSON, merged over spec definitions. */
export function extractArtifactPanels(artifact) {
  if (!isPlainObject(artifact)) return [];
  let contentObject = null;
  if (typeof artifact.content === "string" && artifact.content.trim()) {
    try {
      const parsed = JSON.parse(artifact.content);
      if (isPlainObject(parsed)) contentObject = parsed;
    } catch {
      contentObject = null;
    }
  }
  const contentPanels = Array.isArray(contentObject?.panels)
    ? contentObject.panels
    : Array.isArray(contentObject?.spec?.panels)
      ? contentObject.spec.panels
      : null;
  const specPanels = Array.isArray(artifact.spec?.panels)
    ? artifact.spec.panels
    : Array.isArray(artifact.metadata?.spec?.panels)
      ? artifact.metadata.spec.panels
      : null;
  if (!contentPanels && !specPanels) return [];
  const byId = new Map();
  const ordered = [];
  const append = (raw, index) => {
    const entry = panelEntry(raw, index);
    const existing = byId.get(entry.id);
    if (existing) {
      Object.assign(existing, entry);
      return;
    }
    byId.set(entry.id, entry);
    ordered.push(entry);
  };
  if (specPanels) specPanels.forEach(append);
  if (contentPanels) contentPanels.forEach(append);
  return ordered.map((panel) => ({ ...panel, title: text(panel.title) || panel.id }));
}

/**
 * Annotate panels with their real fetch time and freshness state. Never mutates
 * inputs. `previousPanels` is the snapshot before a refresh; a panel whose
 * fetchedAt did not advance is stale. `refreshedAt` is an optional refresh
 * boundary (e.g. metadata.refreshedAt taken when the refresh started): a panel
 * fetched before it is stale.
 */
export function buildPanelFreshness(panels = [], { previousPanels = [], refreshedAt = null } = {}) {
  const previousById = new Map();
  asArray(previousPanels).forEach((raw, index) => {
    const entry = panelEntry(raw, index);
    previousById.set(entry.id, entry);
  });
  const refreshMs = panelTimestampMs(refreshedAt);
  let fresh = 0;
  let staleCount = 0;
  let unknown = 0;
  const annotated = asArray(panels).map((raw, index) => {
    const panel = panelEntry(raw, index);
    const fetchedMs = panelTimestampMs(firstPanelTimestamp(panel));
    const fetchedIso = fetchedMs === null ? null : new Date(fetchedMs).toISOString();
    const markedStale = panelMarkedStale(panel);
    const previous = previousById.get(panel.id) ?? null;
    const previousMs = previous ? panelTimestampMs(firstPanelTimestamp(previous)) : null;
    const keptAfterRefresh = previousMs !== null && fetchedMs !== null && fetchedMs <= previousMs;
    const beforeRefresh = refreshMs !== null && fetchedMs !== null && fetchedMs < refreshMs;
    const stale = markedStale || keptAfterRefresh || beforeRefresh;
    let state = "fresh";
    let reason = null;
    let staleBecause = null;
    if (fetchedMs === null) {
      state = "unknown";
      reason = "面板快照没有取数时间";
    } else if (stale) {
      state = "stale";
      if (markedStale) {
        staleBecause = "kept";
        reason = "面板快照标记为陈旧（刷新未更新，仍为旧数据）";
      } else if (keptAfterRefresh) {
        staleBecause = "kept";
        reason = "刷新后仍为旧数据（取数时间未前进）";
      } else {
        staleBecause = "before_refresh";
        reason = "取数时间早于本次刷新";
      }
    }
    if (state === "fresh") fresh += 1;
    else if (state === "stale") staleCount += 1;
    else unknown += 1;
    const badges = [];
    if (fetchedMs === null) badges.push(PANEL_TIME_UNKNOWN_LABEL);
    if (stale) badges.push(PANEL_STALE_LABEL);
    return {
      id: panel.id,
      title: text(panel.title) || panel.id,
      type: text(panel.type) || null,
      fetchedAt: fetchedMs,
      fetchedAtIso: fetchedIso,
      fetchedAtLabel: fetchedIso ?? PANEL_TIME_UNKNOWN_LABEL,
      timeLabel: fetchedIso ?? PANEL_TIME_UNKNOWN_LABEL,
      timeKnown: fetchedMs !== null,
      timeUnknown: fetchedMs === null,
      state,
      fresh: state === "fresh",
      stale,
      staleLabel: stale ? PANEL_STALE_LABEL : null,
      badges,
      ...(reason ? { reason } : {}),
      ...(staleBecause ? { staleBecause } : {}),
    };
  });
  return {
    schema: ARTIFACT_PANEL_SCHEMA,
    total: annotated.length,
    fresh,
    stale: staleCount,
    unknown,
    ...(refreshMs !== null ? { refreshedAt: new Date(refreshMs).toISOString() } : {}),
    panels: annotated,
  };
}

export function annotateArtifactPanels(artifact, { previousArtifact = null, previousPanels = null, refreshedAt = null } = {}) {
  const panels = extractArtifactPanels(artifact);
  if (panels.length === 0) return buildPanelFreshness([]);
  const previous = previousPanels ?? (previousArtifact ? extractArtifactPanels(previousArtifact) : []);
  const boundary = refreshedAt ?? artifact?.metadata?.refreshedAt ?? artifact?.refreshedAt ?? null;
  return buildPanelFreshness(panels, { previousPanels: previous, refreshedAt: boundary });
}

export function buildPublishedSnapshot(artifact, { now = Date.now(), actor = null } = {}) {
  if (!artifact) return null;
  const publishedAt = Number(now) || Date.now();
  return {
    ...artifact,
    status: "published",
    publishedAt,
    updatedBy: text(actor) || artifact.updatedBy || artifact.owner || "unknown",
    updatedAt: publishedAt,
  };
}

export function canPublishArtifact(artifact, reviews = []) {
  if (!artifact) return { ok: false, reason: "ARTIFACT_NOT_FOUND", message: "产出物不存在" };
  if (artifact.status === "archived") return { ok: false, reason: "ARTIFACT_ARCHIVED", message: "已归档产出物不能发布" };
  if (artifact.status === "published") return { ok: true, reason: "ALREADY_PUBLISHED", message: "当前版本已发布" };
  const specCheck = validateArtifactSpec(artifact);
  if (!specCheck.ok) {
    const fields = [...new Set(specCheck.errors.map((e) => e.field))];
    return {
      ok: false,
      reason: "ARTIFACT_SPEC_INVALID",
      message: `草稿结构不符合服务端 spec：${fields.join(", ")} 不合规`,
      fields,
      errors: specCheck.errors,
      reviewState: deriveArtifactReviewState(artifact, reviews).state,
    };
  }
  const reviewState = deriveArtifactReviewState(artifact, reviews);
  if (reviewState.state !== "approved") {
    return {
      ok: false,
      reason: "ARTIFACT_APPROVAL_REQUIRED",
      message: "当前版本还没有通过的评审；请先由评审人 approve",
      reviewState: reviewState.state,
    };
  }
  return { ok: true, reason: "APPROVED", message: "当前版本已通过评审，可以发布", reviewState: reviewState.state };
}

export function summarizeArtifact(artifact, reviews = [], { includeContent = false, published = null } = {}) {
  if (!artifact) return null;
  const reviewState = deriveArtifactReviewState(artifact, reviews);
  const publish = canPublishArtifact(artifact, reviews);
  const { content, ...rest } = artifact;
  const hasUnpublishedChanges = Boolean(
    published &&
      (artifact.checksum !== published.checksum ||
        artifact.contentChecksum !== published.contentChecksum ||
        Number(artifact.revision) !== Number(published.revision)),
  );
  const panelFreshness = annotateArtifactPanels(artifact, {
    previousArtifact: published && hasUnpublishedChanges ? published : null,
  });
  let publishedSummary = null;
  if (published) {
    const { content: publishedContent, ...publishedRest } = published;
    const publishedPanelFreshness = annotateArtifactPanels(published);
    publishedSummary = {
      ...publishedRest,
      kindLabel: artifactKindLabel(published.kind),
      statusLabel: artifactStatusLabel(published.status),
      rendererInfo: artifactRendererInfo(published.renderer),
      ...(publishedPanelFreshness.total > 0 ? { panelFreshness: publishedPanelFreshness } : {}),
      ...(includeContent ? { content: publishedContent } : { hasContent: Boolean(publishedContent) }),
    };
  }
  return {
    ...rest,
    kindLabel: artifactKindLabel(artifact.kind),
    statusLabel: artifactStatusLabel(artifact.status),
    rendererInfo: artifactRendererInfo(artifact.renderer),
    reviewState,
    canPublish: publish.ok,
    publishGate: publish,
    ...(panelFreshness.total > 0 ? { panelFreshness } : {}),
    published: publishedSummary,
    hasPublished: Boolean(published),
    hasUnpublishedChanges,
    ...(published
      ? {
          publishedRevision: published.revision ?? null,
          publishedVersion: published.version ?? null,
          liveRevision: published.revision ?? null,
          liveVersion: published.version ?? null,
        }
      : { publishedRevision: null, publishedVersion: null, liveRevision: null, liveVersion: null }),
    ...(includeContent ? { content } : { hasContent: Boolean(content) }),
  };
}

export function buildArtifactStats(summaries = []) {
  const list = asArray(summaries).filter(Boolean);
  const byKind = {};
  const byStatus = {};
  const byRenderer = {};
  const byAudience = {};
  for (const kind of ARTIFACT_KINDS) byKind[kind] = 0;
  for (const status of ARTIFACT_STATUSES) byStatus[status] = 0;
  for (const renderer of Object.keys(ARTIFACT_RENDERERS)) byRenderer[renderer] = 0;
  for (const audience of ARTIFACT_AUDIENCES) byAudience[audience] = 0;
  let published = 0;
  let humanFacing = 0;
  let pendingReview = 0;
  let approved = 0;
  let changesRequested = 0;
  for (const item of list) {
    if (item.kind in byKind) byKind[item.kind] += 1;
    if (item.status in byStatus) byStatus[item.status] += 1;
    if (item.renderer in byRenderer) byRenderer[item.renderer] += 1;
    if (item.audience in byAudience) byAudience[item.audience] += 1;
    if (item.status === "published") published += 1;
    if (item.audience === "human" || item.audience === "both") humanFacing += 1;
    if (item.status === "in_review") pendingReview += 1;
    if (item.status === "approved") approved += 1;
    if (item.status === "changes_requested") changesRequested += 1;
  }
  return {
    schema: ARTIFACT_LEDGER_SCHEMA,
    total: list.length,
    humanFacing,
    published,
    pendingReview,
    approved,
    changesRequested,
    byKind,
    byStatus,
    byRenderer,
    byAudience,
  };
}

export function buildArtifactOverview({ tenantId = null, summaries = [], generatedAt = new Date().toISOString() } = {}) {
  const stats = buildArtifactStats(summaries);
  return {
    ok: true,
    schema: ARTIFACT_LEDGER_SCHEMA,
    tenantId,
    generatedAt,
    stats,
    artifacts: summaries,
  };
}

/**
 * Annotate freshness for path-backed artifacts. `probe(path)` should return
 * `{ exists, mtimeMs?, sha256?, text? }`; never mutates inputs.
 */
export function annotateArtifactFreshness(artifact, probe, checkedAt = new Date().toISOString()) {
  if (!artifact) return artifact;
  if (!artifact.path) {
    return {
      ...artifact,
      freshness: {
        state: artifact.url ? "external" : "unchecked",
        checkedAt,
      },
    };
  }
  let probed;
  try {
    probed = typeof probe === "function" ? probe(artifact.path, artifact) : null;
  } catch {
    probed = { exists: false };
  }
  if (!probed || probed.exists !== true) {
    return { ...artifact, freshness: { state: "missing", checkedAt, reason: "文件不存在" } };
  }
  const mtimeMs = Number(probed.mtimeMs);
  const currentSha = artifact.contentChecksum ?? sha256Content(artifact.content);
  let state = "ok";
  let reason;
  if (probed.sha256 && currentSha && probed.sha256 !== currentSha) {
    state = "modified";
    reason = "文件内容与账本记录不一致";
  } else if (typeof probed.text === "string" && typeof artifact.content === "string" && probed.text !== artifact.content) {
    state = "modified";
    reason = "文件内容与账本记录不一致";
  } else if (Number.isFinite(mtimeMs) && mtimeMs > Number(artifact.updatedAt ?? 0) + 2000) {
    state = "modified";
    reason = "文件在账本登记之后被修改";
  }
  return {
    ...artifact,
    freshness: {
      state,
      checkedAt,
      ...(reason ? { reason } : {}),
      ...(Number.isFinite(mtimeMs) ? { fileMtimeMs: mtimeMs } : {}),
    },
  };
}

export default {
  ARTIFACT_SCHEMA,
  ARTIFACT_REVIEW_SCHEMA,
  ARTIFACT_EVENT_SCHEMA,
  ARTIFACT_LEDGER_SCHEMA,
  ARTIFACT_SPEC_SCHEMA,
  ARTIFACT_PANEL_SCHEMA,
  PANEL_TIME_UNKNOWN_LABEL,
  PANEL_STALE_LABEL,
  ARTIFACT_KINDS,
  ARTIFACT_AUDIENCES,
  ARTIFACT_STATUSES,
  ARTIFACT_REVIEW_DECISIONS,
  ARTIFACT_RENDERERS,
  ARTIFACT_RENDERER_LIST,
  ArtifactLedgerError,
  inferArtifactRenderer,
  makeArtifactId,
  normalizeArtifact,
  normalizeArtifactReview,
  normalizeArtifactEvent,
  deriveArtifactReviewState,
  validateArtifactSpec,
  extractArtifactPanels,
  buildPanelFreshness,
  annotateArtifactPanels,
  buildPublishedSnapshot,
  canPublishArtifact,
  summarizeArtifact,
  buildArtifactStats,
  buildArtifactOverview,
  annotateArtifactFreshness,
};