import { lt, ltFmt } from "../local-i18n.ts";
// ── Facet ACP chat client (multi-harness conversation surface) ──────────────
//
// Thin browser client for `/api/acp-chat/*` (facet/acp-chat.js):
//   · harness discovery + cwd-scoped session CRUD
//   · one turn over SSE with delta / thinking / tool / error / done events
//
// The SSE frame parser is pure and exported so node --test can cover chunk
// boundaries without a browser.

export interface AcpAgentInfo {
  name?: string;
  title?: string;
  version?: string;
}

export interface AcpConfigOptionValue {
  value: string;
  name: string;
  description?: string;
}

export interface AcpConfigOption {
  id: string;
  name?: string;
  description?: string;
  category?: string;
  type?: string;
  currentValue?: string;
  options: AcpConfigOptionValue[];
}

export interface AcpModesInfo {
  currentModeId?: string | null;
  availableModes?: { id: string; name?: string }[];
}

export interface AcpContextControls {
  injectPublishedRules: boolean;
}

export interface AcpTurnContextMeta {
  publishedRules?: number;
  mentions?: string[];
  attachments?: number;
}

export interface AcpHarnessInfo {
  id: string;
  label: string;
  installed: boolean;
  /** ready | needs-install | unavailable */
  installState?: "ready" | "needs-install" | "unavailable" | string;
  installable?: boolean;
  installReason?: string | null;
  /** local | binary | npx | uvx | null */
  transport?: string | null;
  source?: "curated" | "acp-registry" | string;
  registryId?: string | null;
  registryVersion?: string | null;
  description?: string;
  repository?: string | null;
  website?: string | null;
  license?: string | null;
  authors?: string[];
  models: string[];
  modelOptions?: AcpConfigOptionValue[];
  defaultModel: string;
  agentInfo?: AcpAgentInfo | null;
  version?: string | null;
  configOptions?: AcpConfigOption[];
  capabilities?: Record<string, unknown>;
}

export interface AcpRegistryInfo {
  source?: string;
  updatedAt?: string | null;
  stale?: boolean;
  version?: string | null;
  count?: number;
  extraCount?: number;
}

export interface AcpHarnessesResponse {
  harnesses: AcpHarnessInfo[];
  registry?: AcpRegistryInfo;
  defaultCwd: string;
  home: string;
}

export interface AcpAbilityRef {
  id: string;
  range?: string | null;
}

export interface AcpMountedAbility {
  id: string | null;
  version: string | null;
  digest: string | null;
}

export interface AcpAbilityMount {
  mountId?: string | null;
  digest?: string | null;
  resolvedAt?: string | null;
  refreshedAt?: string | null;
  abilities?: AcpMountedAbility[];
}

export interface AcpSessionSummary {
  id: string;
  harness: string;
  cwd: string;
  model?: string | null;
  effort?: string | null;
  agentInfo?: AcpAgentInfo | null;
  title: string;
  createdAt: string;
  updatedAt: string;
  turnCount: number;
  running: boolean;
  lastStatus?: string | null;
  abilityRefs?: AcpAbilityRef[];
  packId?: string | null;
  abilityMount?: AcpAbilityMount | null;
}

export type AcpToolStatus = "running" | "ok" | "error";

export interface AcpTextBlock {
  kind: "text";
  id: string;
  text: string;
}

export interface AcpThinkingBlock {
  kind: "thinking";
  id: string;
  text: string;
}

export interface AcpToolDiff {
  path: string;
  oldText?: string;
  newText?: string;
}

export interface AcpToolTrailBlock {
  kind: "toolTrail";
  id: string;
  turn?: number;
  step?: number;
  name: string;
  argsSummary: string;
  status: AcpToolStatus;
  durationMs?: number;
  resultSummary?: string;
  rawInputText?: string;
  resultFull?: string;
  diffs?: AcpToolDiff[];
  toolKind?: string;
}

export interface AcpPlanEntry {
  content: string;
  priority?: string;
  status?: string;
}

export interface AcpContextUsage {
  used: number | null;
  size: number | null;
  cost?: unknown;
  updatedAt?: string;
}

export interface AcpPermissionOption {
  optionId: string;
  name: string;
  kind?: string;
}

export interface AcpPermissionRequest {
  id: string;
  createdAt?: string;
  toolCallId?: string | null;
  title: string;
  kind?: string;
  rawInputText?: string;
  options: AcpPermissionOption[];
}

export type AcpBlock = AcpTextBlock | AcpThinkingBlock | AcpToolTrailBlock;

export interface AcpAvailableCommand {
  name: string;
  description?: string;
  input?: { hint?: string } | null;
}

export interface AcpTurnAttachment {
  id: string;
  name: string;
  mimeType?: string | null;
  size?: number | null;
  kind?: string | null;
  url?: string;
}

export interface AcpTurnInput {
  text: string;
  attachments?: string[];
}

export interface AcpUploadedAttachment {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: string;
  url?: string;
}

export interface AcpFileSuggestion {
  path: string;
  name: string;
  kind: "file" | "dir";
}

export interface AcpTurn {
  id: string;
  at?: string;
  userText: string;
  attachments?: AcpTurnAttachment[];
  blocks: AcpBlock[];
  plan?: AcpPlanEntry[];
  status: "running" | "done" | "error" | "cancelled";
  error?: string | null;
  stopReason?: string | null;
  usage?: unknown;
  durationMs?: number | null;
  model?: string | null;
  effort?: string | null;
  contextMeta?: AcpTurnContextMeta | null;
}

export interface AcpContextBlockSummary {
  type: string;
  bytes?: number | null;
  chars?: number | null;
  truncated?: boolean;
  text?: string;
  mimeType?: string | null;
  uri?: string | null;
  embedded?: boolean;
  media?: boolean;
  estimatedTokens?: number | null;
  note?: string;
}

export interface AcpContextRuleRef {
  publicationId?: string | null;
  path?: string | null;
  title?: string | null;
  contentHash?: string | null;
  chars?: number | null;
  content?: string | null;
  status?: string | null;
}

export interface AcpContextMentionRef {
  name?: string | null;
  path?: string | null;
  mimeType?: string | null;
  size?: number | null;
}

export interface AcpContextAttachmentRef {
  id?: string | null;
  name?: string | null;
  mimeType?: string | null;
  size?: number | null;
  kind?: string | null;
}

export interface AcpContextSection {
  id: "rules" | "user" | "attachments_mentions" | string;
  label: string;
  bytes: number | null;
  chars: number | null;
  estimatedTokens?: number | null;
  truncated?: boolean;
  text?: string;
  empty?: boolean;
  captured?: boolean;
  note?: string;
  blocks?: AcpContextBlockSummary[];
}

export interface AcpContextTurnManifest {
  version: number;
  captured: boolean;
  capturedAt: string | null;
  note?: string;
  acpSessionId: string | null;
  cwd: string | null;
  model: string | null;
  effort: string | null;
  promptHash: string | null;
  blocks: AcpContextBlockSummary[];
  sections: AcpContextSection[];
  rules: AcpContextRuleRef[];
  mentions: AcpContextMentionRef[];
  attachments: AcpContextAttachmentRef[];
  totals: {
    blocks: number;
    bytes: number | null;
    chars: number | null;
    extraBlocks: number;
    estimatedTokens?: number | null;
    estimatedTokensComplete?: boolean;
    estimateMethod?: string;
    mediaBlocks?: number;
  };
}

