// ── Facet ACP chat client (multi-harness conversation surface) ──────────────
//
// Thin browser client for `/api/acp-chat/*` (facet/acp-chat.js):
//   · harness discovery + cwd-scoped session CRUD
//   · one turn over SSE with delta / thinking / tool / error / done events
//
// The SSE frame parser is pure and exported so node --test can cover chunk
// boundaries without a browser.

export interface AcpHarnessInfo {
  id: string;
  label: string;
  installed: boolean;
  models: string[];
  defaultModel: string;
  capabilities?: Record<string, unknown>;
}

export interface AcpHarnessesResponse {
  harnesses: AcpHarnessInfo[];
  defaultCwd: string;
  home: string;
}

export interface AcpSessionSummary {
  id: string;
  harness: string;
  cwd: string;
  model?: string | null;
  title: string;
  createdAt: string;
  updatedAt: string;
  turnCount: number;
  running: boolean;
  lastStatus?: string | null;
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
}

export interface AcpSessionDetail extends AcpSessionSummary {
  turns: AcpTurn[];
  availableCommands?: AcpAvailableCommand[];
  capabilities?: Record<string, unknown> | null;
  contextUsage?: AcpContextUsage | null;
  pendingPermissions?: AcpPermissionRequest[];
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

export async function listAcpSessions(): Promise<AcpSessionSummary[]> {
  const body = await requestJson<{ sessions: AcpSessionSummary[] }>("/api/acp-chat/sessions");
  return Array.isArray(body.sessions) ? body.sessions : [];
}

export function createAcpSession(input: { harness: string; cwd: string; model?: string | null }): Promise<AcpSessionSummary> {
  return requestJson<AcpSessionSummary>("/api/acp-chat/sessions", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function getAcpSession(id: string): Promise<AcpSessionDetail> {
  return requestJson<AcpSessionDetail>(`/api/acp-chat/sessions/${encodeURIComponent(id)}`);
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
  diff?: AcpOutcomeDiff;
  output?: string;
  outputTruncated?: boolean;
  resultSummary?: string;
  review?: AcpOutcomeReview;
  memoryContent?: string;
  memoryContentTruncated?: boolean;
}

export interface AcpOutcome {
  id: string;
  kind: AcpOutcomeKind;
  artifactKey: string;
  title: string;
  path?: string;
  diff?: AcpOutcomeDiff;
  review?: AcpOutcomeReview;
  memoryContent?: string;
  memoryContentTruncated?: boolean;
  summary: string;
  status: AcpOutcomeStatus;
  latestAt: string;
  firstAt: string;
  occurrences: AcpOutcomeOccurrence[];
  cost: {
    durationMs: number | null;
    toolCalls: number;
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
  if (!res.body) throw new Error("终端流式响应不可用");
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
  if (!res.body) throw new Error("终端流式响应不可用");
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
  if (!res.body) throw new Error("ACP 流式响应不可用");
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
  confirmed: "已确认",
  rejected: "已驳回",
};

function outcomeDigestTime(iso: string): string {
  if (!iso) return "未记录时间";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function outcomeDigestDuration(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "未记录";
  if (value < 1000) return `${Math.max(0, Math.round(value))} ms`;
  const seconds = value / 1000;
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)} 秒`;
  const minutes = Math.floor(seconds / 60);
  const rest = Math.round(seconds % 60);
  if (minutes < 60) return `${minutes} 分 ${rest} 秒`;
  const hours = Math.floor(minutes / 60);
  return `${hours} 小时 ${minutes % 60} 分`;
}

function outcomeDigestTokens(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "未记录";
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 10_000) return `${(value / 1000).toFixed(1)}k`;
  return value.toLocaleString("zh-CN");
}

function outcomeDigestCost(cost: { amount: number; currency: string } | null): string {
  if (!cost) return "未记录";
  const fixed = cost.amount >= 1 ? cost.amount.toFixed(2) : cost.amount.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  const symbol = cost.currency.toUpperCase() === "USD" ? "$" : "";
  return `${symbol}${fixed}${cost.currency.toUpperCase() === "USD" ? "" : ` ${cost.currency.toUpperCase()}`}`;
}

function clampExcerpt(text: string, max: number): string {
  const value = text.replace(/\s+/g, " ").trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

/** Build the editable prompt prefilled into a new conversation draft. */
export function buildOutcomeContinuePrompt(outcome: AcpOutcome): string {
  const latest = outcome.occurrences[0];
  const isRule = outcome.kind === "rule" || outcome.kind === "rule_change";
  const lines = ["请基于下面这个已有产出继续工作：", ""];
  lines.push(`- 类型：${OUTCOME_KIND_LABELS[outcome.kind]}`);
  lines.push(`- 标题：${outcome.title}`);
  if (outcome.path) lines.push(`- 路径：${outcome.path}`);
  lines.push(`- 当前状态：${OUTCOME_STATUS_LABELS[outcome.status]}`);
  lines.push(`- 最近变更：${clampExcerpt(outcome.summary || latest?.changeSummary || "未记录", 240)}`);
  if (outcome.kind === "verification") {
    if (latest?.command) lines.push(`- 验证命令：${latest.command}`);
    if (latest?.resultSummary) lines.push(`- 上次结果：${clampExcerpt(latest.resultSummary, 200)}`);
  }
  if (outcome.kind === "memory" && outcome.memoryContent) {
    const suffix = outcome.memoryContentTruncated ? "（已截断）" : "";
    lines.push(`- 记忆内容摘录：${clampExcerpt(outcome.memoryContent, 300)}${suffix}`);
  }
  lines.push(
    `- 来源：${latest?.sessionTitle || "未知会话"}${latest?.turnId ? `（${latest.turnId}）` : ""}`,
  );
  lines.push("");
  if (isRule) {
    lines.push("规则变更需人工确认后才能生效，不要假设已经生效或直接改写规则文件。");
  }
  lines.push("请先读取相关文件或内容，按我的下一步要求继续。");
  lines.push("");
  lines.push("我要继续做的下一步：");
  return lines.join("\n");
}

/** Build a Markdown digest of the current outcomes scope for handoff/reporting. */
export function buildOutcomesDigest(data: AcpOutcomesResponse): string {
  const scopeLabel = data.scope === "workspace" ? "持续工作" : "本次对话";
  const resource = data.resource;
  const lines = [
    `# 对话产出简报（${scopeLabel}）`,
    `生成时间：${outcomeDigestTime(data.generatedAt)}`,
    `工作目录：${data.cwd || "未记录"}`,
    "",
    `资源：${resource.sessionCount} 会话 · ${resource.turnCount} 回合 · ${resource.toolCallCount} 次工具调用 · 耗时 ${outcomeDigestDuration(resource.durationMs)} · Token ${outcomeDigestTokens(resource.tokens.total)} · 成本 ${outcomeDigestCost(resource.cost)}`,
    "",
  ];
  const primaryKinds: AcpOutcomeKind[] = ["document", "dashboard", "rule", "rule_change", "verification", "memory"];
  const detailKinds: AcpOutcomeKind[] = ["code", "asset"];
  const primary = data.outcomes.filter((outcome) => primaryKinds.includes(outcome.kind));
  const details = data.outcomes.filter((outcome) => detailKinds.includes(outcome.kind));
  lines.push(`## 高价值产出（${primary.length}）`);
  if (primary.length === 0) {
    lines.push("（暂无高价值产出）");
  }
  for (const kind of primaryKinds) {
    const items = primary.filter((outcome) => outcome.kind === kind);
    if (items.length === 0) continue;
    lines.push(`### ${OUTCOME_KIND_LABELS[kind]}（${items.length}）`);
    if (kind === "rule" || kind === "rule_change") {
      lines.push("> 规则确认仅记录人工审阅，不代替规则发布与生效流程；以下状态不代表已生效。");
    }
    for (const outcome of items) {
      const latest = outcome.occurrences[0];
      lines.push(
        `- [${OUTCOME_STATUS_LABELS[outcome.status]}] ${outcome.title}${outcome.path ? ` · ${outcome.path}` : ""}`,
      );
      lines.push(`  最近：${clampExcerpt(outcome.summary || "未记录", 240)}`);
      if (outcome.kind === "verification" && latest?.command) {
        lines.push(`  命令：${latest.command}`);
      }
      if (outcome.kind === "memory" && outcome.memoryContent) {
        lines.push(
          `  内容：${clampExcerpt(outcome.memoryContent, 200)}${outcome.memoryContentTruncated ? "（已截断）" : ""}`,
        );
      }
      lines.push(
        `  来源：${latest?.sessionTitle || "未知会话"}${latest?.turnId ? `（${latest.turnId}）` : ""} · ${outcomeDigestTime(outcome.latestAt)} · ${outcome.occurrences.length} 次出现`,
      );
    }
  }
  lines.push("");
  lines.push(`## 实现细节（${details.length}）`);
  if (details.length === 0) {
    lines.push("- 无");
  } else {
    const counts = detailKinds
      .map((kind) => ({ kind, count: details.filter((outcome) => outcome.kind === kind).length }))
      .filter((entry) => entry.count > 0)
      .map((entry) => `${OUTCOME_KIND_LABELS[entry.kind]} ${entry.count} 项`);
    lines.push(`- ${counts.join("、")}（默认折叠，在产出视图展开查看）`);
  }
  return lines.join("\n");
}