export interface AcpContextTurnSnapshot {
  id: string | null;
  index: number;
  at: string | null;
  status: string | null;
  model: string | null;
  effort: string | null;
  captured: boolean;
  promptHash: string | null;
  totals: AcpContextTurnManifest["totals"] | null;
  rules: AcpContextRuleRef[];
  mentions: AcpContextMentionRef[];
  attachments: AcpContextAttachmentRef[];
  usage: unknown;
  contextMeta: AcpTurnContextMeta | null;
  manifest: AcpContextTurnManifest;
}

export interface AcpContextFacetBucket {
  bytes: number | null;
  chars: number | null;
  estimatedTokens: number | null;
  blocks?: number | null;
}

export interface AcpContextFacets {
  captured: boolean;
  estimateMethod: string;
  mediaBlocks: number;
  rules: AcpContextFacetBucket;
  user: AcpContextFacetBucket;
  attachmentsMentions: AcpContextFacetBucket;
  visibleEstimatedTokens: number | null;
  unattributedTokens: number | null;
  unattributedLabel: string | null;
}

export interface AcpContextDiagnostic {
  severity: "info" | "warn" | "danger";
  code: string;
  message: string;
}

export interface AcpContextSnapshot {
  schemaVersion: number;
  generatedAt: string;
  links: { json: string; markdown: string };
  session: {
    id: string;
    title: string;
    harness: string;
    cwd: string;
    model: string | null;
    effort: string | null;
    createdAt: string | null;
    updatedAt: string | null;
    turnCount: number;
    running: boolean;
    acpSessionId: string | null;
    contextControls: { injectPublishedRules: boolean };
  };
  contextWindow: {
    usage: AcpContextUsage | null;
    percent: number | null;
    level: "normal" | "warn" | "danger" | null;
    usedTokens?: number | null;
    sizeTokens?: number | null;
    freeTokens?: number | null;
    overTokens?: number | null;
    lastTurnUsage: AcpContextUsage | null;
    breakdown: {
      visible: boolean;
      captured?: boolean;
      measured?: boolean;
      knownPromptBytes: number | null;
      knownPromptEstimatedTokens?: number | null;
      freeTokens?: number | null;
      overTokens?: number | null;
      updatedAt?: string | null;
      cost?: unknown;
      estimateMethod?: string;
      mediaBlocks?: number;
      facets?: AcpContextFacets | null;
      note: string;
    };
    diagnostics?: AcpContextDiagnostic[];
  };
  harness: {
    id: string;
    label?: string | null;
    transport?: string | null;
    version?: string | number | null;
    source?: string | null;
    repository?: string | null;
    agentInfo: AcpAgentInfo | null;
    protocolVersion: number | null;
    authMethods: Array<{ id: string; name?: string; description?: string }>;
    capabilities: Record<string, unknown> | null;
    modes: AcpModesInfo | null;
    configOptions: AcpConfigOption[];
    availableCommands: AcpAvailableCommand[];
  };
  injection: {
    enabled: boolean;
    activeRulesNow: AcpContextRuleRef[] | null;
    lastTurnRules: AcpContextRuleRef[];
  };
  latestPrompt: {
    turnId: string | null;
    at: string | null;
    captured: boolean;
    promptHash: string | null;
    totals: AcpContextTurnManifest["totals"] | null;
    manifest: AcpContextTurnManifest;
  } | null;
  turns: AcpContextTurnSnapshot[];
}

export interface AcpSessionDetail extends AcpSessionSummary {
  turns: AcpTurn[];
  availableCommands?: AcpAvailableCommand[];
  capabilities?: Record<string, unknown> | null;
  contextUsage?: AcpContextUsage | null;
  pendingPermissions?: AcpPermissionRequest[];
  configOptions?: AcpConfigOption[];
  modes?: AcpModesInfo | null;
  contextControls?: AcpContextControls | null;
}

export interface AcpSessionConfigResponse {
  id: string;
  agentInfo?: AcpAgentInfo | null;
  configOptions?: AcpConfigOption[];
  modes?: AcpModesInfo | null;
  model?: string | null;
  effort?: string | null;
  configWarning?: string;
}

/** Find an ACP config option by category (model/thought_level) or exact id. */
export function findAcpConfigOption(
  options: readonly AcpConfigOption[] | null | undefined,
  categoryOrId: "model" | "thought_level" | string,
): AcpConfigOption | null {
  const list = Array.isArray(options) ? options : [];
  if (categoryOrId === "model") {
    return list.find((option) => option.category === "model" || option.id === "model") ?? null;
  }
  if (categoryOrId === "thought_level") {
    return (
      list.find(
        (option) => option.category === "thought_level" || option.id === "effort" || option.id === "reasoning_effort",
      ) ?? null
    );
  }
  return list.find((option) => option.id === categoryOrId) ?? null;
}

/** Context window usage percentage (0-100, rounded), or null when not reported. */
export function contextUsagePercent(usage: AcpContextUsage | null | undefined): number | null {
  if (usage?.used === null || usage?.used === undefined) return null;
  if (usage?.size === null || usage?.size === undefined) return null;
  const used = Number(usage.used);
  const size = Number(usage.size);
  if (!Number.isFinite(used) || !Number.isFinite(size) || size <= 0 || used < 0) return null;
  return Math.max(0, Math.min(100, Math.round((used / size) * 100)));
}

export function contextUsageLevel(usage: AcpContextUsage | null | undefined): "normal" | "warn" | "danger" | null {
  const percent = contextUsagePercent(usage);
  if (percent === null) return null;
  if (percent >= 90) return "danger";
  if (percent >= 75) return "warn";
  return "normal";
}

export interface AcpStreamEvent {
  event: string;
  data: Record<string, unknown>;
}

function parseSseFrame(frame: string): AcpStreamEvent | null {
  let event = "message";
  const dataLines: string[] = [];
  for (const rawLine of frame.split("\n")) {
    if (rawLine.startsWith("event:")) event = rawLine.slice(6).trim();
    else if (rawLine.startsWith("data:")) dataLines.push(rawLine.slice(5).trimStart());
  }
  if (dataLines.length === 0) return null;
  const raw = dataLines.join("\n");
  let data: Record<string, unknown>;
  try {
    const parsed = JSON.parse(raw);
    data = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : { value: parsed };
  } catch {
    data = { value: raw };
  }
  return { event, data };
}

/** Parse complete SSE frames out of a buffered chunk; returns the leftover. */
export function parseSseBuffer(buffer: string, flush = false): { events: AcpStreamEvent[]; rest: string } {
  const normalized = buffer.replace(/\r\n/g, "\n");
  let rest = normalized;
  const events: AcpStreamEvent[] = [];
  let idx = rest.indexOf("\n\n");
  while (idx >= 0) {
    const frame = rest.slice(0, idx);
    rest = rest.slice(idx + 2);
    const ev = parseSseFrame(frame);
    if (ev) events.push(ev);
    idx = rest.indexOf("\n\n");
  }
  if (flush && rest.trim()) {
    const ev = parseSseFrame(rest);
    if (ev) events.push(ev);
    rest = "";
  }
  return { events, rest };
}

type ApiError = Error & { status?: number; code?: string };

async function readError(res: Response): Promise<ApiError> {
  let body: Record<string, unknown> | null = null;
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    body = null;
  }
  const err = new Error(String(body?.error ?? `HTTP ${res.status}`)) as ApiError;
  err.status = res.status;
  if (typeof body?.code === "string") err.code = body.code;
  return err;
}

async function requestJson<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const res = await fetch(url, { credentials: "same-origin", ...init, headers });
  if (!res.ok) throw await readError(res);
  return (await res.json()) as T;
}

export function listAcpHarnesses(): Promise<AcpHarnessesResponse> {
  return requestJson<AcpHarnessesResponse>("/api/acp-chat/harnesses");
}

/** Download + verify a registry harness build for this host (no-op for npx/uvx entries). */
export function installAcpHarness(id: string): Promise<{
  harnessId: string;
  installed: boolean;
  transport?: string | null;
  version?: string | null;
  alreadyInstalled?: boolean;
  sha256?: string;
  checksumVerified?: boolean;
  harness?: AcpHarnessInfo | null;
}> {
  return requestJson(`/api/acp-chat/harnesses/${encodeURIComponent(id)}/install`, {
    method: "POST",
    body: "{}",
  });
}

export function refreshAcpRegistry(): Promise<{
  ok: boolean;
  registry?: AcpRegistryInfo;
}> {
  return requestJson("/api/acp-chat/registry/refresh", { method: "POST", body: "{}" });
}

export async function listAcpSessions(): Promise<AcpSessionSummary[]> {
  const body = await requestJson<{ sessions: AcpSessionSummary[] }>("/api/acp-chat/sessions");
  return Array.isArray(body.sessions) ? body.sessions : [];
}

export function createAcpSession(input: {
  harness: string;
  cwd: string;
  model?: string | null;
  effort?: string | null;
  abilityRefs?: AcpAbilityRef[];
  packId?: string | null;
}): Promise<AcpSessionSummary> {
  return requestJson<AcpSessionSummary>("/api/acp-chat/sessions", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

/** Live-switch a Harness-reported session config option (model, effort, ...). */
export function updateAcpSessionConfig(
  id: string,
  input: { configId: string; value: string },
): Promise<AcpSessionConfigResponse> {
  return requestJson<AcpSessionConfigResponse>(`/api/acp-chat/sessions/${encodeURIComponent(id)}/config`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function updateAcpSessionContext(
  id: string,
  input: { injectPublishedRules?: boolean },
): Promise<{ id: string; contextControls: AcpContextControls }> {
  return requestJson<{ id: string; contextControls: AcpContextControls }>(
    `/api/acp-chat/sessions/${encodeURIComponent(id)}/context`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export function getAcpSession(id: string): Promise<AcpSessionDetail> {
  return requestJson<AcpSessionDetail>(`/api/acp-chat/sessions/${encodeURIComponent(id)}`);
}

/** Agent- and human-readable Context Inspector snapshot for one session. */
export function getAcpContextSnapshot(id: string): Promise<AcpContextSnapshot> {
  return requestJson<AcpContextSnapshot>(`/api/acp-chat/sessions/${encodeURIComponent(id)}/context`);
}

/** Markdown projection of the Context snapshot (for copy / agent ingestion). */
export async function getAcpContextMarkdown(id: string): Promise<string> {
  const res = await fetch(`/api/acp-chat/sessions/${encodeURIComponent(id)}/context?format=markdown`, {
    credentials: "same-origin",
    headers: { Accept: "text/markdown" },
  });
  if (!res.ok) throw await readError(res);
  return res.text();
}

export function cancelAcpTurn(id: string): Promise<{ cancelled: boolean }> {
  return requestJson<{ cancelled: boolean }>(`/api/acp-chat/sessions/${encodeURIComponent(id)}/cancel`, {
    method: "POST",
    body: "{}",
  });
}

export function renameAcpSession(id: string, title: string): Promise<AcpSessionSummary> {
  return requestJson<AcpSessionSummary>(`/api/acp-chat/sessions/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ title }),
  });
}

export interface AcpResolvePermissionResponse {
  id: string;
  outcome: "selected" | "cancelled";
  optionId: string | null;
}

export function resolveAcpPermission(
  sessionId: string,
  permissionId: string,
  input: { optionId?: string; cancel?: boolean },
): Promise<AcpResolvePermissionResponse> {
  return requestJson<AcpResolvePermissionResponse>(
    `/api/acp-chat/sessions/${encodeURIComponent(sessionId)}/permissions/${encodeURIComponent(permissionId)}`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export interface AcpWarmSessionResponse {
  id: string;
  availableCommands: AcpAvailableCommand[];
  agentInfo?: AcpAgentInfo | null;
  configOptions?: AcpConfigOption[];
  modes?: AcpModesInfo | null;
  model?: string | null;
  effort?: string | null;
  configWarning?: string;
}

/** Start the session's ACP child (idempotent) so `/` commands are available on a fresh draft. */
export function warmAcpSession(id: string): Promise<AcpWarmSessionResponse> {
  return requestJson<AcpWarmSessionResponse>(`/api/acp-chat/sessions/${encodeURIComponent(id)}/warm`, {
    method: "POST",
    body: "{}",
  });
}

export function deleteAcpSession(id: string): Promise<{ deleted: boolean }> {
  return requestJson<{ deleted: boolean }>(`/api/acp-chat/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
}

export async function uploadAcpAttachment(
  sessionId: string,
  file: File,
  signal?: AbortSignal,
): Promise<AcpUploadedAttachment> {
  const form = new FormData();
  form.append("file", file, file.name || "file");
  const res = await fetch(`/api/acp-chat/sessions/${encodeURIComponent(sessionId)}/uploads`, {
    method: "POST",
    credentials: "same-origin",
    body: form,
    signal,
  });
  if (!res.ok) throw await readError(res);
  return (await res.json()) as AcpUploadedAttachment;
}

export async function listAcpFiles(
  sessionId: string,
  query = "",
  signal?: AbortSignal,
): Promise<AcpFileSuggestion[]> {
  const qs = query ? `?q=${encodeURIComponent(query)}` : "";
  const body = await requestJson<{ files: AcpFileSuggestion[] }>(
    `/api/acp-chat/sessions/${encodeURIComponent(sessionId)}/files${qs}`,
    { signal },
  );
  return Array.isArray(body.files) ? body.files : [];
}

/** List workspace files for an unsent draft without persisting an empty session. */
export async function listAcpDraftFiles(
  cwd: string,
  query = "",
  signal?: AbortSignal,
): Promise<AcpFileSuggestion[]> {
  const params = new URLSearchParams({ cwd });
  if (query) params.set("q", query);
  const body = await requestJson<{ files: AcpFileSuggestion[] }>(`/api/acp-chat/files?${params.toString()}`, { signal });
  return Array.isArray(body.files) ? body.files : [];
}


// ── Workspace panel types & API (files, Git, command terminal) ──────────────
export interface AcpWorkspaceTreeEntry {
  name: string;
  path: string;
  kind: "dir" | "file";
  size: number | null;
  mtimeMs: number;
}

export interface AcpWorkspaceTreeResponse {
  root: string;
  path: string;
  entries: AcpWorkspaceTreeEntry[];
}

export interface AcpWorkspaceFileInfo {
  path: string;
  name: string;
  size: number;
  mtimeMs: number;
  kind: "text" | "image" | "binary" | "too_large";
  mime?: string;
  language?: string;
  text?: string;
  rawUrl?: string;
  maxBytes?: number;
}

export interface AcpWorkspaceSaveResult {
  path: string;
  size: number;
  mtimeMs: number;
}

export interface AcpGitFile {
  path: string;
  oldPath?: string | null;
  index: string;
  worktree: string;
  status: string;
}

export interface AcpGitHead {
  hash: string;
  subject: string;
  author?: string;
  date?: string;
}

export interface AcpGitStatus {
  cwd?: string;
  isRepo: boolean;
  repoRoot?: string;
  branch?: string | null;
  detached?: boolean;
  upstream?: string | null;
  ahead?: number;
  behind?: number;
  files?: AcpGitFile[];
  head?: AcpGitHead | null;
}

export interface AcpGitDiffResponse {
  isRepo: boolean;
  repoRoot?: string;
  path?: string;
  unstagedDiff?: string;
  stagedDiff?: string;
  untrackedDiff?: string;
  truncated?: boolean;
  binary?: boolean;
}

export interface AcpGitCommitResult {
  ok: boolean;
  commit: AcpGitHead;
  status: AcpGitStatus;
}

export async function getAcpWorkspaceTree(
  cwd: string,
  dirPath = "",
  signal?: AbortSignal,
): Promise<AcpWorkspaceTreeResponse> {
  const params = new URLSearchParams({ cwd });
  if (dirPath) params.set("path", dirPath);
  return requestJson<AcpWorkspaceTreeResponse>(`/api/acp-chat/workspace/tree?${params.toString()}`, { signal });
}

export function readAcpWorkspaceFile(cwd: string, filePath: string, signal?: AbortSignal): Promise<AcpWorkspaceFileInfo> {
  const params = new URLSearchParams({ cwd, path: filePath });
  return requestJson<AcpWorkspaceFileInfo>(`/api/acp-chat/workspace/file?${params.toString()}`, { signal });
}

export function saveAcpWorkspaceFile(
  cwd: string,
  filePath: string,
  text: string,
  baseMtimeMs: number,
): Promise<AcpWorkspaceSaveResult> {
  return requestJson<AcpWorkspaceSaveResult>("/api/acp-chat/workspace/file", {
    method: "PUT",
    body: JSON.stringify({ cwd, path: filePath, text, baseMtimeMs }),
  });
}

export function getAcpGitStatus(cwd: string, signal?: AbortSignal): Promise<AcpGitStatus> {
  const params = new URLSearchParams({ cwd });
  return requestJson<AcpGitStatus>(`/api/acp-chat/workspace/git?${params.toString()}`, { signal });
}

export function getAcpGitDiff(cwd: string, filePath: string, signal?: AbortSignal): Promise<AcpGitDiffResponse> {
  const params = new URLSearchParams({ cwd, path: filePath });
  return requestJson<AcpGitDiffResponse>(`/api/acp-chat/workspace/git/diff?${params.toString()}`, { signal });
}

export interface AcpGitStageResponse {
  ok: boolean;
  action: "stage" | "unstage";
  paths: string[];
  status: AcpGitStatus;
}

export function stageAcpGitPaths(
  cwd: string,
  paths: string[],
  action: "stage" | "unstage",
): Promise<AcpGitStageResponse> {
  return requestJson<AcpGitStageResponse>("/api/acp-chat/workspace/git/stage", {
    method: "POST",
    body: JSON.stringify({ cwd, paths, action }),
  });
}

export function commitAcpGit(cwd: string, message: string): Promise<AcpGitCommitResult> {
  return requestJson<AcpGitCommitResult>("/api/acp-chat/workspace/git/commit", {
    method: "POST",
    body: JSON.stringify({ cwd, message }),
  });
}

export interface AcpGitCommit {
  hash: string;
  shortHash: string;
  author: string;
  date: string;
  refs: string;
  subject: string;
}

export interface AcpGitLogResponse {
  isRepo: boolean;
  repoRoot?: string;
  commits?: AcpGitCommit[];
}

export interface AcpGitCommitFile {
  status: string;
  path: string;
  oldPath?: string | null;
}

export interface AcpGitCommitDetail extends AcpGitCommit {
  body: string;
}

export interface AcpGitShowResponse {
  isRepo?: boolean;
  repoRoot?: string;
  commit: AcpGitCommitDetail;
  files: AcpGitCommitFile[];
  diff: string;
  truncated?: boolean;
}

export type AcpOutcomeKind =
  | "document"
  | "dashboard"
  | "rule"
  | "rule_change"
  | "verification"
  | "memory"
  | "code"
  | "asset";

export type AcpOutcomeStatus =
  | "produced"
  | "verified"
  | "failed"
  | "recorded"
  | "pending_confirmation"
  | "confirmed"
  | "rejected";

export interface AcpOutcomeDiff {
  path: string;
  oldText: string;
  newText: string;
  truncated?: boolean;
}

export interface AcpOutcomeReview {
  occurrenceId: string;
  decision: "confirm" | "reject";
  actor: string;
  at: string;
  note?: string;
}

export interface AcpOutcomeFreshness {
  state: "ok" | "missing" | "modified";
  checkedAt: string;
  reason?: string;
  fileMtimeMs?: number;
}

export interface AcpOutcomeOccurrence {
  id: string;
  sessionId: string;
  sessionTitle: string;
  turnId: string;
  turnAt: string;
  userText: string;
  toolId: string;
  toolName: string;
  toolKind: string;
  title: string;
  at: string;
  order: number;
  turnIndex: number;
  kind: AcpOutcomeKind;
  status: AcpOutcomeStatus;
  changeSummary: string;
  evidence: string;
  path?: string;
  command?: string;
  linesAdded?: number;
  linesRemoved?: number;
  durationMs?: number | null;
  turnDurationMs?: number | null;
  turnTokens?: {
    input: number | null;
    output: number | null;
    total: number | null;
  };
  diff?: AcpOutcomeDiff;
  output?: string;
  outputTruncated?: boolean;
  resultSummary?: string;
  review?: AcpOutcomeReview;
  memoryContent?: string;
  memoryContentTruncated?: boolean;
}

export interface AcpOutcomePublicationPolicy {
  directiveId: string;
  policyId: string;
  principal: { kind: string; id: string };
  resource: string;
  actions: string[];
  effect: "allow" | "deny";
  mode: "enforce" | "shadow";
}

export interface AcpOutcomePublication {
  publicationId: string;
  status: "active" | "revoked";
  publishedAt: string | null;
  publishedBy: string | null;
  occurrenceId: string | null;
  sameOccurrence: boolean;
  contentHash: string | null;
  revokedAt?: string | null;
  revokedBy?: string | null;
  review?: AcpOutcomeReview | null;
  rbacPolicies: AcpOutcomePublicationPolicy[];
}

export interface AcpOutcome {
  id: string;
  kind: AcpOutcomeKind;
  artifactKey: string;
  title: string;
  path?: string;
  diff?: AcpOutcomeDiff;
  review?: AcpOutcomeReview;
  publication?: AcpOutcomePublication | null;
  memoryContent?: string;
  memoryContentTruncated?: boolean;
  freshness?: AcpOutcomeFreshness;
  summary: string;
  status: AcpOutcomeStatus;
  latestAt: string;
  firstAt: string;
  occurrences: AcpOutcomeOccurrence[];
  cost: {
    durationMs: number | null;
    toolCalls: number;
    turnCount?: number;
    turnDurationMs?: number | null;
    tokens?: {
      input: number | null;
      output: number | null;
      total: number | null;
    };
  };
}

export interface AcpOutcomeResource {
  turnCount: number;
  toolCallCount: number;
  durationMs: number | null;
  tokens: {
    input: number | null;
    output: number | null;
    total: number | null;
  };
  cost: {
    amount: number;
    currency: string;
  } | null;
  costs?: {
    amount: number;
    currency: string;
  }[];
  sessionCount: number;
}

export interface AcpOutcomesResponse {
  scope: "session" | "workspace";
  sessionId: string | null;
  cwd: string | null;
  sessionIds?: string[];
  outcomes: AcpOutcome[];
  resource: AcpOutcomeResource;
  generatedAt: string;
}

export function getAcpOutcomes(
  params: { sessionId?: string | null; cwd?: string; limit?: number },
  signal?: AbortSignal,
): Promise<AcpOutcomesResponse> {
  const search = new URLSearchParams();
  if (params.sessionId) {
    search.set("sessionId", params.sessionId);
  } else {
    if (params.cwd) search.set("cwd", params.cwd);
    if (params.limit) search.set("limit", String(params.limit));
  }
  return requestJson<AcpOutcomesResponse>(`/api/acp-chat/outcomes?${search.toString()}`, { signal });
}

export interface AcpRuleReviewResult {
  occurrenceId: string;
  status: AcpOutcomeStatus;
  review: AcpOutcomeReview | null;
}

export function reviewAcpRuleChange(input: {
  sessionId: string;
  occurrenceId: string;
  decision: "confirm" | "reject" | "reset";
  note?: string;
}): Promise<AcpRuleReviewResult> {
  return requestJson<AcpRuleReviewResult>("/api/acp-chat/outcomes/rule-review", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export interface AcpRulePublishResult {
  ok: boolean;
  publication: AcpOutcomePublication;
  activeRuleCount: number;
}

export function publishAcpRule(input: {
  sessionId: string;
  occurrenceId: string;
}): Promise<AcpRulePublishResult> {
  return requestJson<AcpRulePublishResult>("/api/acp-chat/outcomes/rule-publish", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export interface AcpRuleRevokeResult {
  ok: boolean;
  publication: AcpOutcomePublication;
  revokedPolicyIds: string[];
  activeRuleCount: number;
}

export function revokeAcpRule(input: { sessionId: string; path: string }): Promise<AcpRuleRevokeResult> {
  return requestJson<AcpRuleRevokeResult>("/api/acp-chat/outcomes/rule-revoke", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export interface AcpPublishedRule {
  publicationId: string;
  cwd: string;
  path: string;
  title: string;
  status: "active";
  publishedAt: string;
  publishedBy: string;
  occurrenceId: string;
  contentPreview: string;
  rbacPolicies: AcpOutcomePublicationPolicy[];
}

export function listAcpPublishedRules(
  cwd: string,
  signal?: AbortSignal,
): Promise<{ cwd: string; rules: AcpPublishedRule[]; generatedAt: string }> {
  const params = new URLSearchParams({ cwd });
  return requestJson(`/api/acp-chat/rules?${params.toString()}`, { signal });
}

export function listAcpGitCommits(cwd: string, limit = 30, signal?: AbortSignal): Promise<AcpGitLogResponse> {
  const params = new URLSearchParams({ cwd, limit: String(limit) });
  return requestJson<AcpGitLogResponse>(`/api/acp-chat/workspace/git/log?${params.toString()}`, { signal });
}

export function getAcpGitCommit(cwd: string, hash: string, signal?: AbortSignal): Promise<AcpGitShowResponse> {
  const params = new URLSearchParams({ cwd, hash });
  return requestJson<AcpGitShowResponse>(`/api/acp-chat/workspace/git/show?${params.toString()}`, { signal });
}

export async function* streamAcpExec(
  cwd: string,
  command: string,
  signal?: AbortSignal,
): AsyncGenerator<AcpStreamEvent, void, void> {
  const res = await fetch("/api/acp-chat/workspace/exec", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cwd, command }),
    signal,
  });
  if (!res.ok) throw await readError(res);
  if (!res.body) throw new Error(lt("终端流式响应不可用"));
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const { events, rest } = parseSseBuffer(buffer);
      buffer = rest;
      for (const ev of events) yield ev;
    }
    buffer += decoder.decode();
    const tail = parseSseBuffer(buffer, true);
    for (const ev of tail.events) yield ev;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* already released */
    }
  }
}

export function cancelAcpExec(runId: string): Promise<{ runId: string; cancelled: boolean }> {
  return requestJson<{ runId: string; cancelled: boolean }>(
    `/api/acp-chat/workspace/exec/${encodeURIComponent(runId)}/cancel`,
    { method: "POST", body: "{}" },
  );
}

export interface AcpWorkspaceEntryResult {
  ok: boolean;
  path?: string;
  from?: string;
  to?: string;
  kind?: "file" | "dir";
}

export function createAcpWorkspaceEntry(
  cwd: string,
  entryPath: string,
  kind: "file" | "dir",
  content = "",
): Promise<AcpWorkspaceEntryResult> {
  return requestJson<AcpWorkspaceEntryResult>("/api/acp-chat/workspace/entry", {
    method: "POST",
    body: JSON.stringify({ cwd, path: entryPath, kind, content }),
  });
}

export function renameAcpWorkspaceEntry(cwd: string, from: string, to: string): Promise<AcpWorkspaceEntryResult> {
  return requestJson<AcpWorkspaceEntryResult>("/api/acp-chat/workspace/entry/rename", {
    method: "POST",
    body: JSON.stringify({ cwd, from, to }),
  });
}

export function deleteAcpWorkspaceEntry(cwd: string, entryPath: string): Promise<AcpWorkspaceEntryResult> {
  return requestJson<AcpWorkspaceEntryResult>("/api/acp-chat/workspace/entry/delete", {
    method: "POST",
    body: JSON.stringify({ cwd, path: entryPath }),
  });
}

export interface AcpGitBranch {
  name: string;
  current: boolean;
  upstream: string | null;
  subject: string;
}

export interface AcpGitBranchesResponse {
  isRepo: boolean;
  repoRoot?: string;
  current?: string | null;
  detached?: boolean;
  branches?: AcpGitBranch[];
}

export interface AcpGitCheckoutResult {
  ok: boolean;
  branch: string;
  created: boolean;
  status: AcpGitStatus;
}

export function listAcpGitBranches(cwd: string, signal?: AbortSignal): Promise<AcpGitBranchesResponse> {
  const params = new URLSearchParams({ cwd });
  return requestJson<AcpGitBranchesResponse>(`/api/acp-chat/workspace/git/branches?${params.toString()}`, { signal });
}

export function checkoutAcpGitBranch(cwd: string, branch: string, create = false): Promise<AcpGitCheckoutResult> {
  return requestJson<AcpGitCheckoutResult>("/api/acp-chat/workspace/git/checkout", {
    method: "POST",
    body: JSON.stringify({ cwd, branch, create }),
  });
}

export async function* streamAcpPty(
  cwd: string,
  cols: number,
  rows: number,
  signal?: AbortSignal,
): AsyncGenerator<AcpStreamEvent, void, void> {
  const res = await fetch("/api/acp-chat/workspace/pty", {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cwd, cols, rows }),
    signal,
  });
  if (!res.ok) throw await readError(res);
  if (!res.body) throw new Error(lt("终端流式响应不可用"));
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const { events, rest } = parseSseBuffer(buffer);
      buffer = rest;
      for (const ev of events) yield ev;
    }
    buffer += decoder.decode();
    const tail = parseSseBuffer(buffer, true);
    for (const ev of tail.events) yield ev;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* already released */
    }
  }
}

export function sendAcpPtyInput(runId: string, data: string): Promise<{ ok: boolean; runId: string }> {
  return requestJson<{ ok: boolean; runId: string }>(
    `/api/acp-chat/workspace/pty/${encodeURIComponent(runId)}/input`,
    { method: "POST", body: JSON.stringify({ data }) },
  );
}

export function resizeAcpPty(runId: string, cols: number, rows: number): Promise<{ ok: boolean; cols: number; rows: number }> {
  return requestJson<{ ok: boolean; cols: number; rows: number }>(
    `/api/acp-chat/workspace/pty/${encodeURIComponent(runId)}/resize`,
    { method: "POST", body: JSON.stringify({ cols, rows }) },
  );
}

export function cancelAcpPty(runId: string): Promise<{ runId: string; cancelled: boolean }> {
  return requestJson<{ runId: string; cancelled: boolean }>(
    `/api/acp-chat/workspace/pty/${encodeURIComponent(runId)}/cancel`,
    { method: "POST", body: "{}" },
  );
}

export async function* streamAcpTurn(
  sessionId: string,
  input: string | AcpTurnInput,
  signal?: AbortSignal,
): AsyncGenerator<AcpStreamEvent, void, void> {
  const payload: AcpTurnInput = typeof input === "string" ? { text: input } : input;
  const res = await fetch(`/api/acp-chat/sessions/${encodeURIComponent(sessionId)}/turn`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal,
  });
  if (!res.ok) throw await readError(res);
  if (!res.body) throw new Error(lt("ACP 流式响应不可用"));
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const { events, rest } = parseSseBuffer(buffer);
      buffer = rest;
      for (const ev of events) yield ev;
    }
    buffer += decoder.decode();
    const tail = parseSseBuffer(buffer, true);
    for (const ev of tail.events) yield ev;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* already released */
    }
  }
}
// ── Outcome reuse helpers (pure string builders shared by UI and node --test) ─

const OUTCOME_KIND_LABELS: Record<AcpOutcomeKind, string> = {
  document: "文档",
  dashboard: "看板",
  rule: "规则",
  rule_change: "规则变更",
  verification: "验证",
  memory: "记忆",
  code: "代码",
  asset: "资产",
};

const OUTCOME_STATUS_LABELS: Record<AcpOutcomeStatus, string> = {
  produced: "已产出",
  verified: "已验证",
  failed: "验证失败",
  recorded: "已记录",
  pending_confirmation: "待确认",
  confirmed: "已确认（待发布）",
  rejected: "已驳回",
};

export const OUTCOME_PUBLISHED_LABEL = "已发布（生效中）";

export function isRuleOutcome(outcome: Pick<AcpOutcome, "kind">): boolean {
  return outcome.kind === "rule" || outcome.kind === "rule_change";
}

/** 规则已发布（生效中）且发布对应的就是当前最新 occurrence。 */
export function isRuleOutcomePublished(outcome: Pick<AcpOutcome, "kind" | "publication">): boolean {
  return isRuleOutcome(outcome) && outcome.publication?.status === "active" && outcome.publication.sameOccurrence === true;
}

export type AcpOutcomeDisplayStatus = AcpOutcomeStatus | "published";

export function outcomeDisplayStatus(outcome: Pick<AcpOutcome, "kind" | "status" | "publication">): AcpOutcomeDisplayStatus {
  return isRuleOutcomePublished(outcome) ? "published" : outcome.status;
}

export function outcomeDisplayStatusLabel(outcome: Pick<AcpOutcome, "kind" | "status" | "publication">): string {
  return isRuleOutcomePublished(outcome) ? lt(OUTCOME_PUBLISHED_LABEL) : lt(OUTCOME_STATUS_LABELS[outcome.status]);
}

function publicationSummaryLine(outcome: Pick<AcpOutcome, "publication">): string {
  const pub = outcome.publication;
  if (!pub) return "";
  const policyCount = Array.isArray(pub.rbacPolicies) ? pub.rbacPolicies.length : 0;
  const policyText = policyCount > 0 ? ltFmt("{{0}} 条 RBAC 策略", [policyCount]) : lt("未声明 RBAC 策略");
  if (pub.status === "active") {
    return ltFmt("{{0}} · {{1}} · {{2}} · {{3}}", [pub.sameOccurrence ? lt(OUTCOME_PUBLISHED_LABEL) : lt("上一版本生效中"), pub.publishedBy || lt("未知发布人"), outcomeDigestTime(pub.publishedAt || ""), policyText]);
  }
  return ltFmt("已停用发布 · {{0}} · {{1}}", [pub.revokedBy || lt("未知操作人"), outcomeDigestTime(pub.revokedAt || "")]);
}

function outcomeDigestTime(iso: string): string {
  if (!iso) return lt("未记录时间");
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function outcomeDigestDuration(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return lt("未记录");
  if (value < 1000) return `${Math.max(0, Math.round(value))} ms`;
  const seconds = value / 1000;
  if (seconds < 60) return ltFmt("{{0}} 秒", [seconds.toFixed(seconds < 10 ? 1 : 0)]);
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  if (minutes < 60) return ltFmt("{{0}} 分 {{1}} 秒", [minutes, rest]);
  const hours = Math.floor(minutes / 60);
  return ltFmt("{{0}} 小时 {{1}} 分", [hours, minutes % 60]);
}

function outcomeDigestTokens(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return lt("未记录");
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 10_000) return `${(value / 1000).toFixed(1)}k`;
  return value.toLocaleString("zh-CN");
}

function outcomeDigestCost(cost: { amount: number; currency: string } | null): string {
  if (!cost) return lt("未记录");
  const fixed = cost.amount >= 1 ? cost.amount.toFixed(2) : cost.amount.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  const symbol = cost.currency.toUpperCase() === "USD" ? "$" : "";
  return `${symbol}${fixed}${cost.currency.toUpperCase() === "USD" ? "" : ` ${cost.currency.toUpperCase()}`}`;
}

function clampExcerpt(text: string, max: number): string {
  const value = text.replace(/\s+/g, " ").trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

/** Build the editable prompt prefilled into a conversation draft (context pack). */
export function buildOutcomeContinuePrompt(outcome: AcpOutcome): string {
  const latest = outcome.occurrences[0];
  const isRule = outcome.kind === "rule" || outcome.kind === "rule_change";
  const lines = [lt("请基于下面这个已有产出继续工作："), ""];
  lines.push(ltFmt("- 类型：{{0}}", [lt(OUTCOME_KIND_LABELS[outcome.kind])]));
  lines.push(ltFmt("- 标题：{{0}}", [outcome.title]));
  if (outcome.path) lines.push(ltFmt("- 路径：{{0}}", [outcome.path]));
  lines.push(ltFmt("- 当前状态：{{0}}", [outcomeDisplayStatusLabel(outcome)]));
  if (isRule && outcome.publication) {
    lines.push(ltFmt("- 发布记录：{{0}}", [publicationSummaryLine(outcome)]));
  }
  lines.push(ltFmt("- 最近变更：{{0}}", [clampExcerpt(outcome.summary || latest?.changeSummary || lt("未记录"), 240)]));
  const diff = outcome.diff ?? latest?.diff;
  if (isRule && diff) {
    const oldRaw = diff.oldText || "";
    const newRaw = diff.newText || "";
    const newCollapsed = newRaw.replace(/\s+/g, " ").trim();
    const newCut = newCollapsed.length > 600;
    lines.push(lt("- 最新 diff 摘录："));
    lines.push(ltFmt("  - 旧：{{0}}", [oldRaw.trim() ? clampExcerpt(oldRaw, 160) : lt("（空）")]));
    lines.push(ltFmt("  - 新：{{0}}", [newCut ? ltFmt("{{0}}…（已截断）", [newCollapsed.slice(0, 600)]) : newCollapsed || lt("（空）")]));
    if (diff.truncated) lines.push(lt("  - 注：diff 记录本身已截断"));
  }
  if (outcome.kind === "verification") {
    if (latest?.command) lines.push(ltFmt("- 验证命令：{{0}}", [latest.command]));
    if (latest?.resultSummary) lines.push(ltFmt("- 上次结果：{{0}}", [clampExcerpt(latest.resultSummary, 200)]));
    if (latest?.output) {
      const outputCollapsed = latest.output.replace(/\s+/g, " ").trim();
      const outputCut = outputCollapsed.length > 500 || latest.outputTruncated;
      lines.push(
        ltFmt("- 上次输出摘录：{{0}}{{1}}", [outputCut ? `${outputCollapsed.slice(0, 500)}…` : outputCollapsed, outputCut ? lt("（已截断）") : ""]),
      );
    }
  }
  if (outcome.kind === "memory" && outcome.memoryContent) {
    const raw = outcome.memoryContent.replace(/\s+/g, " ").trim();
    const cut = raw.length > 1200 || outcome.memoryContentTruncated;
    lines.push(ltFmt("- 记忆内容摘录：{{0}}{{1}}{{2}}", [raw.slice(0, 1200), raw.length > 1200 ? "…" : "", cut ? lt("（已截断）") : ""]));
  }
  if (outcome.occurrences.length > 1) {
    lines.push(ltFmt("- 历史演进：共 {{0}} 次出现", [outcome.occurrences.length]));
    for (const occ of outcome.occurrences.slice(0, 3)) {
      lines.push(
        ltFmt("  - {{0}} · {{1}}{{2}} · {{3}}", [outcomeDigestTime(occ.at), occ.sessionTitle || lt("未知会话"), occ.turnId ? ltFmt("（{{0}}）", [occ.turnId]) : "", clampExcerpt(occ.changeSummary || occ.evidence || lt("未记录"), 120)]),
      );
    }
  }
  lines.push(
    ltFmt("- 来源：{{0}}{{1}}", [latest?.sessionTitle || lt("未知会话"), latest?.turnId ? ltFmt("（{{0}}）", [latest.turnId]) : ""]),
  );
  lines.push("");
  if (isRule) {
    if (isRuleOutcomePublished(outcome)) {
      lines.push(lt("该规则已发布生效，后续同工作目录回合会自动携带；如需修改请走新的变更与发布，不要直接改写已发布规则文件。"));
    } else {
      lines.push(lt("规则变更需人工确认后才能生效，不要假设已经生效或直接改写规则文件。"));
    }
  }
  lines.push(lt("请先读取相关文件或内容，按我的下一步要求继续。"));
  lines.push("");
  lines.push(lt("我要继续做的下一步："));
  return lines.join("\n");
}

/** Format all recorded costs for a workspace scope, keeping currencies separate. */
export function formatOutcomeCosts(resource: Pick<AcpOutcomeResource, "cost" | "costs">): string {
  const list =
    Array.isArray(resource.costs) && resource.costs.length > 0
      ? resource.costs
      : resource.cost
        ? [resource.cost]
        : [];
  if (list.length === 0) return lt("未记录");
  return list.map((item) => outcomeDigestCost(item)).join(" + ");
}

/** Build a Markdown rule review + publication ledger for handoff/reporting. */
export function buildRuleReviewLedger(
  outcomes: AcpOutcome[],
  meta: { scopeLabel?: string; cwd?: string | null; generatedAt?: string } = {},
): string {
  const scopeLabel = meta.scopeLabel || lt("产出范围");
  const rules = outcomes.filter((outcome) => isRuleOutcome(outcome));
  const published = rules.filter((outcome) => isRuleOutcomePublished(outcome));
  const rest = rules.filter((outcome) => !isRuleOutcomePublished(outcome));
  const groups: { key: AcpOutcomeStatus; label: string }[] = [
    { key: "pending_confirmation", label: lt("待确认") },
    { key: "confirmed", label: lt("已确认（待发布，未生效）") },
    { key: "rejected", label: lt("已驳回") },
  ];
  const count = (status: AcpOutcomeStatus) => rest.filter((outcome) => outcome.status === status).length;
  const lines = [
    ltFmt("# 规则审阅记录（{{0}}）", [scopeLabel]),
    ltFmt("生成时间：{{0}}", [outcomeDigestTime(meta.generatedAt || new Date().toISOString())]),
    ltFmt("工作目录：{{0}}", [meta.cwd || lt("未记录")]),
    "",
    lt("> 已发布（生效中）表示规则已进入发布生效链（后续回合自动携带，随附 RBAC 策略已同步）；其余仅为人工审阅记录（确认/驳回/备注），不代表已发布或已生效。"),
    "",
    ltFmt("共 {{0}} 项规则产出：已发布（生效中） {{1}} · 待确认 {{2}} · 已确认（待发布，未生效） {{3}} · 已驳回 {{4}}", [rules.length, published.length, count("pending_confirmation"), count("confirmed"), count("rejected")]),
    "",
  ];
  const pushItem = (outcome: AcpOutcome, publishedGroup: boolean) => {
    const latest = outcome.occurrences[0];
    const review = outcome.review;
    const pub = outcome.publication;
    lines.push(`- ${outcome.title}${outcome.path ? ` · ${outcome.path}` : ""}`);
    lines.push(ltFmt("  最近变更：{{0}}", [clampExcerpt(outcome.summary || lt("未记录"), 240)]));
    if (pub) {
      lines.push(ltFmt("  发布：{{0}}", [publicationSummaryLine(outcome)]));
      if (pub.rbacPolicies.length > 0) {
        lines.push(ltFmt("  RBAC 策略：{{0}}", [pub.rbacPolicies.map((policy) => ltFmt("{{0}}（{{1}}/{{2}}）", [policy.policyId, policy.effect, policy.mode])).join(lt("、"))]));
      }
    }
    if (review) {
      const reviewLabel = publishedGroup
        ? lt("已确认并发布")
        : review.decision === "confirm"
          ? lt("已确认（待发布，未生效）")
          : lt("已驳回");
      lines.push(
        ltFmt("  审阅：{{0}} · {{1}} · {{2}}{{3}}", [reviewLabel, review.actor || lt("未知审阅人"), outcomeDigestTime(review.at), review.note ? ltFmt(" · 备注：{{0}}", [clampExcerpt(review.note, 500)]) : ""]),
      );
    } else {
      lines.push(lt("  审阅：待人工审阅"));
    }
    lines.push(
      ltFmt("  来源：{{0}}{{1}} · occurrence {{2}}", [latest?.sessionTitle || lt("未知会话"), latest?.turnId ? ltFmt("（{{0}}）", [latest.turnId]) : "", review?.occurrenceId || latest?.id || lt("未记录")]),
    );
  };
  lines.push(ltFmt("## {{0}}（{{1}}）", [lt(OUTCOME_PUBLISHED_LABEL), published.length]));
  if (published.length === 0) {
    lines.push(lt("（无）"));
  } else {
    for (const outcome of published) pushItem(outcome, true);
  }
  lines.push("");
  for (const group of groups) {
    const items = rest.filter((outcome) => outcome.status === group.key);
    lines.push(ltFmt("## {{0}}（{{1}}）", [group.label, items.length]));
    if (items.length === 0) {
      lines.push(lt("（无）"));
      lines.push("");
      continue;
    }
    for (const outcome of items) pushItem(outcome, false);
    lines.push("");
  }
  return lines.join("\n");
}

/** Build a Markdown digest of the current outcomes scope for handoff/reporting. */
export function buildOutcomesDigest(data: AcpOutcomesResponse): string {
  const scopeLabel = data.scope === "workspace" ? lt("持续工作") : lt("本次对话");
  const resource = data.resource;
  const lines = [
    ltFmt("# 对话产出简报（{{0}}）", [scopeLabel]),
    ltFmt("生成时间：{{0}}", [outcomeDigestTime(data.generatedAt)]),
    ltFmt("工作目录：{{0}}", [data.cwd || lt("未记录")]),
    "",
    ltFmt("资源：{{0}} 会话 · {{1}} 回合 · {{2}} 次工具调用 · 耗时 {{3}} · Token {{4}} · 成本 {{5}}", [resource.sessionCount, resource.turnCount, resource.toolCallCount, outcomeDigestDuration(resource.durationMs), outcomeDigestTokens(resource.tokens.total), formatOutcomeCosts(resource)]),
    "",
  ];
  const primaryKinds: AcpOutcomeKind[] = ["document", "dashboard", "rule", "rule_change", "verification", "memory"];
  const detailKinds: AcpOutcomeKind[] = ["code", "asset"];
  const primary = data.outcomes.filter((outcome) => primaryKinds.includes(outcome.kind));
  const details = data.outcomes.filter((outcome) => detailKinds.includes(outcome.kind));
  lines.push(ltFmt("## 高价值产出（{{0}}）", [primary.length]));
  if (primary.length === 0) {
    lines.push(lt("（暂无高价值产出）"));
  }
  for (const kind of primaryKinds) {
    const items = primary.filter((outcome) => outcome.kind === kind);
    if (items.length === 0) continue;
    lines.push(ltFmt("### {{0}}（{{1}}）", [lt(OUTCOME_KIND_LABELS[kind]), items.length]));
    if (kind === "rule" || kind === "rule_change") {
      lines.push(lt("> 规则状态区分审阅与发布：仅「已发布（生效中）」表示已进入规则发布/RBAC 生效链；「已确认（待发布）」尚未发布或生效。"));
    }
    for (const outcome of items) {
      const latest = outcome.occurrences[0];
      lines.push(
        `- [${outcomeDisplayStatusLabel(outcome)}] ${outcome.title}${outcome.path ? ` · ${outcome.path}` : ""}`,
      );
      lines.push(ltFmt("  最近：{{0}}", [clampExcerpt(outcome.summary || lt("未记录"), 240)]));
      if (isRuleOutcome(outcome) && outcome.publication) {
        lines.push(ltFmt("  发布：{{0}}", [publicationSummaryLine(outcome)]));
      }
      if (outcome.kind === "verification" && latest?.command) {
        lines.push(ltFmt("  命令：{{0}}", [latest.command]));
      }
      if (outcome.kind === "memory" && outcome.memoryContent) {
        lines.push(
          ltFmt("  内容：{{0}}{{1}}", [clampExcerpt(outcome.memoryContent, 200), outcome.memoryContentTruncated ? lt("（已截断）") : ""]),
        );
      }
      const costParts: string[] = [];
      if (outcome.cost.durationMs !== null) {
        costParts.push(ltFmt("工具耗时 {{0}}", [outcomeDigestDuration(outcome.cost.durationMs)]));
      }
      if (typeof outcome.cost.turnDurationMs === "number") {
        costParts.push(ltFmt("所在回合耗时 {{0}}", [outcomeDigestDuration(outcome.cost.turnDurationMs)]));
      }
      if (typeof outcome.cost.tokens?.total === "number") {
        costParts.push(ltFmt("所在回合 {{0}} Token", [outcomeDigestTokens(outcome.cost.tokens.total)]));
      }
      if (costParts.length > 0) {
        lines.push(ltFmt("  代价：{{0}}（所在回合为分享口径，非独占分摊）", [costParts.join(" · ")]));
      }
      lines.push(
        ltFmt("  来源：{{0}}{{1}} · {{2}} · {{3}} 次出现", [latest?.sessionTitle || lt("未知会话"), latest?.turnId ? ltFmt("（{{0}}）", [latest.turnId]) : "", outcomeDigestTime(outcome.latestAt), outcome.occurrences.length]),
      );
    }
  }
  lines.push("");
  lines.push(ltFmt("## 实现细节（{{0}}）", [details.length]));
  if (details.length === 0) {
    lines.push(lt("- 无"));
  } else {
    const counts = detailKinds
      .map((kind) => ({ kind, count: details.filter((outcome) => outcome.kind === kind).length }))
      .filter((entry) => entry.count > 0)
      .map((entry) => ltFmt("{{0}} {{1}} 项", [lt(OUTCOME_KIND_LABELS[entry.kind]), entry.count]));
    lines.push(ltFmt("- {{0}}（默认折叠，在产出视图展开查看）", [counts.join(lt("、"))]));
  }
  return lines.join("\n");
}
