// ── Facet ACP chat — multi-harness conversation surface ─────────────────────
//
// The #/chat page used to mount 壹座's dsh-only ChatPage. The user's requirement
// (2026-12-24): chat runs over ACP, the harness is selectable (claude-code /
// codex / opencode / doubao … any catalog ACP adapter installed on this host),
// and the interaction follows Orca: streaming markdown, collapsible thinking
// and tool trails, workspace-scoped sessions.
//
// This module is the HOST side of that surface. It deliberately owns a small,
// self-contained ACP JSON-RPC-over-stdio client (initialize → session/new →
// session/prompt + session/update stream) instead of importing agent-runner's
// AcpHarnessAdapter: the facet image (Dockerfile.facet) does not ship
// agent-runner. Spawn specs still come from the single catalog source
// (`server/acp-local-harnesses.js`), so installing a harness entrypoint makes
// it selectable with zero code change.
//
// Routes (mounted at /api/acp-chat, auth via the service's resolveUser):
//   GET    /harnesses            installed/uninstalled catalog ACP rows + defaults
//   GET    /sessions             persisted session summaries (newest first)
//   POST   /sessions             create a session (body: { harness, cwd, model? })
//   GET    /sessions/:id         full transcript (blocks) for restore
//   POST   /sessions/:id/turn    one turn over SSE (delta/thinking/tool/done/error)
//   POST   /sessions/:id/cancel  cancel the in-flight turn
//   DELETE /sessions/:id         stop + remove a session
//
// Sessions persist as JSON under <dataRoot>/acp-chat/<id>.json. Only the
// transcript and non-secret metadata are written; the spawned agent keeps its
// own login state.

import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { execFile, execFileSync, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { inflateRawSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import { Router } from "express";
import multer from "multer";
import { HARNESSES } from "../lib/harness-catalog.js";
import { availableLocalHarnesses, localAcpSpawnSpec } from "../server/acp-local-harnesses.js";
import { loadHarnessConfig } from "./cli/harness-config.mjs";
import { registerChildProcess, unregisterChildProcess } from "../lib/temp-registry.mjs";
import { permissionSurfaceStatus } from "../lib/rbac-directory.js";
import { surfaceAlarm } from "../lib/rbac-surface-alarm.js";
import {
  annotateOutcomeFreshness,
  projectSessionOutcomes,
  projectWorkspaceOutcomes,
} from "../lib/conversation-outcomes.js";
import {
  RULE_PUBLICATIONS_VERSION,
  activePublicationsFor,
  attachPublicationToOutcomes,
  formatPublishedRulesPrompt,
  hashRuleContent,
  normalizeRulePublications,
  parseRbacDirectives,
  rulePolicyIdFor,
  rulePublicationIdFor,
  rulePublicationKey,
  summarizePublication,
} from "../lib/rule-publications.js";

const HARNESS_LABELS = Object.freeze({
  doubao: "豆包 ACP",
  "claude-code": "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  "gemini-cli": "Gemini CLI",
  qwen: "Qwen",
  qoder: "Qoder",
  pi: "Pi",
  hermes: "Hermes",
  kimi: "Kimi",
});

// Curated picker hints only. The spawned agent's own default remains the
// source of truth when the user picks "默认模型".
const MODEL_HINTS = Object.freeze({
  doubao: ["DeepSeek V4.1 Flash", "豆包 2.1 Lite"],
  "claude-code": ["claude-sonnet-4-5", "claude-opus-4-1"],
  codex: ["gpt-5-codex", "o3"],
  opencode: ["opencode/default"],
});

const STARTUP_TIMEOUT_MS = 60_000;
const CANCEL_GRACE_MS = 4_000;
// doubao-native 2.41.1 streams agent_message_chunk and then keeps the
// session/prompt request open without ever sending its stopReason; sending
// session/cancel makes the prompt resolve with {stopReason:"cancelled"}.
// For a finished-looking turn (assistant text present, no running tools, no
// updates for this idle window) we use that as the close-out signal and treat
// it as end_turn, not a user cancellation. Other harnesses keep waiting for
// their own prompt response. Set 0 to disable.
const DEFAULT_DOUBAO_IDLE_FLUSH_MS = 2_500;
const MAX_RESULT_PREVIEW = 4_000;
const MAX_TOOL_INPUT_TEXT = 4_000;
const MAX_TOOL_RESULT_FULL = 12_000;
const MAX_TOOL_DIFF_TEXT = 12_000;
const MAX_PLAN_ENTRIES = 50;
const MAX_FILE_BYTES = 256 * 1024;
const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const MAX_EMBED_TEXT_BYTES = 256 * 1024;
const MAX_EMBED_AUDIO_BYTES = 10 * 1024 * 1024;
// Doubao ACP rejects binary/oversize resource_link with "File resources must
// contain at most 64 KiB of UTF-8 text in total." Keep the client-side inline
// fallback comfortably under that cap so every harness receives readable content.
const MAX_PROMPT_ATTACHMENT_TEXT_BYTES = 48 * 1024;
const MAX_ZIP_READ_BYTES = 20 * 1024 * 1024;
const MAX_ZIP_ENTRY_BYTES = 1024 * 1024;
const MAX_FILE_SUGGESTIONS = 60;
const MAX_WORKSPACE_FILE_BYTES = 1024 * 1024;
const MAX_WORKSPACE_TREE_ENTRIES = 500;
const MAX_GIT_DIFF_BYTES = 512 * 1024;
const EXEC_OUTPUT_LIMIT = 256 * 1024;
const EXEC_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_PTY_INPUT_BYTES = 64 * 1024;
const PTY_DEFAULT_COLS = 80;
const PTY_DEFAULT_ROWS = 24;
const PTY_MIN_COLS = 20;
const PTY_MAX_COLS = 400;
const PTY_MIN_ROWS = 2;
const PTY_MAX_ROWS = 200;
const PTY_HEARTBEAT_MS = 20_000;
const WORKSPACE_SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".facet",
  "dist",
  "build",
  ".next",
  "coverage",
  "target",
  ".turbo",
  ".cache",
  ".venv",
  "venv",
  "__pycache__",
  ".svn",
  ".hg",
  ".idea",
  "__MACOSX",
]);
const COMMANDS_WARM_TIMEOUT_MS = 2_500;
const AUDIO_EXT = new Set([".mp3", ".m4a", ".aac", ".wav", ".ogg", ".oga", ".opus", ".flac", ".amr", ".weba", ".webm"]);
const TEXT_APP_MIMES = new Set([
  "application/json",
  "application/xml",
  "application/javascript",
  "application/x-javascript",
  "application/x-sh",
  "application/typescript",
  "application/x-typescript",
  "application/yaml",
  "application/x-yaml",
]);
const FILE_WALK_BUDGET = 900;
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".next", "coverage", "target", ".turbo", ".cache", ".venv", "venv", "__pycache__"]);


function nowIso() {
  return new Date().toISOString();
}

function newId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
}

/** Normalize a user-entered workspace path (supports `~`, relative paths). */
export function resolveWorkspacePath(raw, { base = process.cwd(), home = os.homedir() } = {}) {
  let value = typeof raw === "string" ? raw.trim() : "";
  if (!value) value = base;
  if (value === "~") value = home;
  else if (value.startsWith("~/")) value = path.join(home, value.slice(2));
  const abs = path.isAbsolute(value) ? path.normalize(value) : path.resolve(base, value);
  try {
    return fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

function truncate(text, max) {
  const s = String(text ?? "");
  return s.length <= max ? s : `${s.slice(0, max - 1)}…`;
}

const MIME_BY_EXT = Object.freeze({
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".pdf": "application/pdf",
  ".doc": "application/msword",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".ppt": "application/vnd.ms-powerpoint",
  ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ".odt": "application/vnd.oasis.opendocument.text",
  ".ods": "application/vnd.oasis.opendocument.spreadsheet",
  ".odp": "application/vnd.oasis.opendocument.presentation",
  ".rtf": "application/rtf",
  ".epub": "application/epub+zip",
  ".zip": "application/zip",
  ".tar": "application/x-tar",
  ".gz": "application/gzip",
  ".tgz": "application/gzip",
  ".7z": "application/x-7z-compressed",
  ".rar": "application/vnd.rar",
  ".mp3": "audio/mpeg",
  ".m4a": "audio/mp4",
  ".aac": "audio/aac",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".oga": "audio/ogg",
  ".opus": "audio/opus",
  ".flac": "audio/flac",
  ".amr": "audio/amr",
  ".weba": "audio/webm",
  ".webm": "audio/webm",
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".mkv": "video/x-matroska",
  ".json": "application/json",
  ".md": "text/markdown",
  ".txt": "text/plain",
  ".csv": "text/csv",
  ".log": "text/plain",
  ".ts": "text/typescript",
  ".tsx": "text/typescript",
  ".js": "text/javascript",
  ".jsx": "text/javascript",
  ".mjs": "text/javascript",
  ".cjs": "text/javascript",
  ".css": "text/css",
  ".html": "text/html",
  ".xml": "application/xml",
  ".yaml": "text/yaml",
  ".yml": "text/yaml",
  ".toml": "text/plain",
  ".py": "text/x-python",
  ".go": "text/x-go",
  ".rs": "text/x-rust",
  ".sh": "text/x-shellscript",
});

function guessMimeType(fileName, fallback = "application/octet-stream") {
  const ext = path.extname(String(fileName ?? "")).toLowerCase();
  return MIME_BY_EXT[ext] ?? (fallback || "application/octet-stream");
}

function uploadKind(mimeType, fileName) {
  const mime = String(mimeType ?? "").toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("audio/")) return "audio";
  if (isTextMime(mime)) return "text";
  const ext = path.extname(String(fileName ?? "")).toLowerCase();
  const guessed = guessMimeType(fileName);
  if (!mime.startsWith("video/") && (guessed.startsWith("audio/") || AUDIO_EXT.has(ext))) return "audio";
  if (guessed.startsWith("image/")) return "image";
  if (isTextMime(guessed)) return "text";
  return "binary";
}

function isTextMime(mimeType) {
  const mime = String(mimeType ?? "").toLowerCase();
  if (mime.startsWith("text/")) return true;
  if (mime.endsWith("+xml")) return true;
  return TEXT_APP_MIMES.has(mime);
}

function sanitizeUploadName(raw) {
  const base = path.basename(String(raw || "file"));
  let cleaned = "";
  for (const ch of base) {
    const code = ch.charCodeAt(0);
    const unsafe = code < 32 || code === 127 || /[\\/:*?"<>|]/.test(ch);
    cleaned += unsafe ? "_" : ch;
  }
  return (cleaned.trim() || "file").slice(0, 120);
}

/** Resolve an absolute path and guarantee it stays inside the session workspace. */
function resolveInsideWorkspace(raw, cwd) {
  const base = resolveWorkspacePath(cwd);
  const abs = resolveWorkspacePath(raw, { base });
  let realBase = base;
  let realAbs = abs;
  try {
    realBase = fs.realpathSync(base);
  } catch {
    /* keep normalized */
  }
  try {
    realAbs = fs.realpathSync(abs);
  } catch {
    return null;
  }
  if (realAbs !== realBase && !realAbs.startsWith(`${realBase}${path.sep}`)) return null;
  return realAbs;
}

/** `@path` mentions in the typed text (start/whitespace boundary, trailing punctuation stripped). */
export function extractMentionPaths(text) {
  const out = [];
  const input = String(text ?? "");
  const re = /(?:^|[\s(（\[])@([^\s@]+)/g;
  let match = re.exec(input);
  while (match) {
    const raw = match[1].replace(/[.,;:!?，。；：！？)）\]]+$/g, "");
    if (raw && !out.includes(raw)) out.push(raw);
    match = re.exec(input);
  }
  return out;
}

export function resolveWorkspaceMentions(text, cwd) {
  const mentions = [];
  for (const raw of extractMentionPaths(text)) {
    const abs = resolveInsideWorkspace(raw, cwd);
    if (!abs) continue;
    let stat;
    try {
      stat = fs.statSync(abs);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    const name = path.basename(abs);
    const mimeType = guessMimeType(name);
    mentions.push({
      name,
      path: abs,
      uri: pathToFileURL(abs).href,
      mimeType,
      kind: uploadKind(mimeType, name),
      size: stat.size,
    });
    if (mentions.length >= 20) break;
  }
  return mentions;
}

function clipTextToBytes(text, maxBytes) {
  const value = String(text ?? "");
  if (!value || !Number.isFinite(maxBytes) || maxBytes <= 0) return "";
  if (Buffer.byteLength(value, "utf8") <= maxBytes) return value;
  const marker = "\n…（内容过长，已截断）";
  const markerBytes = Buffer.byteLength(marker, "utf8");
  if (maxBytes <= markerBytes) {
    return Buffer.from(value, "utf8").subarray(0, maxBytes).toString("utf8").replace(/\uFFFD+$/g, "");
  }
  let lo = 0;
  let hi = value.length;
  const limit = maxBytes - markerBytes;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (Buffer.byteLength(value.slice(0, mid), "utf8") <= limit) lo = mid;
    else hi = mid - 1;
  }
  return `${value.slice(0, lo)}${marker}`;
}

function decodeXmlEntities(text) {
  return String(text ?? "")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function xmlToText(xml) {
  let out = String(xml ?? "")
    .replace(/<\/(?:w:p|a:p|text:p|text:h)>/g, "\n")
    .replace(/<(?:w:tab|a:tab)\s*\/>/g, "\t")
    .replace(/<(?:w:br|a:br)[^>]*\/>/g, "\n")
    .replace(/<[^>]+>/g, "");
  out = decodeXmlEntities(out);
  return out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}

function readZipEntries(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) return [];
  let eocd = -1;
  const min = Math.max(0, buf.length - 65_557);
  for (let i = buf.length - 22; i >= min; i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return [];
  const count = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  const entries = [];
  for (let i = 0; i < count && offset + 46 <= buf.length; i += 1) {
    if (buf.readUInt32LE(offset) !== 0x02014b50) break;
    const flags = buf.readUInt16LE(offset + 8);
    const method = buf.readUInt16LE(offset + 10);
    const compressedSize = buf.readUInt32LE(offset + 20);
    const uncompressedSize = buf.readUInt32LE(offset + 24);
    const nameLen = buf.readUInt16LE(offset + 28);
    const extraLen = buf.readUInt16LE(offset + 30);
    const commentLen = buf.readUInt16LE(offset + 32);
    const localOffset = buf.readUInt32LE(offset + 42);
    const nameRaw = buf.subarray(offset + 46, offset + 46 + nameLen);
    const name = nameRaw.toString("utf8") || nameRaw.toString("latin1");
    entries.push({ name, flags, method, compressedSize, uncompressedSize, localOffset });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function readZipEntry(buf, entry, maxBytes = MAX_ZIP_ENTRY_BYTES) {
  if (!entry || entry.uncompressedSize > maxBytes) return null;
  const off = entry.localOffset;
  if (off + 30 > buf.length || buf.readUInt32LE(off) !== 0x04034b50) return null;
  const nameLen = buf.readUInt16LE(off + 26);
  const extraLen = buf.readUInt16LE(off + 28);
  const start = off + 30 + nameLen + extraLen;
  const data = buf.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return data.subarray(0, maxBytes);
  if (entry.method === 8) {
    try {
      return inflateRawSync(data, { maxOutputLength: maxBytes });
    } catch {
      return null;
    }
  }
  return null;
}

function extractXlsxText(buf) {
  const entries = readZipEntries(buf);
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const sharedEntry = byName.get("xl/sharedStrings.xml");
  const sharedXml = sharedEntry ? readZipEntry(buf, sharedEntry)?.toString("utf8") ?? "" : "";
  const shared = [...sharedXml.matchAll(/<si(?:\s[^>]*)?>([\s\S]*?)<\/si>/g)].map((m) => xmlToText(m[1]));
  const sheetEntries = entries
    .filter((entry) => /^xl\/worksheets\/sheet\d+\.xml$/.test(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const lines = [];
  for (const sheet of sheetEntries) {
    const xml = readZipEntry(buf, sheet)?.toString("utf8") ?? "";
    const rowMatches = [...xml.matchAll(/<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g)];
    for (const row of rowMatches) {
      const cells = [];
      const cellMatches = [...row[1].matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)];
      for (const cell of cellMatches) {
        const attrs = cell[1];
        const inner = cell[2];
        const type = /\bt="([^"]+)"/.exec(attrs)?.[1] ?? "";
        let value = "";
        if (type === "inlineStr") {
          value = xmlToText(inner);
        } else {
          const raw = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? "";
          value = type === "s" ? shared[Number(raw)] ?? "" : decodeXmlEntities(raw);
        }
        if (value.trim()) cells.push(value.trim());
      }
      if (cells.length) lines.push(cells.join("\t"));
    }
  }
  return lines.join("\n").trim();
}

function extractPptxText(buf) {
  const entries = readZipEntries(buf)
    .filter((entry) => /^ppt\/slides\/slide\d+\.xml$/.test(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const slides = [];
  for (const slide of entries) {
    const xml = readZipEntry(buf, slide)?.toString("utf8") ?? "";
    const text = xmlToText(xml);
    if (text) slides.push(text);
  }
  return slides.join("\n\n").trim();
}

function extractZipSummary(buf, maxBytes) {
  const entries = readZipEntries(buf).filter((entry) => !entry.name.endsWith("/"));
  if (entries.length === 0) return "";
  const lines = [`压缩包共 ${entries.length} 个文件：`];
  for (const entry of entries.slice(0, 60)) lines.push(`- ${entry.name}（${entry.uncompressedSize} 字节）`);
  let remaining = Math.max(0, maxBytes - Buffer.byteLength(lines.join("\n"), "utf8"));
  const textExt = /\.(?:txt|md|json|csv|tsv|log|ya?ml|toml|xml|html?|css|js|mjs|cjs|ts|tsx|jsx|py|go|rs|sh)$/i;
  for (const entry of entries.slice(0, 30)) {
    if (remaining <= 128) break;
    if (!textExt.test(entry.name) || entry.uncompressedSize > 64 * 1024) continue;
    const raw = readZipEntry(buf, entry, Math.min(MAX_ZIP_ENTRY_BYTES, 64 * 1024));
    if (!raw) continue;
    const content = raw.toString("utf8");
    if (!content || content.includes("\0")) continue;
    const piece = clipTextToBytes(content.trim(), Math.min(remaining - 96, 8 * 1024));
    if (!piece) continue;
    const section = `\n--- ${entry.name} ---\n${piece}`;
    lines.push(section);
    remaining -= Buffer.byteLength(section, "utf8");
  }
  return lines.join("\n").trim();
}

function extractAttachmentText(absPath, name, mimeType, maxBytes) {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return "";
  const ext = path.extname(String(name ?? absPath ?? "")).toLowerCase();
  if (ext === ".zip" || ext === ".docx" || ext === ".xlsx" || ext === ".pptx" || ext === ".odt" || ext === ".ods" || ext === ".odp") {
    let stat;
    try {
      stat = fs.statSync(absPath);
    } catch {
      return "";
    }
    if (stat.size > MAX_ZIP_READ_BYTES) return "";
    let buf;
    try {
      buf = fs.readFileSync(absPath);
    } catch {
      return "";
    }
    if (ext === ".docx") {
      const entry = readZipEntries(buf).find((item) => item.name === "word/document.xml");
      return entry ? xmlToText(readZipEntry(buf, entry)?.toString("utf8") ?? "") : "";
    }
    if (ext === ".xlsx") return extractXlsxText(buf);
    if (ext === ".pptx") return extractPptxText(buf);
    if (ext === ".odt" || ext === ".ods" || ext === ".odp") {
      const entry = readZipEntries(buf).find((item) => item.name === "content.xml");
      return entry ? xmlToText(readZipEntry(buf, entry)?.toString("utf8") ?? "") : "";
    }
    return extractZipSummary(buf, maxBytes);
  }
  if (ext === ".pdf") {
    try {
      const out = execFileSync("pdftotext", ["-layout", absPath, "-"], {
        encoding: "utf8",
        timeout: 5_000,
        maxBuffer: 4 * 1024 * 1024,
      });
      return String(out ?? "").trim();
    } catch {
      return "";
    }
  }
  const mime = String(mimeType ?? "").toLowerCase();
  if (isTextMime(mime) || ext === ".txt" || ext === ".md" || ext === ".csv" || ext === ".log" || ext === ".json") {
    let buf;
    try {
      buf = fs.readFileSync(absPath);
    } catch {
      return "";
    }
    if (buf.includes(0)) return "";
    return buf.toString("utf8").trim();
  }
  return "";
}

function workspaceRelativePath(absPath, cwd) {
  if (!cwd) return absPath;
  try {
    const root = resolveWorkspacePath(cwd);
    const realAbs = resolveWorkspacePath(absPath);
    const rel = path.relative(root, realAbs);
    if (rel && !rel.startsWith("..") && !path.isAbsolute(rel)) return rel.split(path.sep).join("/");
  } catch {
    /* fall back to absolute */
  }
  return absPath;
}

/** Build ACP `session/prompt` content blocks with capability-aware fallback. */
export function buildPromptBlocks({
  text,
  attachments = [],
  mentions = [],
  capabilities = null,
  cwd = null,
  maxAttachmentTextBytes = MAX_PROMPT_ATTACHMENT_TEXT_BYTES,
}) {
  const caps = capabilities?.promptCapabilities && typeof capabilities.promptCapabilities === "object"
    ? capabilities.promptCapabilities
    : {};
  const blocks = [];
  if (typeof text === "string" && text.trim()) blocks.push({ type: "text", text });
  let remaining = Number.isFinite(maxAttachmentTextBytes)
    ? Math.max(0, maxAttachmentTextBytes)
    : MAX_PROMPT_ATTACHMENT_TEXT_BYTES;
  const takeText = (value) => {
    if (remaining <= 0) return "";
    const piece = clipTextToBytes(value, remaining);
    remaining = Math.max(0, remaining - Buffer.byteLength(piece, "utf8"));
    return piece;
  };

  const pushEntry = (entry) => {
    const abs = entry.path;
    if (!abs) return;
    const name = entry.name || path.basename(abs);
    const mimeType = entry.mimeType || guessMimeType(name);
    const kind = entry.kind || uploadKind(mimeType, name);
    let size = entry.size;
    if (!Number.isFinite(size)) {
      try {
        size = fs.statSync(abs).size;
      } catch {
        size = null;
      }
    }
    if (kind === "audio" && caps.audio === true) {
      try {
        const stat = fs.statSync(abs);
        if (stat.size <= MAX_EMBED_AUDIO_BYTES) {
          const data = fs.readFileSync(abs).toString("base64");
          blocks.push({ type: "audio", mimeType, data });
          return;
        }
      } catch {
        /* fall through to text summary */
      }
    }
    if (kind === "image" && caps.image === true) {
      try {
        const data = fs.readFileSync(abs).toString("base64");
        blocks.push({ type: "image", mimeType, data });
        return;
      } catch {
        /* fall through to text summary */
      }
    }
    if (kind === "text" && caps.embeddedContext === true) {
      try {
        const content = fs.readFileSync(abs, "utf8");
        blocks.push({
          type: "resource",
          resource: {
            uri: entry.uri || pathToFileURL(abs).href,
            mimeType,
            text: clipTextToBytes(content, MAX_EMBED_TEXT_BYTES),
          },
        });
        return;
      } catch {
        /* fall through to text summary */
      }
    }

    const rel = workspaceRelativePath(abs, cwd);
    const header = `[附件 ${name}（${kind}，${mimeType}，${size ?? "未知"} 字节）工作区路径：${rel}]`;
    const lines = [header];
    if (kind === "audio") {
      const transcript = typeof entry.transcript === "string" ? entry.transcript.trim() : "";
      if (transcript) {
        const piece = takeText(transcript);
        if (piece) lines.push(`录音转写：\n${piece}`);
      } else {
        lines.push("未提供自动转写；原始音频已保存在工作区路径。");
      }
    } else if (kind === "image") {
      lines.push("图片附件已保存在工作区路径（对端未声明图片输入能力）。");
    } else {
      let extracted = "";
      try {
        extracted = extractAttachmentText(abs, name, mimeType, remaining);
      } catch {
        extracted = "";
      }
      if (extracted && extracted.trim()) {
        const piece = takeText(extracted.trim());
        if (piece) lines.push(`提取内容：\n${piece}`);
      } else {
        lines.push(kind === "text" ? "未能读取文本内容。" : "未提取到可读文本；完整文件已保存在工作区路径。");
      }
    }
    blocks.push({ type: "text", text: lines.join("\n") });
  };

  for (const attachment of attachments) pushEntry(attachment);
  for (const mention of mentions) pushEntry(mention);
  return blocks;
}

/** Bounded workspace prompt for the `@` file mention menu. */
export function listWorkspaceFiles(cwd, rawQuery = "") {
  const root = resolveWorkspacePath(cwd);
  const query = String(rawQuery ?? "").trim().toLowerCase();
  const results = [];
  const queue = [{ dir: root, rel: "", depth: 0 }];
  let budget = FILE_WALK_BUDGET;
  const relPosix = (rel) => rel.split(path.sep).join("/");
  while (queue.length > 0 && budget > 0 && results.length < MAX_FILE_SUGGESTIONS * 2) {
    const current = queue.shift();
    let entries;
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (budget <= 0) break;
      if (entry.name.startsWith(".")) continue;
      budget -= 1;
      const rel = current.rel ? path.join(current.rel, entry.name) : entry.name;
      const relPath = relPosix(rel);
      const isDir = entry.isDirectory();
      if (isDir && SKIP_DIRS.has(entry.name)) continue;
      if (isDir) {
        if (current.depth < 4) queue.push({ dir: path.join(current.dir, entry.name), rel, depth: current.depth + 1 });
      }
      const haystack = relPath.toLowerCase();
      if (query && !haystack.includes(query)) continue;
      results.push({ path: relPath, name: entry.name, kind: isDir ? "dir" : "file" });
      if (results.length >= MAX_FILE_SUGGESTIONS) break;
    }
  }
  // Prefer files whose basename starts with the query, then shorter paths.
  if (query) {
    results.sort((a, b) => {
      const an = a.name.toLowerCase().startsWith(query) ? 0 : 1;
      const bn = b.name.toLowerCase().startsWith(query) ? 0 : 1;
      return an - bn || a.path.length - b.path.length || a.path.localeCompare(b.path);
    });
  }
  return results.slice(0, MAX_FILE_SUGGESTIONS);
}


// ── Workspace panel helpers (Orca-style file tree / Git / terminal) ─────────
// Every path is resolved inside the chosen workspace root; file writes are
// text-only, size-capped and guard against clobbering concurrent edits.

function normalizeWorkspaceRelPath(raw) {
  if (typeof raw !== "string") return null;
  let rel = raw.trim();
  if (!rel || rel.includes("\0")) return null;
  rel = rel.replace(/\\/g, "/");
  if (rel.startsWith("/") || /^[A-Za-z]:\//.test(rel)) return null;
  const parts = rel.split("/").filter((part) => part && part !== ".");
  if (parts.length === 0 || parts.some((part) => part === "..")) return null;
  return parts.join("/");
}

function workspaceError(message, code, status = 400) {
  return { error: message, code, status };
}

function resolveWorkspaceForCwd(rawCwd, fallbackCwd) {
  const cwd = resolveWorkspacePath(typeof rawCwd === "string" && rawCwd.trim() ? rawCwd : fallbackCwd, {
    base: fallbackCwd,
  });
  try {
    if (!fs.statSync(cwd).isDirectory()) return { error: workspaceError(`工作目录不存在：${cwd}`, "CWD_NOT_FOUND") };
  } catch {
    return { error: workspaceError(`工作目录不存在：${cwd}`, "CWD_NOT_FOUND") };
  }
  return { cwd };
}

export function listWorkspaceTree(cwd, rawRel = "") {
  const root = resolveWorkspacePath(cwd);
  let rel = "";
  if (rawRel) {
    const normalized = normalizeWorkspaceRelPath(rawRel);
    if (!normalized) return { error: workspaceError("无效的目录路径", "PATH_INVALID") };
    rel = normalized;
  }
  const dir = rel ? resolveInsideWorkspace(rel, root) : root;
  if (!dir) return { error: workspaceError("路径不在工作区内", "PATH_OUTSIDE_WORKSPACE", 403) };
  let stat;
  try {
    stat = fs.statSync(dir);
  } catch {
    return { error: workspaceError("目录不存在", "PATH_NOT_FOUND", 404) };
  }
  if (!stat.isDirectory()) return { error: workspaceError("不是目录", "NOT_DIRECTORY") };
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    return { error: workspaceError(`无法读取目录：${err?.message || err}`, "READDIR_FAILED") };
  }
  const out = [];
  for (const entry of entries) {
    if (entry.name === ".DS_Store") continue;
    const isDir = entry.isDirectory();
    if (isDir && WORKSPACE_SKIP_DIRS.has(entry.name)) continue;
    let entryStat = null;
    try {
      entryStat = fs.statSync(path.join(dir, entry.name));
    } catch {
      entryStat = null;
    }
    if (!entryStat) continue;
    const entryRel = rel ? `${rel}/${entry.name}` : entry.name;
    out.push({
      name: entry.name,
      path: entryRel,
      kind: entryStat.isDirectory() ? "dir" : "file",
      size: entryStat.isDirectory() ? null : entryStat.size,
      mtimeMs: entryStat.mtimeMs,
    });
    if (out.length >= MAX_WORKSPACE_TREE_ENTRIES) break;
  }
  out.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
  return { root, path: rel, entries: out };
}

function workspaceFileLanguage(rel) {
  const ext = path.extname(rel).toLowerCase().replace(/^\./, "");
  if (!ext) return "text";
  if (ext === "tsx" || ext === "jsx") return "typescript";
  if (ext === "mjs" || ext === "cjs") return "javascript";
  if (ext === "yml") return "yaml";
  if (ext === "md") return "markdown";
  return ext;
}

function probeOutcomeFile(cwd, rawRel) {
  try {
    const info = readWorkspaceFileInfo(cwd, rawRel);
    if (!info || info.error) return { exists: false };
    return {
      exists: true,
      mtimeMs: info.mtimeMs,
      ...(info.kind === "text" && typeof info.text === "string" ? { text: info.text } : {}),
    };
  } catch {
    return { exists: false };
  }
}

function readWorkspaceFileInfo(cwd, rawRel) {
  const root = resolveWorkspacePath(cwd);
  const rel = normalizeWorkspaceRelPath(rawRel);
  if (!rel) return { error: workspaceError("无效的文件路径", "PATH_INVALID") };
  const abs = resolveInsideWorkspace(rel, root);
  if (!abs) return { error: workspaceError("路径不在工作区内", "PATH_OUTSIDE_WORKSPACE", 403) };
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch {
    return { error: workspaceError("文件不存在", "FILE_NOT_FOUND", 404) };
  }
  if (!stat.isFile()) return { error: workspaceError("不是文件", "NOT_FILE") };
  const name = path.basename(rel);
  const mime = guessMimeType(name);
  const base = { path: rel, name, size: stat.size, mtimeMs: stat.mtimeMs };
  const isRasterImage =
    mime.startsWith("image/") && mime !== "image/svg+xml";
  if (isRasterImage) {
    const qs = new URLSearchParams({ cwd: root, path: rel, v: String(Math.trunc(stat.mtimeMs)) });
    return { ...base, kind: "image", mime, rawUrl: `/api/acp-chat/workspace/raw?${qs.toString()}` };
  }
  if (stat.size > MAX_WORKSPACE_FILE_BYTES) {
    return { ...base, kind: "too_large", maxBytes: MAX_WORKSPACE_FILE_BYTES };
  }
  let buf;
  try {
    buf = fs.readFileSync(abs);
  } catch (err) {
    return { error: workspaceError(`无法读取文件：${err?.message || err}`, "READ_FAILED") };
  }
  let text = null;
  if (!buf.subarray(0, 8192).includes(0)) {
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(buf);
    } catch {
      text = null;
    }
  }
  if (text === null) return { ...base, kind: "binary", mime };
  return { ...base, kind: "text", mime, language: workspaceFileLanguage(rel), text };
}

export function parseGitStatusPorcelain(stdout) {
  const out = { branch: null, detached: false, upstream: null, ahead: 0, behind: 0, files: [] };
  for (const line of String(stdout ?? "").split(/\r?\n/)) {
    if (!line) continue;
    if (line.startsWith("## ")) {
      const header = line.slice(3).trim();
      if (header.startsWith("No commits yet on ")) {
        out.branch = header.slice("No commits yet on ".length);
        continue;
      }
      const dots = header.indexOf("...");
      if (dots >= 0) {
        out.branch = header.slice(0, dots);
        let rest = header.slice(dots + 3);
        const metaAt = rest.indexOf(" [");
        if (metaAt >= 0) {
          const meta = rest.slice(metaAt + 2).replace(/\]$/, "");
          rest = rest.slice(0, metaAt);
          const ahead = /ahead (\d+)/.exec(meta);
          const behind = /behind (\d+)/.exec(meta);
          if (ahead) out.ahead = Number(ahead[1]);
          if (behind) out.behind = Number(behind[1]);
        }
        out.upstream = rest || null;
      } else {
        out.branch = header;
      }
      if (out.branch === "HEAD (no branch)") {
        out.branch = null;
        out.detached = true;
      }
      continue;
    }
    if (line.length < 4) continue;
    const index = line[0];
    const worktree = line[1];
    let rest = line.slice(3);
    let oldPath = null;
    const arrow = rest.indexOf(" -> ");
    if (arrow >= 0) {
      oldPath = rest.slice(0, arrow);
      rest = rest.slice(arrow + 4);
    }
    out.files.push({ path: rest, oldPath, index, worktree, status: `${index}${worktree}`.trim() || "??" });
  }
  return out;
}

function runGit(cwd, args, { timeout = 15_000 } = {}) {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["-C", cwd, "-c", "core.quotePath=false", ...args],
      {
        timeout,
        maxBuffer: 4 * 1024 * 1024,
        encoding: "utf8",
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", PAGER: "cat" },
      },
      (err, stdout, stderr) => {
        resolve({
          code: err ? (typeof err.code === "number" ? err.code : 1) : 0,
          missing: err?.code === "ENOENT",
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? ""),
        });
      },
    );
  });
}

async function gitRepoRoot(cwd) {
  const inside = await runGit(cwd, ["rev-parse", "--is-inside-work-tree"]);
  if (inside.missing) return { error: workspaceError("未找到 git 命令", "GIT_MISSING", 500) };
  if (inside.code !== 0 || inside.stdout.trim() !== "true") return { notRepo: true };
  const root = await runGit(cwd, ["rev-parse", "--show-toplevel"]);
  if (root.code !== 0 || !root.stdout.trim()) return { notRepo: true };
  return { repoRoot: resolveWorkspacePath(root.stdout.trim()) };
}

async function gitStatusFor(cwd) {
  const resolved = await gitRepoRoot(cwd);
  if (resolved.error) return resolved;
  if (resolved.notRepo) return { isRepo: false };
  const { repoRoot } = resolved;
  const [statusRes, logRes] = await Promise.all([
    runGit(repoRoot, ["status", "--porcelain=v1", "-b"]),
    runGit(repoRoot, ["log", "-1", "--format=%h%x00%s%x00%an%x00%cI"]),
  ]);
  if (statusRes.code !== 0) {
    return { error: workspaceError(statusRes.stderr.trim() || "git status 失败", "GIT_FAILED") };
  }
  const parsed = parseGitStatusPorcelain(statusRes.stdout);
  let head = null;
  if (logRes.code === 0 && logRes.stdout.trim()) {
    const [hash, subject, author, date] = logRes.stdout.trim().split("\x00");
    head = { hash, subject, author, date };
  }
  return { isRepo: true, repoRoot, ...parsed, head };
}

function truncateDiff(text, max = MAX_GIT_DIFF_BYTES) {
  const value = String(text ?? "");
  if (value.length <= max) return { text: value, truncated: false };
  return { text: `${value.slice(0, max)}\n…（diff 过大，已截断）`, truncated: true };
}

async function gitDiffFor(cwd, rawPath) {
  const resolved = await gitRepoRoot(cwd);
  if (resolved.error) return resolved;
  if (resolved.notRepo) return { error: workspaceError("当前目录不是 Git 仓库", "NOT_GIT_REPO", 400) };
  const { repoRoot } = resolved;
  const rel = normalizeWorkspaceRelPath(rawPath);
  if (!rel) return { error: workspaceError("无效的文件路径", "PATH_INVALID") };
  const [unstaged, staged, tracked] = await Promise.all([
    runGit(repoRoot, ["diff", "--no-color", "--no-ext-diff", "--", rel]),
    runGit(repoRoot, ["diff", "--no-color", "--no-ext-diff", "--cached", "--", rel]),
    runGit(repoRoot, ["ls-files", "--error-unmatch", "--", rel]),
  ]);
  let untrackedDiff = "";
  let binary = false;
  if (tracked.code !== 0) {
    const abs = resolveInsideWorkspace(rel, repoRoot);
    let stat = null;
    try {
      stat = abs ? fs.statSync(abs) : null;
    } catch {
      stat = null;
    }
    if (stat?.isFile()) {
      const fileInfo = readWorkspaceFileInfo(repoRoot, rel);
      if (fileInfo.kind === "text") {
        const lines = String(fileInfo.text ?? "").split("\n");
        const hasTrailingNewline = lines.length > 0 && lines[lines.length - 1] === "";
        const contentLines = hasTrailingNewline ? lines.slice(0, -1) : lines;
        const body = contentLines.map((line) => `+${line}`).join("\n");
        untrackedDiff = `diff --git a/${rel} b/${rel}\nnew file mode 100644\n--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,${Math.max(contentLines.length, 1)} @@\n${body}\n`;
      } else if (fileInfo.kind === "binary" || fileInfo.kind === "too_large") {
        binary = true;
      }
    }
  }
  const unstagedCut = truncateDiff(unstaged.stdout);
  const stagedCut = truncateDiff(staged.stdout);
  const untrackedCut = truncateDiff(untrackedDiff);
  return {
    isRepo: true,
    repoRoot,
    path: rel,
    unstagedDiff: unstagedCut.text,
    stagedDiff: stagedCut.text,
    untrackedDiff: untrackedCut.text,
    truncated: unstagedCut.truncated || stagedCut.truncated || untrackedCut.truncated,
    binary,
  };
}

function normalizeGitCommitHash(raw) {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!/^[0-9a-fA-F]{4,40}$/.test(value)) return null;
  return value.toLowerCase();
}

function parseGitNameStatus(stdout) {
  const files = [];
  for (const line of String(stdout ?? "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split("\t");
    if (parts.length < 2) continue;
    const code = parts[0].trim();
    const status = code[0] || "?";
    if ((status === "R" || status === "C") && parts.length >= 3) {
      files.push({ status, oldPath: parts[1], path: parts[2] });
    } else {
      files.push({ status, path: parts[1] });
    }
  }
  return files;
}

async function gitLogFor(cwd, rawLimit = 30) {
  const resolved = await gitRepoRoot(cwd);
  if (resolved.error) return resolved;
  if (resolved.notRepo) return { isRepo: false };
  const { repoRoot } = resolved;
  const parsedLimit = Number.isFinite(Number(rawLimit)) ? Math.trunc(Number(rawLimit)) : 30;
  const limit = Math.min(100, Math.max(1, parsedLimit));
  const format = "%H%x00%h%x00%an%x00%aI%x00%D%x00%s";
  const result = await runGit(repoRoot, ["log", `-n${limit}`, `--format=${format}`, "HEAD", "--"]);
  if (result.code !== 0) {
    const stderr = result.stderr.trim();
    if (/does not have any commits yet|unknown revision|bad default revision|ambiguous argument 'HEAD'|Needed a single revision/i.test(stderr)) {
      return { isRepo: true, repoRoot, commits: [] };
    }
    return { error: workspaceError(stderr || "git log 失败", "GIT_FAILED") };
  }
  const commits = [];
  for (const line of result.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const fields = line.split("\x00");
    if (fields.length < 6) continue;
    const [hash, shortHash, author, date, refs, subject] = fields;
    if (!/^[0-9a-fA-F]{7,40}$/.test(hash)) continue;
    commits.push({ hash, shortHash, author, date, refs, subject });
  }
  return { isRepo: true, repoRoot, commits };
}

async function gitShowFor(cwd, rawHash) {
  const resolved = await gitRepoRoot(cwd);
  if (resolved.error) return resolved;
  if (resolved.notRepo) return { error: workspaceError("当前目录不是 Git 仓库", "NOT_GIT_REPO", 400) };
  const hash = normalizeGitCommitHash(rawHash);
  if (!hash) return { error: workspaceError("无效的提交哈希", "COMMIT_INVALID", 400) };
  const { repoRoot } = resolved;
  const [metaRes, filesRes, patchRes] = await Promise.all([
    runGit(repoRoot, ["show", "-s", "--format=%H%x00%h%x00%an%x00%aI%x00%D%x00%s%x00%B", hash]),
    runGit(repoRoot, ["show", "--no-color", "--format=", "--name-status", "--find-renames", hash]),
    runGit(repoRoot, ["show", "--no-color", "--format=", "--patch", "--unified=3", hash]),
  ]);
  if (metaRes.code !== 0) {
    const stderr = metaRes.stderr.trim();
    const notFound = /bad object|unknown revision|does not exist|invalid object name|bad revision/i.test(stderr);
    return { error: workspaceError(notFound ? "提交不存在" : stderr || "git show 失败", notFound ? "COMMIT_NOT_FOUND" : "GIT_FAILED", notFound ? 404 : 400) };
  }
  if (patchRes.code !== 0 && !patchRes.stdout) {
    return { error: workspaceError(patchRes.stderr.trim() || "git show 失败", "GIT_FAILED") };
  }
  const fields = metaRes.stdout.split("\x00");
  if (fields.length < 6) return { error: workspaceError("无法解析提交信息", "GIT_FAILED") };
  const [fullHash, shortHash, author, date, refs, subject] = fields;
  const body = fields.slice(6).join("\x00").trim();
  const cut = truncateDiff(patchRes.stdout);
  return {
    isRepo: true,
    repoRoot,
    commit: { hash: fullHash, shortHash, author, date, refs, subject, body },
    files: filesRes.code === 0 ? parseGitNameStatus(filesRes.stdout) : [],
    diff: cut.text,
    truncated: cut.truncated,
  };
}

function normalizeGitRelPaths(rawPaths) {
  if (!Array.isArray(rawPaths) || rawPaths.length === 0 || rawPaths.length > 200) return null;
  const out = [];
  for (const raw of rawPaths) {
    const rel = normalizeWorkspaceRelPath(raw);
    if (!rel) return null;
    if (!out.includes(rel)) out.push(rel);
  }
  return out;
}

function killProcessGroup(child, signal = "SIGTERM") {
  if (!child || child.exitCode !== null || child.killed) return;
  try {
    if (process.platform !== "win32" && child.pid) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      /* already gone */
    }
  }
}

// ── Workspace entry mutations (new file/dir, rename, delete) ─────────────────
// Existing paths go through resolveInsideWorkspace (realpath); entries that do
// not exist yet are resolved by their real parent so creation can never follow a
// symlinked directory out of the workspace. `.git` metadata stays off limits.

function isProtectedWorkspaceRel(rel) {
  return String(rel ?? "")
    .split("/")
    .some((segment) => segment === ".git");
}

function resolveWorkspaceEntryPath(rawRel, root) {
  const rel = normalizeWorkspaceRelPath(rawRel);
  if (!rel) return { error: workspaceError("无效的路径", "PATH_INVALID") };
  if (isProtectedWorkspaceRel(rel)) return { error: workspaceError("不允许修改 .git 目录", "PROTECTED_PATH", 403) };
  let realRoot;
  try {
    realRoot = fs.realpathSync(root);
  } catch {
    return { error: workspaceError("工作目录不存在", "CWD_NOT_FOUND") };
  }
  const parentRel = path.posix.dirname(rel);
  const parentAbs = parentRel === "." ? realRoot : path.join(realRoot, parentRel);
  let realParent;
  try {
    realParent = fs.realpathSync(parentAbs);
  } catch {
    return { error: workspaceError("父目录不存在", "PARENT_NOT_FOUND", 404) };
  }
  if (realParent !== realRoot && !realParent.startsWith(`${realRoot}${path.sep}`)) {
    return { error: workspaceError("路径不在工作区内", "PATH_OUTSIDE_WORKSPACE", 403) };
  }
  let parentStat;
  try {
    parentStat = fs.statSync(realParent);
  } catch {
    return { error: workspaceError("父目录不存在", "PARENT_NOT_FOUND", 404) };
  }
  if (!parentStat.isDirectory()) return { error: workspaceError("父路径不是目录", "PARENT_NOT_DIRECTORY") };
  const base = path.posix.basename(rel);
  return { rel, abs: path.join(realParent, base), root: realRoot };
}

export function createWorkspaceEntry(cwd, rawRel, kind, content = "") {
  const root = resolveWorkspacePath(cwd);
  const entry = resolveWorkspaceEntryPath(rawRel, root);
  if (entry.error) return entry;
  if (kind !== "file" && kind !== "dir") return { error: workspaceError("无效的条目类型", "KIND_INVALID") };
  try {
    fs.lstatSync(entry.abs);
    return { error: workspaceError("同名文件或目录已存在", "ENTRY_EXISTS", 409) };
  } catch {
    /* expected: new entry */
  }
  if (kind === "dir") {
    try {
      fs.mkdirSync(entry.abs);
    } catch (err) {
      return { error: workspaceError(`创建目录失败：${err?.message || err}`, "CREATE_FAILED") };
    }
    return { ok: true, path: entry.rel, kind: "dir" };
  }
  if (typeof content !== "string") return { error: workspaceError("text is required", "TEXT_REQUIRED") };
  if (Buffer.byteLength(content, "utf8") > MAX_WORKSPACE_FILE_BYTES) {
    return { error: workspaceError("文件内容过大，无法创建", "FILE_TOO_LARGE", 413) };
  }
  try {
    fs.writeFileSync(entry.abs, content, { encoding: "utf8", flag: "wx" });
  } catch (err) {
    if (err?.code === "EEXIST") return { error: workspaceError("同名文件或目录已存在", "ENTRY_EXISTS", 409) };
    return { error: workspaceError(`创建文件失败：${err?.message || err}`, "CREATE_FAILED") };
  }
  return { ok: true, path: entry.rel, kind: "file" };
}

export function renameWorkspaceEntry(cwd, rawFrom, rawTo) {
  const root = resolveWorkspacePath(cwd);
  const from = resolveWorkspaceEntryPath(rawFrom, root);
  if (from.error) return from;
  const to = resolveWorkspaceEntryPath(rawTo, root);
  if (to.error) return to;
  if (from.rel === to.rel) return { ok: true, from: from.rel, to: to.rel };
  let stat;
  try {
    stat = fs.lstatSync(from.abs);
  } catch {
    return { error: workspaceError("文件或目录不存在", "ENTRY_NOT_FOUND", 404) };
  }
  if (to.rel.startsWith(`${from.rel}/`)) {
    return { error: workspaceError("不能把目录移动到自身内部", "MOVE_INTO_SELF") };
  }
  try {
    fs.lstatSync(to.abs);
    return { error: workspaceError("目标已存在", "ENTRY_EXISTS", 409) };
  } catch {
    /* expected: target does not exist */
  }
  try {
    fs.renameSync(from.abs, to.abs);
  } catch (err) {
    return { error: workspaceError(`重命名失败：${err?.message || err}`, "RENAME_FAILED") };
  }
  return { ok: true, from: from.rel, to: to.rel, kind: stat.isDirectory() ? "dir" : "file" };
}

export function deleteWorkspaceEntry(cwd, rawRel) {
  const root = resolveWorkspacePath(cwd);
  const entry = resolveWorkspaceEntryPath(rawRel, root);
  if (entry.error) return entry;
  let stat;
  try {
    stat = fs.lstatSync(entry.abs);
  } catch {
    return { error: workspaceError("文件或目录不存在", "ENTRY_NOT_FOUND", 404) };
  }
  try {
    fs.rmSync(entry.abs, { recursive: stat.isDirectory(), force: false });
  } catch (err) {
    return { error: workspaceError(`删除失败：${err?.message || err}`, "DELETE_FAILED") };
  }
  return { ok: true, path: entry.rel, kind: stat.isDirectory() ? "dir" : "file" };
}

// ── Git branches: list / switch / create ─────────────────────────────────────

function normalizeGitBranchName(raw) {
  const name = typeof raw === "string" ? raw.trim() : "";
  if (!name || name.length > 200) return null;
  if (name.startsWith("-") || name.startsWith("/") || name.endsWith("/") || name.endsWith(".")) return null;
  if (name.includes("..") || name.includes("@{") || name.includes("//")) return null;
  for (const ch of name) {
    const code = ch.charCodeAt(0);
    if (code <= 0x20 || code === 0x7f || "~^:?*[]\\".includes(ch)) return null;
  }
  if (name.split("/").some((part) => part === "" || part.startsWith(".") || part.endsWith(".lock"))) return null;
  return name;
}

async function gitBranchesFor(cwd) {
  const resolved = await gitRepoRoot(cwd);
  if (resolved.error) return resolved;
  if (resolved.notRepo) return { isRepo: false };
  const { repoRoot } = resolved;
  const [branchRes, symbolicRes] = await Promise.all([
    runGit(repoRoot, ["branch", "--format=%(HEAD)%00%(refname:short)%00%(upstream:short)%00%(subject)"]),
    runGit(repoRoot, ["symbolic-ref", "--quiet", "--short", "HEAD"]),
  ]);
  if (branchRes.code !== 0) {
    return { error: workspaceError(branchRes.stderr.trim() || "git branch 失败", "GIT_FAILED") };
  }
  const branches = [];
  for (const line of branchRes.stdout.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [headMark, name, upstream, subject] = line.split("\x00");
    if (!name) continue;
    branches.push({
      name,
      current: headMark === "*",
      upstream: upstream || null,
      subject: subject || "",
    });
  }
  const current = symbolicRes.code === 0 ? symbolicRes.stdout.trim() || null : null;
  return { isRepo: true, repoRoot, current, detached: !current, branches };
}

async function gitCheckoutFor(cwd, rawBranch, create) {
  const resolved = await gitRepoRoot(cwd);
  if (resolved.error) return resolved;
  if (resolved.notRepo) return { error: workspaceError("当前目录不是 Git 仓库", "NOT_GIT_REPO") };
  const branch = normalizeGitBranchName(rawBranch);
  if (!branch) return { error: workspaceError("无效的分支名", "BRANCH_INVALID") };
  const { repoRoot } = resolved;
  const valid = await runGit(repoRoot, ["check-ref-format", "--branch", branch]);
  if (valid.code !== 0) return { error: workspaceError("无效的分支名", "BRANCH_INVALID") };
  const exists = await runGit(repoRoot, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
  if (create) {
    if (exists.code === 0) return { error: workspaceError("分支已存在", "BRANCH_EXISTS", 409) };
  } else if (exists.code !== 0) {
    return { error: workspaceError("分支不存在", "BRANCH_NOT_FOUND", 404) };
  }
  const result = create
    ? await runGit(repoRoot, ["checkout", "-b", branch])
    : await runGit(repoRoot, ["checkout", branch]);
  if (result.code !== 0) {
    const detail = (result.stderr || result.stdout).trim();
    return {
      error: workspaceError(detail || "切换分支失败", "CHECKOUT_FAILED", 409),
      detail,
    };
  }
  const status = await gitStatusFor(cwd);
  return { ok: true, branch, created: Boolean(create), status };
}

// ── Real PTY terminal (xterm.js over SSE + input/resize/cancel POSTs) ───────

let nodePtyModule;
let nodePtyLoadError = null;

function loadNodePty() {
  if (nodePtyModule !== undefined) return nodePtyModule;
  try {
    const require = createRequire(import.meta.url);
    nodePtyModule = require("node-pty");
  } catch (err) {
    nodePtyModule = null;
    nodePtyLoadError = err;
  }
  return nodePtyModule;
}

function clampPtySize(cols, rows) {
  const c = Number.isFinite(Number(cols)) ? Math.trunc(Number(cols)) : PTY_DEFAULT_COLS;
  const r = Number.isFinite(Number(rows)) ? Math.trunc(Number(rows)) : PTY_DEFAULT_ROWS;
  return {
    cols: Math.min(PTY_MAX_COLS, Math.max(PTY_MIN_COLS, c)),
    rows: Math.min(PTY_MAX_ROWS, Math.max(PTY_MIN_ROWS, r)),
  };
}

function ptyShellSpec() {
  if (process.platform === "win32") {
    return { shell: process.env.ComSpec || "cmd.exe", args: [] };
  }
  const candidates = [process.env.SHELL, "/bin/zsh", "/bin/bash", "/bin/sh"].filter(Boolean);
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return { shell: candidate, args: [] };
    } catch {
      /* try next */
    }
  }
  return { shell: "/bin/sh", args: [] };
}

/** Best-effort ASR for staged audio attachments through the facet voice proxy. */
async function transcribeUpload(req, absPath, name, mimeType) {
  const port = req.socket?.localPort || Number(process.env.PORT);
  if (!port) return null;
  try {
    const form = new FormData();
    form.append("file", new Blob([fs.readFileSync(absPath)], { type: mimeType || "application/octet-stream" }), name);
    const headers = {};
    if (req.headers?.cookie) headers.cookie = req.headers.cookie;
    const response = await fetch(`http://127.0.0.1:${port}/api/voice/transcriptions`, {
      method: "POST",
      headers,
      body: form,
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) return null;
    const data = await response.json();
    const text = typeof data?.text === "string" ? data.text.trim() : "";
    return text || null;
  } catch {
    return null;
  }
}

const ARG_KEYS = ["command", "file_path", "path", "prompt", "query", "url", "pattern"];

/** One-line argument summary (same shape as facet/web conversation-model). */
export function summarizeToolArgs(raw) {
  const text = typeof raw === "string" ? raw : raw === undefined || raw === null ? "" : JSON.stringify(raw);
  if (!String(text).trim()) return "";
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return truncate(text, 160);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return truncate(String(text), 160);
  for (const key of ARG_KEYS) {
    const value = parsed[key];
    if (typeof value === "string" && value !== "") return truncate(value, 160);
  }
  try {
    return truncate(JSON.stringify(parsed), 160);
  } catch {
    return "";
  }
}

function contentText(value) {
  if (typeof value === "string") return value;
  if (!Array.isArray(value)) return "";
  const parts = [];
  for (const item of value) {
    if (!item) continue;
    if (typeof item === "string") {
      parts.push(item);
      continue;
    }
    if (item.type === "text" && typeof item.text === "string") {
      parts.push(item.text);
      continue;
    }
    if (item.type === "content" && item.content) {
      const inner = contentText([item.content]);
      if (inner) parts.push(inner);
      continue;
    }
    if (item.type === "diff") {
      const p = item.path ? `${item.path}\n` : "";
      parts.push(`${p}${item.newText ?? ""}`);
    }
  }
  return parts.join("\n");
}

/** Extract a compact result preview from a tool_call_update payload. */
export function toolResultSummary(update) {
  let text = contentText(update?.content);
  if (!text && update?.rawOutput !== undefined && update?.rawOutput !== null) {
    if (typeof update.rawOutput === "string") text = update.rawOutput;
    else {
      try {
        text = JSON.stringify(update.rawOutput);
      } catch {
        text = String(update.rawOutput);
      }
    }
  }
  return truncate(text.trim(), MAX_RESULT_PREVIEW);
}

/** Full-ish raw input for the expanded tool-call pane (bounded so records stay small). */
export function rawInputText(raw) {
  if (raw === undefined || raw === null) return "";
  if (typeof raw === "string") return truncate(raw, MAX_TOOL_INPUT_TEXT);
  try {
    return truncate(JSON.stringify(raw, null, 2), MAX_TOOL_INPUT_TEXT);
  } catch {
    return truncate(String(raw), MAX_TOOL_INPUT_TEXT);
  }
}

/** Full tool output + structured diffs for rich tool rendering. */
export function toolContentDetails(update) {
  const diffs = [];
  const texts = [];
  const items = Array.isArray(update?.content) ? update.content : [];
  for (const item of items) {
    if (!item) continue;
    if (item.type === "diff") {
      diffs.push({
        path: String(item.path ?? ""),
        oldText: truncate(String(item.oldText ?? ""), MAX_TOOL_DIFF_TEXT),
        newText: truncate(String(item.newText ?? ""), MAX_TOOL_DIFF_TEXT),
      });
      continue;
    }
    const piece = contentText([item]);
    if (piece) texts.push(piece);
  }
  if (texts.length === 0 && update?.rawOutput !== undefined && update?.rawOutput !== null) {
    if (typeof update.rawOutput === "string") texts.push(update.rawOutput);
    else {
      try {
        texts.push(JSON.stringify(update.rawOutput));
      } catch {
        texts.push(String(update.rawOutput));
      }
    }
  }
  return { resultFull: truncate(texts.join("\n").trim(), MAX_TOOL_RESULT_FULL), diffs };
}

function mapToolStatus(status) {
  const s = String(status ?? "").toLowerCase();
  if (s === "completed" || s === "success" || s === "ok") return "ok";
  if (s === "failed" || s === "error") return "error";
  return "running";
}

function normalizeHarnessId(raw) {
  const value = String(raw ?? "").trim();
  if (!value) return "";
  if (value === "claude") return "claude-code";
  if (value === "acp") return "claude-code";
  return value;
}

function modelsForHarness(id, config) {
  const set = new Set();
  const cfgModels = config?.models ?? {};
  for (const key of [id, `${id}-acp`, `${id}-cdp`]) {
    if (typeof cfgModels[key] === "string" && cfgModels[key].trim()) set.add(cfgModels[key].trim());
  }
  for (const m of MODEL_HINTS[id] ?? []) set.add(m);
  return [...set];
}

function defaultModelForHarness(id, config) {
  const cfgModels = config?.models ?? {};
  for (const key of [id, `${id}-acp`, `${id}-cdp`]) {
    if (typeof cfgModels[key] === "string" && cfgModels[key].trim()) return cfgModels[key].trim();
  }
  return "";
}

/** A session record is the persisted transcript; live state lives in AcpChatSession. */
export function emptySessionRecord({ id, harness, cwd, model = null }) {
  const at = nowIso();
  return {
    id,
    harness,
    cwd,
    model: model || null,
    title: "新对话",
    createdAt: at,
    updatedAt: at,
    turns: [],
    availableCommands: [],
    capabilities: null,
    uploads: [],
  };
}

function safeLoadRecord(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (!raw || typeof raw !== "object" || !raw.id) return null;
    const turns = Array.isArray(raw.turns) ? raw.turns : [];
    // A persisted "running" turn can only come from a facet process that died
    // mid-turn (live sessions never reload from disk). Surface it as an
    // interrupted error instead of an eternal spinner in the transcript.
    for (const turn of turns) {
      if (!turn || turn.status !== "running") continue;
      turn.status = "error";
      turn.error = turn.error || "上次生成在 Facet 服务重启时中断，请重新发送。";
      turn.stopReason = "interrupted";
    }
    return {
      ...raw,
      turns,
      availableCommands: Array.isArray(raw.availableCommands) ? raw.availableCommands : [],
      capabilities: raw.capabilities && typeof raw.capabilities === "object" ? raw.capabilities : null,
      uploads: Array.isArray(raw.uploads) ? raw.uploads : [],
      title: typeof raw.title === "string" && raw.title ? raw.title : "新对话",
    };
  } catch {
    return null;
  }
}

function writeRecord(dir, record) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${record.id}.json`);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2));
  fs.renameSync(tmp, file);
}

/** Streamable session record + ACP child process. One session = one agent child. */
export class AcpChatSession {
  constructor({ record, storeDir, log = console, spawnSpecFor = localAcpSpawnSpec, rbac = null, rulePublications = null }) {
    this.storeDir = storeDir;
    this.rbac = rbac;
    this.rulePublications = rulePublications;
    this.permissionRequests = 0;
    this.surfaceAlarmEmitted = false;
    this.log = log;
    this.spawnSpecFor = spawnSpecFor;
    this.record = record;
    if (!Array.isArray(this.record.availableCommands)) this.record.availableCommands = [];
    if (!this.record.capabilities || typeof this.record.capabilities !== "object") this.record.capabilities = null;
    if (!Array.isArray(this.record.uploads)) this.record.uploads = [];
    this.proc = null;
    this.rl = null;
    this.stderrRl = null;
    this.exited = null;
    this.pending = new Map();
    this.nextId = 1;
    this.acpSessionId = null;
    this.starting = null;
    this.busy = false;
    this.currentTurn = null;
    this.activeEmit = null;
    this.cancelRequested = false;
    this.cancelTimer = null;
    this.idleFlushTimer = null;
    this.flushCancelRequested = false;
    this.lastStderr = "";
    this.stopped = false;
    this.commandWaiters = new Set();
    this.commandsLoaded = false;
    this.pendingPermissions = new Map();
    const envFlush = process.env.FACET_ACP_CHAT_IDLE_FLUSH_MS;
    this.idleFlushMs = envFlush !== undefined
      ? Math.max(0, Number(envFlush) || 0)
      : record.harness === "doubao"
        ? DEFAULT_DOUBAO_IDLE_FLUSH_MS
        : 0;
  }

  get id() {
    return this.record.id;
  }

  get harness() {
    return this.record.harness;
  }

  get cwd() {
    return this.record.cwd;
  }

  summary() {
    const turns = this.record.turns;
    const last = turns[turns.length - 1];
    return {
      id: this.record.id,
      harness: this.record.harness,
      cwd: this.record.cwd,
      model: this.record.model ?? null,
      title: this.record.title,
      createdAt: this.record.createdAt,
      updatedAt: this.record.updatedAt,
      turnCount: turns.length,
      running: this.busy,
      lastStatus: last?.status ?? null,
    };
  }

  snapshot() {
    return {
      ...this.summary(),
      availableCommands: Array.isArray(this.record.availableCommands) ? this.record.availableCommands : [],
      capabilities: this.record.capabilities ?? null,
      contextUsage: this.record.contextUsage ?? null,
      pendingPermissions: [...this.pendingPermissions.values()].map((entry) => entry.permission),
      turns: this.record.turns.map((turn) => publicTurn(turn, this.record.id)),
      // 权限面生效状态（us-rbac-local-directory A3）：读面如实说有没有裁决落点，
      // 没收到过 ACP 权限请求就写「未生效（无权限请求面）」，不装作已生效。
      ...(this.rbac
        ? (() => {
            const surface = this.#currentSurface();
            return { rbac: { ...surface, alarm: this.#surfaceAlarm(surface) } };
          })()
        : {}),
    };
  }

  #currentSurface() {
    return permissionSurfaceStatus({
      harness: this.record.harness,
      sawPermissionRequest: this.permissionRequests > 0 ? true : this.record.turns.length > 0 ? false : null,
      dirGated: typeof this.rbac.authorize === "function",
    });
  }

  /** 权限面硬报警：跑过回合却从没收到 session/request_permission → 读面报红 + 日志一次。 */
  #surfaceAlarm(surface) {
    const alarm = surfaceAlarm({ sessionId: this.record.id, harness: this.record.harness, status: surface });
    if (alarm && !this.surfaceAlarmEmitted) {
      this.surfaceAlarmEmitted = true;
      this.log?.warn?.(`[facet-acp-chat] ${alarm.code}: ${alarm.message}`);
      try {
        this.activeEmit?.("rbac_surface_alarm", alarm);
      } catch {
        /* observer never breaks the turn */
      }
    }
    return alarm;
  }

  persist() {
    try {
      writeRecord(this.storeDir, this.record);
    } catch (err) {
      this.log?.warn?.(`[facet-acp-chat] persist ${this.record.id} failed: ${err?.message || err}`);
    }
  }

  async ensureStarted() {
    if (this.exited) throw new Error(this.stopped ? "session stopped" : `ACP agent exited (code ${this.exited.code}, signal ${this.exited.signal})`);
    if (this.acpSessionId) return this.acpSessionId;
    if (this.starting) return this.starting;
    this.starting = this.#startAndHandshake().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  /** Start (or reuse) the agent and wait for its `available_commands_update`. */
  async warmCommands(timeoutMs = COMMANDS_WARM_TIMEOUT_MS) {
    if (Array.isArray(this.record.availableCommands) && this.record.availableCommands.length > 0) {
      return this.record.availableCommands;
    }
    await this.ensureStarted();
    if (this.commandsLoaded) return Array.isArray(this.record.availableCommands) ? this.record.availableCommands : [];
    return await new Promise((resolve) => {
      let settled = false;
      const finish = (commands) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.commandWaiters.delete(finish);
        resolve(Array.isArray(commands) ? commands : []);
      };
      const timer = setTimeout(() => finish(this.record.availableCommands), Math.max(0, Number(timeoutMs) || 0));
      timer.unref?.();
      this.commandWaiters.add(finish);
    });
  }

  #settleCommandWaiters(commands = this.record.availableCommands) {
    const list = Array.isArray(commands) ? commands : [];
    for (const resolve of [...this.commandWaiters]) resolve(list);
    this.commandWaiters.clear();
  }

  async #startAndHandshake() {
    const spec = this.spawnSpecFor(this.record.harness, {
      cwd: this.record.cwd,
      permissionMode: "bypass",
      model: this.record.model || null,
    });
    if (!spec || !spec.command) {
      throw Object.assign(new Error(`harness ${this.record.harness} is not installed on this host`), {
        code: "HARNESS_NOT_AVAILABLE",
        status: 400,
      });
    }
    if (!fs.existsSync(this.record.cwd)) {
      throw Object.assign(new Error(`workspace does not exist: ${this.record.cwd}`), {
        code: "CWD_NOT_FOUND",
        status: 400,
      });
    }
    const proc = spawn(spec.command, spec.args ?? [], {
      cwd: this.record.cwd,
      env: { ...(spec.env ?? process.env) },
      stdio: ["pipe", "pipe", "pipe"],
      detached: process.platform !== "win32",
    });
    this.proc = proc;
    registerChildProcess(proc, { group: process.platform !== "win32" });
    this.exited = null;
    this.lastStderr = "";

    proc.once("error", (err) => {
      this.log?.warn?.(`[facet-acp-chat] spawn ${this.record.harness} failed: ${err?.message || err}`);
      this.#handleExit({ code: null, signal: null, spawnError: err });
    });
    proc.once("exit", (code, signal) => {
      this.#handleExit({ code, signal });
    });

    this.rl = createInterface({ input: proc.stdout });
    this.rl.on("line", (line) => this.#handleLine(line));
    this.stderrRl = createInterface({ input: proc.stderr });
    this.stderrRl.on("line", (line) => {
      const text = String(line ?? "").trim();
      if (!text) return;
      this.lastStderr = text.slice(0, 500);
      this.log?.warn?.(`[facet-acp-chat:${this.record.harness}] ${text.slice(0, 300)}`);
    });

    const init = await this.#request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: true, writeTextFile: true }, terminal: false },
        // doubao's ACP agent refuses initialize without a non-empty clientInfo.name.
        clientInfo: { name: "facet-chat", version: "1.0.0" },
      },
      STARTUP_TIMEOUT_MS,
    );
    if (!init || typeof init !== "object") {
      // ACP initialize returns an object; never trust a silent empty reply.
    } else if (init.agentCapabilities && typeof init.agentCapabilities === "object") {
      this.record.capabilities = init.agentCapabilities;
      this.persist();
    }
    const created = await this.#request(
      "session/new",
      {
        cwd: this.record.cwd,
        mcpServers: [],
        ...(this.record.model ? { _meta: { claudeCode: { options: { model: this.record.model } } } } : {}),
      },
      STARTUP_TIMEOUT_MS,
    );
    const acpSessionId = created?.sessionId;
    if (!acpSessionId) {
      throw new Error("ACP session/new did not return a sessionId");
    }
    this.acpSessionId = acpSessionId;
    return acpSessionId;
  }

  #request(method, params, timeoutMs = 0) {
    if (!this.proc || this.exited) {
      return Promise.reject(new Error(this.exited ? `ACP agent exited (code ${this.exited.code}, signal ${this.exited.signal})` : "ACP agent is not running"));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      let timer = null;
      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`ACP ${method} timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        timer.unref?.();
      }
      this.pending.set(id, {
        resolve: (v) => {
          if (timer) clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          if (timer) clearTimeout(timer);
          reject(e);
        },
      });
      try {
        this.proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      } catch (err) {
        this.pending.delete(id);
        if (timer) clearTimeout(timer);
        reject(err);
      }
    });
  }

  #notify(method, params) {
    try {
      this.proc?.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
    } catch {
      /* dead pipe surfaces on the next request / exit */
    }
  }

  #reply(id, result, error) {
    const body = error ? { jsonrpc: "2.0", id, error } : { jsonrpc: "2.0", id, result };
    try {
      this.proc?.stdin?.write(`${JSON.stringify(body)}\n`);
    } catch {
      /* child gone */
    }
  }

  #handleLine(line) {
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return; // non-JSON stdout noise is not ours
    }
    if (!msg || typeof msg !== "object") return;
    if (msg.id !== undefined && msg.method === undefined) {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      if (msg.error) {
        pending.reject(
          Object.assign(new Error(`ACP ${msg.error.message || "error"}`), {
            code: msg.error.code,
            data: msg.error.data,
          }),
        );
      } else {
        pending.resolve(msg.result);
      }
      return;
    }
    if (msg.method === "session/update") {
      this.#handleUpdate(msg.params ?? {});
      return;
    }
    if (msg.method !== undefined && msg.id !== undefined) {
      this.#handleAgentRequest(msg);
    }
  }

  async #fsGate(action, rawPath) {
    if (!this.rbac || typeof this.rbac.authorize !== "function") return { allowed: true, gated: false };
    const principal = typeof this.rbac.principal === "function" ? this.rbac.principal(this) : this.rbac.principal ?? null;
    if (!principal) return { allowed: false, gated: true, reason: "没有主体，目录访问默认拒绝" };
    const filePath = resolveWorkspacePath(rawPath, { base: this.record.cwd });
    try {
      const out = await this.rbac.authorize({
        principal,
        action,
        resource: `fs:${filePath}`,
        channel: "acp-fs",
        defaultEffect: "deny",
        context: {
          args: { action, rawPath },
          resource: { id: `fs:${filePath}`, path: filePath },
          principal,
          env: {},
          meta: { channel: "acp-fs", sessionId: this.record?.id ?? null },
        },
      });
      return { allowed: out?.decision === true, gated: true, reason: out?.reason ?? null, policyId: out?.policyId ?? null };
    } catch (err) {
      return { allowed: false, gated: true, reason: `RBAC 裁决失败：${err?.message || err}` };
    }
  }

  async #handleAgentRequest(msg) {
    const method = msg.method;
    const params = msg.params ?? {};
    if (method === "session/request_permission") {
      // 这是唯一的工具权限裁决落点：收到过才说明工具有机会被闸住（A3 的读面依据）。
      this.permissionRequests += 1;
      if (typeof this.rbac?.decidePermission === "function") {
        try {
          const principal = typeof this.rbac.principal === "function" ? this.rbac.principal(this) : this.rbac.principal ?? null;
          const out = await this.rbac.decidePermission({ principal, params });
          if (out && out.decision === false) {
            this.#reply(msg.id, { outcome: { outcome: "cancelled" } });
            return;
          }
        } catch {
          this.#reply(msg.id, { outcome: { outcome: "cancelled" } });
          return;
        }
      }
      const rawOptions = Array.isArray(params.options) ? params.options : [];
      const options = rawOptions
        .map((o) => ({
          optionId: String(o?.optionId ?? ""),
          name: String(o?.name ?? o?.label ?? o?.optionId ?? ""),
          ...(typeof o?.kind === "string" ? { kind: o.kind } : {}),
        }))
        .filter((o) => o.optionId);
      if (options.length === 0) {
        this.#reply(msg.id, { outcome: { outcome: "cancelled" } });
        return;
      }
      const toolCall = params.toolCall && typeof params.toolCall === "object" ? params.toolCall : {};
      const permission = {
        id: newId("perm"),
        createdAt: nowIso(),
        toolCallId: typeof toolCall.toolCallId === "string" ? toolCall.toolCallId : null,
        title: String(toolCall.title || toolCall.name || params.toolCallId || "工具调用"),
        ...(typeof toolCall.kind === "string" ? { kind: toolCall.kind } : {}),
        rawInputText: rawInputText(toolCall.rawInput),
        options,
      };
      this.pendingPermissions.set(permission.id, { permission, rpcId: msg.id });
      try {
        this.activeEmit?.("permission_request", { permission });
      } catch {
        /* observer never breaks the turn */
      }
      return;
    }
    if (method === "fs/read_text_file") {
      try {
        const filePath = resolveWorkspacePath(params.path, { base: this.record.cwd });
        const gate = await this.#fsGate("read", filePath);
        if (!gate.allowed) {
          this.#reply(msg.id, undefined, { code: -32001, message: `RBAC denied: ${gate.reason ?? "read denied"}` });
          return;
        }
        const stat = fs.statSync(filePath);
        if (!stat.isFile()) throw new Error("not a regular file");
        let content = fs.readFileSync(filePath, "utf8");
        if (content.length > MAX_FILE_BYTES) content = content.slice(0, MAX_FILE_BYTES);
        if (params.line || params.limit) {
          const lines = content.split("\n");
          const start = Math.max(0, (Number(params.line) || 1) - 1);
          const count = Math.max(1, Number(params.limit) || lines.length);
          content = lines.slice(start, start + count).join("\n");
        }
        this.#reply(msg.id, { content });
      } catch (err) {
        this.#reply(msg.id, undefined, { code: -32000, message: err?.message || "read failed" });
      }
      return;
    }
    if (method === "fs/write_text_file") {
      try {
        const filePath = resolveWorkspacePath(params.path, { base: this.record.cwd });
        const gate = await this.#fsGate("update", filePath);
        if (!gate.allowed) {
          this.#reply(msg.id, undefined, { code: -32001, message: `RBAC denied: ${gate.reason ?? "write denied"}` });
          return;
        }
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, String(params.content ?? ""));
        this.#reply(msg.id, null);
      } catch (err) {
        this.#reply(msg.id, undefined, { code: -32000, message: err?.message || "write failed" });
      }
      return;
    }
    this.#reply(msg.id, undefined, { code: -32601, message: `Method not found: ${method}` });
  }

  /** Resolve a pending ACP `session/request_permission` from the UI. */
  resolvePermission(permissionId, { optionId, cancel = false } = {}) {
    const entry = this.pendingPermissions.get(String(permissionId ?? ""));
    if (!entry) return null;
    let resolved;
    if (cancel) {
      resolved = { id: entry.permission.id, outcome: "cancelled", optionId: null };
      this.pendingPermissions.delete(entry.permission.id);
      this.#reply(entry.rpcId, { outcome: { outcome: "cancelled" } });
    } else {
      const chosen = entry.permission.options.find((option) => option.optionId === optionId);
      if (!chosen) {
        throw Object.assign(new Error("unknown permission option"), { code: "BAD_OPTION", status: 400 });
      }
      resolved = { id: entry.permission.id, outcome: "selected", optionId: chosen.optionId };
      this.pendingPermissions.delete(entry.permission.id);
      this.#reply(entry.rpcId, { outcome: { outcome: "selected", optionId: chosen.optionId } });
    }
    try {
      this.activeEmit?.("permission_resolved", resolved);
    } catch {
      /* observer never breaks the turn */
    }
    return resolved;
  }

  #settlePermissions() {
    if (this.pendingPermissions.size === 0) return;
    const pending = [...this.pendingPermissions.values()];
    this.pendingPermissions.clear();
    for (const entry of pending) {
      try {
        this.#reply(entry.rpcId, { outcome: { outcome: "cancelled" } });
      } catch {
        /* child may already be gone */
      }
      try {
        this.activeEmit?.("permission_resolved", { id: entry.permission.id, outcome: "cancelled", optionId: null });
      } catch {
        /* observer never breaks the turn */
      }
    }
  }

  #clearIdleFlush() {
    if (this.idleFlushTimer) clearTimeout(this.idleFlushTimer);
    this.idleFlushTimer = null;
  }

  #armIdleFlush() {
    if (!this.idleFlushMs || !this.busy || !this.currentTurn || this.cancelRequested || this.flushCancelRequested) return;
    this.#clearIdleFlush();
    this.idleFlushTimer = setTimeout(() => {
      this.idleFlushTimer = null;
      this.#maybeIdleFlush();
    }, this.idleFlushMs);
    this.idleFlushTimer.unref?.();
  }

  #maybeIdleFlush() {
    if (!this.busy || !this.currentTurn || this.cancelRequested || this.flushCancelRequested) return;
    if (this.pendingPermissions.size > 0) return;
    const blocks = this.currentTurn.blocks ?? [];
    const runningTool = blocks.some((b) => b.kind === "toolTrail" && b.status === "running");
    const hasText = blocks.some((b) => b.kind === "text" && String(b.text ?? "").trim());
    if (runningTool || !hasText) return;
    this.flushCancelRequested = true;
    if (this.acpSessionId) this.#notify("session/cancel", { sessionId: this.acpSessionId });
  }

  #handleUpdate(params) {
    if (params?.sessionId && this.acpSessionId && params.sessionId !== this.acpSessionId) return;
    const update = params?.update;
    if (!update) return;
    const kind = update.sessionUpdate;
    // The agent can announce `/` commands right after session/new or during a
    // turn. Handle it before the currentTurn guard so commands aren't dropped.
    if (kind === "available_commands_update") {
      const raw = Array.isArray(update.availableCommands) ? update.availableCommands : [];
      const commands = raw
        .filter((command) => command && typeof command.name === "string" && command.name.trim())
        .map((command) => ({
          name: String(command.name).replace(/^\/+/, "").trim(),
          description: typeof command.description === "string" ? command.description : "",
          ...(command.input && typeof command.input === "object" ? { input: command.input } : {}),
        }))
        .filter((command) => command.name);
      this.record.availableCommands = commands;
      this.record.updatedAt = nowIso();
      this.persist();
      this.commandsLoaded = true;
      this.#settleCommandWaiters(commands);
      try {
        this.activeEmit?.("commands", { commands });
      } catch {
        /* observer never breaks the turn */
      }
      return;
    }
    const turn = this.currentTurn;
    if (!turn) return;
    this.#armIdleFlush();
    const emit = (event, data) => {
      try {
        this.activeEmit?.(event, data);
      } catch {
        /* observer never breaks the turn */
      }
    };

    const appendText = (blockKind, field, piece) => {
      if (typeof piece !== "string" || piece === "") return;
      let block = turn.blocks[turn.blocks.length - 1];
      if (!block || block.kind !== blockKind) {
        block = { kind: blockKind, id: `${blockKind}-${turn.blocks.length + 1}`, text: "" };
        turn.blocks.push(block);
      }
      block.text = (block.text ?? "") + piece;
      block[field] = block.text;
      emit(blockKind === "thinking" ? "thinking" : "delta", {
        text: piece,
        blockId: block.id,
        ...(blockKind === "thinking" ? {} : { reasoning: false }),
      });
    };

    if (kind === "agent_message_chunk") {
      const piece = typeof update?.content?.text === "string" ? update.content.text : "";
      appendText("text", "text", piece);
      return;
    }
    if (kind === "agent_thought_chunk") {
      const piece = typeof update?.content?.text === "string" ? update.content.text : "";
      appendText("thinking", "thinking", piece);
      return;
    }
    if (kind === "tool_call" || kind === "tool_call_update") {
      let callId = update.toolCallId;
      if (!callId) {
        turn.toolSeq = (turn.toolSeq ?? 0) + 1;
        callId = `tool-${turn.toolSeq}`;
      }
      let block = turn.blocks.find((b) => b.kind === "toolTrail" && b.id === callId);
      if (!block) {
        block = {
          kind: "toolTrail",
          id: callId,
          turn: turn.index ?? 0,
          step: 0,
          name: update.title || update.name || update.kind || "tool",
          argsSummary: summarizeToolArgs(update.rawInput),
          status: "running",
        };
        turn.blocks.push(block);
        turn._toolStartedAt = turn._toolStartedAt ?? {};
        turn._toolStartedAt[callId] = Date.now();
      } else {
        if (update.title) block.name = update.title;
        if (update.rawInput !== undefined && update.rawInput !== null && !block.argsSummary) {
          block.argsSummary = summarizeToolArgs(update.rawInput);
        }
      }
      if (update.kind && !block.toolKind) block.toolKind = update.kind;
      const result = toolResultSummary(update);
      if (result) block.resultSummary = result;
      if (update.rawInput !== undefined && update.rawInput !== null) {
        block.rawInputText = rawInputText(update.rawInput);
      }
      const details = toolContentDetails(update);
      if (details.resultFull) block.resultFull = details.resultFull;
      if (details.diffs.length > 0) block.diffs = details.diffs;
      const startedAt = turn._toolStartedAt?.[callId];
      if (startedAt) block.durationMs = Date.now() - startedAt;
      if (kind === "tool_call_update") {
        block.status = mapToolStatus(update.status);
      } else if (update.status) {
        block.status = mapToolStatus(update.status);
      }
      emit("tool", { block: publicBlock(block) });
      return;
    }
    if (kind === "plan") {
      const entries = (Array.isArray(update.entries) ? update.entries : [])
        .slice(0, MAX_PLAN_ENTRIES)
        .map((entry) => ({
          content: String(entry?.content ?? ""),
          ...(typeof entry?.priority === "string" ? { priority: entry.priority } : {}),
          ...(typeof entry?.status === "string" ? { status: entry.status } : {}),
        }))
        .filter((entry) => entry.content);
      turn.plan = entries;
      emit("plan", { entries });
      return;
    }
    if (kind === "usage_update") {
      const usage = {
        used: Number.isFinite(update.used) ? update.used : null,
        size: Number.isFinite(update.size) ? update.size : null,
        cost: update.cost ?? null,
      };
      this.record.contextUsage = { ...usage, updatedAt: nowIso() };
      emit("usage", usage);
    }
  }

  #handleExit({ code, signal, spawnError } = {}) {
    if (this.exited) return;
    this.#settlePermissions();
    this.exited = { code: code ?? null, signal: signal ?? null };
    const reason = spawnError
      ? `无法启动 ${this.record.harness}：${spawnError.message || spawnError}`
      : `ACP agent 已退出（code ${code ?? "null"}, signal ${signal ?? "null"}）${this.lastStderr ? `：${this.lastStderr}` : ""}`;
    const hadPending = this.pending.size > 0;
    for (const [, pending] of this.pending) pending.reject(new Error(reason));
    this.pending.clear();
    this.#settleCommandWaiters(this.record.availableCommands);
    this.proc = null;
    this.rl?.close?.();
    this.stderrRl?.close?.();
    // A pending request rejects into runTurn's catch (which owns settling the
    // turn). Only a turn with NO in-flight request needs the fallback here.
    if (this.busy && this.currentTurn && !hadPending) {
      this.#failTurn(reason);
    }
  }

  #failTurn(message) {
    const turn = this.currentTurn;
    if (!turn) return;
    this.#settlePermissions();
    this.cancelTimer && clearTimeout(this.cancelTimer);
    this.cancelTimer = null;
    this.#clearIdleFlush();
    const cancelled = this.cancelRequested;
    const flushed = this.flushCancelRequested && !this.cancelRequested;
    turn.status = flushed ? "done" : cancelled ? "cancelled" : "error";
    turn.error = cancelled || flushed ? null : String(message ?? "turn failed").slice(0, 1_000);
    turn.stopReason = flushed ? "end_turn" : cancelled ? "cancelled" : "error";
    turn.durationMs = turn._startedAt ? Date.now() - turn._startedAt : null;
    delete turn._startedAt;
    delete turn._toolStartedAt;
    this.record.updatedAt = nowIso();
    this.persist();
    const emit = this.activeEmit;
    this.activeEmit = null;
    this.busy = false;
    this.currentTurn = null;
    this.cancelRequested = false;
    this.flushCancelRequested = false;
    try {
      if (this.rbac) this.#surfaceAlarm(this.#currentSurface());
      if (!cancelled && turn.error) emit?.("error", { message: turn.error, code: "TURN_FAILED" });
      emit?.("done", {
        status: turn.status,
        stopReason: turn.stopReason,
        durationMs: turn.durationMs,
        error: turn.error ?? null,
      });
    } catch {
      /* the SSE client may be gone */
    }
  }

  async runTurn(input, emit) {
    if (this.busy) {
      throw Object.assign(new Error("this session is already running a turn"), { code: "BUSY", status: 409 });
    }
    const payload = typeof input === "string" ? { text: input } : input && typeof input === "object" ? input : {};
    const userText = String(payload.text ?? "").trim();
    const attachmentIds = Array.isArray(payload.attachments)
      ? payload.attachments.filter((id) => typeof id === "string")
      : [];
    const attachments = [];
    for (const id of attachmentIds) {
      const upload = (this.record.uploads ?? []).find((entry) => entry?.id === id);
      if (!upload?.path) continue;
      try {
        if (!fs.statSync(upload.path).isFile()) continue;
      } catch {
        continue;
      }
      attachments.push(upload);
    }
    if (!userText && attachments.length === 0) {
      throw Object.assign(new Error("text or attachment is required"), { code: "EMPTY_TEXT", status: 400 });
    }
    this.#clearIdleFlush();
    this.busy = true;
    this.cancelRequested = false;
    this.flushCancelRequested = false;
    const turn = {
      id: newId("turn"),
      at: nowIso(),
      userText,
      attachments: attachments.map((attachment) => ({
        id: attachment.id,
        name: attachment.name,
        mimeType: attachment.mimeType ?? null,
        size: attachment.size ?? null,
        kind: attachment.kind ?? "binary",
      })),
      blocks: [],
      plan: [],
      status: "running",
      stopReason: null,
      usage: null,
      durationMs: null,
      _startedAt: Date.now(),
      _toolStartedAt: {},
    };
    turn.index = this.record.turns.length;
    this.record.turns.push(turn);
    if (!this.record.title || this.record.title === "新对话") {
      const seed = userText || attachments.map((attachment) => attachment.name).join(" ");
      this.record.title = truncate(seed.replace(/\s+/g, " "), 48);
    }
    this.record.updatedAt = turn.at;
    this.currentTurn = turn;
    this.activeEmit = emit;
    this.persist();

    try {
      const acpSessionId = await this.ensureStarted();
      if (this.cancelRequested) throw Object.assign(new Error("cancelled"), { code: "CANCELLED" });
      const mentions = resolveWorkspaceMentions(userText, this.record.cwd);
      const activeRules =
        typeof this.rulePublications?.activeFor === "function"
          ? this.rulePublications.activeFor(this.record.cwd)
          : [];
      const publishedRulesText = formatPublishedRulesPrompt(activeRules);
      if (activeRules.length > 0) {
        turn.publishedRules = activeRules.map((rule) => ({
          publicationId: rule.publicationId,
          path: rule.path,
          contentHash: rule.contentHash,
        }));
      }
      const prompt = buildPromptBlocks({
        text: publishedRulesText ? `${publishedRulesText}\n\n${userText}` : userText,
        attachments,
        mentions,
        capabilities: this.record.capabilities,
        cwd: this.record.cwd,
      });
      const response = await this.#request("session/prompt", {
        sessionId: acpSessionId,
        prompt,
      });
      const stopReason = response?.stopReason ?? "end_turn";
      const flushed = this.flushCancelRequested && !this.cancelRequested;
      const cancelled = this.cancelRequested || (stopReason === "cancelled" && !flushed);
      turn.stopReason = flushed ? "end_turn" : stopReason;
      turn.usage = response?.usage ?? null;
      turn.status = cancelled ? "cancelled" : "done";
      if (!turn.blocks.some((b) => b.kind === "text" && b.text.trim())) {
        if (!cancelled) {
          turn.status = "error";
          turn.error = "本轮没有收到助手文本输出（模型不可用或拒绝回答）";
        }
      }
      turn.durationMs = Date.now() - turn._startedAt;
      delete turn._startedAt;
      delete turn._toolStartedAt;
      if (this.cancelTimer) clearTimeout(this.cancelTimer);
      this.cancelTimer = null;
      this.#clearIdleFlush();
      this.record.updatedAt = nowIso();
      this.persist();
      const donePayload = {
        status: turn.status,
        stopReason: turn.stopReason,
        usage: turn.usage,
        contextUsage: this.record.contextUsage ?? null,
        durationMs: turn.durationMs,
        error: turn.error ?? null,
      };
      this.#settlePermissions();
      this.activeEmit = null;
      this.busy = false;
      this.currentTurn = null;
      this.cancelRequested = false;
      this.flushCancelRequested = false;
      if (this.rbac) this.#surfaceAlarm(this.#currentSurface());
      if (turn.status === "error" && turn.error) emit?.("error", { message: turn.error, code: "EMPTY_TURN" });
      emit?.("done", donePayload);
      return publicTurn(turn, this.record.id);
    } catch (err) {
      if (this.currentTurn !== turn) return publicTurn(turn, this.record.id);
      if (this.cancelTimer) clearTimeout(this.cancelTimer);
      this.cancelTimer = null;
      this.#clearIdleFlush();
      const flushed = this.flushCancelRequested && !this.cancelRequested;
      const cancelled = this.cancelRequested || (!flushed && err?.code === "CANCELLED");
      if (flushed && !cancelled) {
        turn.status = "done";
        turn.error = null;
        turn.stopReason = "end_turn";
      } else {
        turn.status = cancelled ? "cancelled" : "error";
        turn.error = cancelled ? null : truncate(err?.message || String(err), 1_000);
        turn.stopReason = cancelled ? "cancelled" : "error";
      }
      turn.durationMs = turn._startedAt ? Date.now() - turn._startedAt : null;
      delete turn._startedAt;
      delete turn._toolStartedAt;
      this.record.updatedAt = nowIso();
      this.persist();
      const donePayload = {
        status: turn.status,
        stopReason: turn.stopReason,
        contextUsage: this.record.contextUsage ?? null,
        durationMs: turn.durationMs,
        error: turn.error ?? null,
      };
      this.#settlePermissions();
      const emitter = this.activeEmit;
      this.activeEmit = null;
      this.busy = false;
      this.currentTurn = null;
      this.cancelRequested = false;
      this.flushCancelRequested = false;
      try {
        if (this.rbac) this.#surfaceAlarm(this.#currentSurface());
        if (!cancelled && turn.error) emitter?.("error", { message: turn.error, code: err?.code ?? "TURN_FAILED" });
        emitter?.("done", donePayload);
      } catch {
        /* client gone */
      }
      return publicTurn(turn, this.record.id);
    }
  }

  async cancel() {
    if (!this.busy) return false;
    this.#settlePermissions();
    this.cancelRequested = true;
    this.flushCancelRequested = false;
    this.#clearIdleFlush();
    if (this.acpSessionId) this.#notify("session/cancel", { sessionId: this.acpSessionId });
    if (this.cancelTimer) clearTimeout(this.cancelTimer);
    this.cancelTimer = setTimeout(() => {
      if (!this.busy) return;
      // Some agents ignore session/cancel. Escalate to process teardown; the
      // pending prompt request rejects and runTurn settles as cancelled.
      this.#killProcess("SIGTERM");
      setTimeout(() => {
        if (this.busy) this.#killProcess("SIGKILL");
      }, 1_000).unref?.();
    }, CANCEL_GRACE_MS);
    this.cancelTimer.unref?.();
    return true;
  }

  #killProcess(signal = "SIGTERM") {
    const proc = this.proc;
    if (!proc || !proc.pid) return;
    try {
      if (process.platform !== "win32") process.kill(-proc.pid, signal);
      else proc.kill(signal);
    } catch {
      try {
        proc.kill(signal);
      } catch {
        /* already gone */
      }
    }
  }

  async stop() {
    this.stopped = true;
    this.#settlePermissions();
    this.#settleCommandWaiters(this.record.availableCommands);
    this.#clearIdleFlush();
    if (this.cancelTimer) clearTimeout(this.cancelTimer);
    this.cancelTimer = null;
    const proc = this.proc;
    if (!proc) return;
    const exited = new Promise((resolve) => {
      if (this.exited) return resolve();
      proc.once("exit", () => resolve());
      setTimeout(resolve, 1_500).unref?.();
    });
    this.#killProcess("SIGTERM");
    await exited;
    if (!this.exited && proc.pid) {
      this.#killProcess("SIGKILL");
    }
  }
}

function publicBlock(block) {
  if (block.kind === "toolTrail") {
    return {
      kind: "toolTrail",
      id: block.id,
      turn: block.turn ?? 0,
      step: block.step ?? 0,
      name: block.name,
      argsSummary: block.argsSummary ?? "",
      status: block.status,
      ...(block.durationMs !== undefined ? { durationMs: block.durationMs } : {}),
      ...(block.resultSummary !== undefined ? { resultSummary: block.resultSummary } : {}),
      ...(block.rawInputText ? { rawInputText: block.rawInputText } : {}),
      ...(block.resultFull ? { resultFull: block.resultFull } : {}),
      ...(Array.isArray(block.diffs) && block.diffs.length > 0 ? { diffs: block.diffs } : {}),
      ...(block.toolKind ? { toolKind: block.toolKind } : {}),
    };
  }
  return { ...block };
}

function publicTurn(turn, sessionId = null) {
  return {
    id: turn.id,
    at: turn.at,
    userText: turn.userText,
    attachments: Array.isArray(turn.attachments)
      ? turn.attachments.map((attachment) => ({
          ...attachment,
          ...(sessionId && attachment?.id
            ? {
                url: `/api/acp-chat/sessions/${encodeURIComponent(sessionId)}/uploads/${encodeURIComponent(attachment.id)}/content`,
              }
            : {}),
        }))
      : [],
    blocks: (turn.blocks ?? []).map(publicBlock),
    plan: Array.isArray(turn.plan) ? turn.plan : [],
    status: turn.status,
    error: turn.error ?? null,
    stopReason: turn.stopReason ?? null,
    usage: turn.usage ?? null,
    durationMs: turn.durationMs ?? null,
  };
}

// ── route registration ──────────────────────────────────────────────────────

/**
 * Mount `/api/acp-chat*` on the facet express app.
 *
 * @param {import("express").Express} app
 * @param {object} opts
 * @param {(req:any)=>{email:string}|null} opts.resolveUser
 * @param {string} [opts.dataRoot]
 * @param {(req:any,res:any)=>void} [opts.rejectUnauthenticated]
 * @param {Function} [opts.spawnSpecFor] test seam replacing localAcpSpawnSpec
 * @param {Function} [opts.availableHarnesses] test seam replacing availableLocalHarnesses
 * @param {string} [opts.defaultCwd]
 * @param {object} [opts.log]
 */
export function registerAcpChatRoutes(
  app,
  {
    resolveUser,
    dataRoot = process.env.FACET_DATA_ROOT || process.env.DATA_ROOT || path.resolve("data"),
    rejectUnauthenticated = (_req, res) => res.status(401).json({ error: "Authentication required", loginUrl: "/auth/login" }),
    spawnSpecFor = localAcpSpawnSpec,
    availableHarnesses = availableLocalHarnesses,
    defaultCwd = process.cwd(),
    log = console,
    rbac = null,
    rbacStore = null,
  } = {},
) {
  if (typeof resolveUser !== "function") throw new TypeError("registerAcpChatRoutes requires resolveUser(req)");
  const storeDir = path.join(dataRoot, "acp-chat");
  const live = new Map();
  const execRuns = new Map();
  const ptyRuns = new Map();
  const router = Router();
  const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });
  const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  function loadRecord(id) {
    if (!/^[A-Za-z0-9._-]+$/.test(String(id ?? ""))) return null;
    const file = path.join(storeDir, `${id}.json`);
    if (!fs.existsSync(file)) return null;
    return safeLoadRecord(file);
  }

  function ruleReviewsFile() {
    return path.join(storeDir, "rule-reviews.json");
  }

  function loadRuleReviews() {
    try {
      const raw = JSON.parse(fs.readFileSync(ruleReviewsFile(), "utf8"));
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
      return raw;
    } catch {
      return {};
    }
  }

  function persistRuleReviews(reviews) {
    fs.mkdirSync(storeDir, { recursive: true });
    const file = ruleReviewsFile();
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(reviews, null, 2), "utf8");
    fs.renameSync(tmp, file);
  }

  function rulePublicationsFile() {
    return path.join(storeDir, "rule-publications.json");
  }

  function loadRulePublications() {
    try {
      return normalizeRulePublications(JSON.parse(fs.readFileSync(rulePublicationsFile(), "utf8")));
    } catch {
      return { version: RULE_PUBLICATIONS_VERSION, rules: {} };
    }
  }

  function persistRulePublications(data) {
    fs.mkdirSync(storeDir, { recursive: true });
    const file = rulePublicationsFile();
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(normalizeRulePublications(data), null, 2), "utf8");
    fs.renameSync(tmp, file);
  }

  const rulePublicationStore = {
    activeFor: (cwd) => activePublicationsFor(loadRulePublications(), cwd),
  };

  function snapshotRecord(sessionId) {
    const liveSession = live.get(sessionId);
    if (liveSession) {
      try {
        const snap = liveSession.snapshot();
        if (snap) return snap;
      } catch {
        /* fall back to disk */
      }
    }
    return loadRecord(sessionId);
  }

  function findOutcomeOccurrence(record, occurrenceId, reviews) {
    const projected = projectSessionOutcomes(record, { ruleReviews: reviews });
    for (const outcome of projected.outcomes) {
      for (const occurrence of outcome.occurrences) {
        if (occurrence.id === occurrenceId) return { outcome, occurrence };
      }
    }
    return null;
  }

  function listRecords() {
    if (!fs.existsSync(storeDir)) return [];
    const out = [];
    for (const name of fs.readdirSync(storeDir)) {
      if (!name.endsWith(".json")) continue;
      const rec = safeLoadRecord(path.join(storeDir, name));
      if (rec) out.push(rec);
    }
    return out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  function getLiveSession(record) {
    let session = live.get(record.id);
    if (!session) {
      session = new AcpChatSession({
        record,
        storeDir,
        log,
        spawnSpecFor,
        rbac,
        rulePublications: rulePublicationStore,
      });
      live.set(record.id, session);
    }
    return session;
  }

  function summaryOf(record) {
    const session = live.get(record.id);
    if (session) return session.summary();
    const last = record.turns[record.turns.length - 1];
    return {
      id: record.id,
      harness: record.harness,
      cwd: record.cwd,
      model: record.model ?? null,
      title: record.title,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
      turnCount: record.turns.length,
      running: false,
      lastStatus: last?.status ?? null,
    };
  }

  router.use((req, res, next) => {
    let user = null;
    try {
      user = resolveUser(req);
    } catch {
      user = null;
    }
    if (!user?.email) return rejectUnauthenticated(req, res);
    req.acpChatUser = user;
    next();
  });

  // ── GET /harnesses ────────────────────────────────────────────────────────
  router.get(
    "/harnesses",
    asyncHandler(async (_req, res) => {
      const installed = new Set(availableHarnesses() ?? []);
      const config = loadHarnessConfig();
      const harnesses = HARNESSES.filter((h) => h?.execute?.adapter === "acp").map((h) => ({
        id: h.id,
        label: HARNESS_LABELS[h.id] ?? h.id,
        installed: installed.has(h.id),
        models: modelsForHarness(h.id, config),
        defaultModel: defaultModelForHarness(h.id, config),
        capabilities: h.execute?.capabilities ?? {},
      }));
      res.json({
        harnesses,
        defaultCwd: resolveWorkspacePath(defaultCwd),
        home: os.homedir(),
      });
    }),
  );

  // ── GET /files — `@` mention candidates for a draft (before a session exists)
  router.get(
    "/files",
    asyncHandler(async (req, res) => {
      const rawCwd = typeof req.query?.cwd === "string" && req.query.cwd.trim() ? req.query.cwd : defaultCwd;
      const cwd = resolveWorkspacePath(rawCwd, { base: defaultCwd });
      let isDir = false;
      try {
        isDir = fs.statSync(cwd).isDirectory();
      } catch {
        isDir = false;
      }
      if (!isDir) {
        return res.status(400).json({ error: `工作目录不存在：${cwd}`, code: "CWD_NOT_FOUND" });
      }
      const query = typeof req.query?.q === "string" ? req.query.q : "";
      res.json({ files: listWorkspaceFiles(cwd, query) });
    }),
  );

  // ── GET /outcomes — 产出物投影（sessionId=本次对话 / cwd=持续工作）──────
  router.get(
    "/outcomes",
    asyncHandler(async (req, res) => {
      const sessionId = typeof req.query?.sessionId === "string" ? req.query.sessionId.trim() : "";
      if (sessionId) {
        const liveSession = live.get(sessionId);
        let record = null;
        if (liveSession) {
          try {
            record = liveSession.snapshot();
          } catch {
            record = null;
          }
        }
        if (!record) record = loadRecord(sessionId);
        if (!record) return res.status(404).json({ error: "session not found", code: "NO_SESSION" });
        const projected = projectSessionOutcomes(record, { ruleReviews: loadRuleReviews() });
        const sessionCwd = resolveWorkspacePath(record.cwd || defaultCwd, { base: defaultCwd });
        attachPublicationToOutcomes(projected, sessionCwd, loadRulePublications());
        return res.json(
          annotateOutcomeFreshness(projected, (rel) => probeOutcomeFile(sessionCwd, rel)),
        );
      }
      const rawCwd = typeof req.query?.cwd === "string" && req.query.cwd.trim() ? req.query.cwd : defaultCwd;
      const cwd = resolveWorkspacePath(rawCwd, { base: defaultCwd });
      let isDir = false;
      try {
        isDir = fs.statSync(cwd).isDirectory();
      } catch {
        isDir = false;
      }
      if (!isDir) {
        return res.status(400).json({ error: `工作目录不存在：${cwd}`, code: "CWD_NOT_FOUND" });
      }
      const limitRaw = Number(req.query?.limit);
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(100, Math.floor(limitRaw)) : 20;
      const records = listRecords().map((record) => {
        const liveSession = live.get(record.id);
        if (!liveSession) return record;
        try {
          return liveSession.snapshot();
        } catch {
          return record;
        }
      });
      const projected = projectWorkspaceOutcomes(records, { cwd, limit, ruleReviews: loadRuleReviews() });
      attachPublicationToOutcomes(projected, cwd, loadRulePublications());
      res.json(annotateOutcomeFreshness(projected, (rel) => probeOutcomeFile(cwd, rel)));
    }),
  );

  // ── POST /outcomes/rule-review — 规则/规则变更的人工确认或驳回（仅记台账）
  router.post(
    "/outcomes/rule-review",
    asyncHandler(async (req, res) => {
      const sessionId = typeof req.body?.sessionId === "string" ? req.body.sessionId.trim() : "";
      const occurrenceId = typeof req.body?.occurrenceId === "string" ? req.body.occurrenceId.trim() : "";
      const decision = typeof req.body?.decision === "string" ? req.body.decision.trim() : "";
      const note = typeof req.body?.note === "string" ? req.body.note.trim().slice(0, 500) : "";
      if (!sessionId || !occurrenceId) {
        return res.status(400).json({ error: "sessionId 和 occurrenceId 必填", code: "REVIEW_TARGET_REQUIRED" });
      }
      if (!["confirm", "reject", "reset"].includes(decision)) {
        return res.status(400).json({ error: "decision 必须是 confirm / reject / reset", code: "DECISION_INVALID" });
      }
      const liveSession = live.get(sessionId);
      let record = null;
      if (liveSession) {
        try {
          record = liveSession.snapshot();
        } catch {
          record = null;
        }
      }
      if (!record) record = loadRecord(sessionId);
      if (!record) return res.status(404).json({ error: "session not found", code: "NO_SESSION" });

      const reviews = loadRuleReviews();
      const projected = projectSessionOutcomes(record, { ruleReviews: reviews });
      let target = null;
      for (const outcome of projected.outcomes) {
        for (const occurrence of outcome.occurrences) {
          if (occurrence.id === occurrenceId) {
            target = { outcome, occurrence };
            break;
          }
        }
        if (target) break;
      }
      if (!target) {
        return res.status(404).json({ error: "未找到对应的产出物记录", code: "OCCURRENCE_NOT_FOUND" });
      }
      if (target.occurrence.kind !== "rule" && target.occurrence.kind !== "rule_change") {
        return res.status(400).json({ error: "只有规则/规则变更产出物可以确认或驳回", code: "NOT_RULE_OCCURRENCE" });
      }
      if (decision === "reset") {
        delete reviews[occurrenceId];
        persistRuleReviews(reviews);
        return res.json({ occurrenceId, status: "pending_confirmation", review: null });
      }
      const entry = {
        occurrenceId,
        decision,
        actor: String(req.acpChatUser?.email || "local"),
        at: new Date().toISOString(),
        ...(note ? { note } : {}),
        sessionId,
        turnId: target.occurrence.turnId,
        toolId: target.occurrence.toolId,
        artifactKey: target.outcome.artifactKey,
        ...(target.occurrence.path ? { path: target.occurrence.path } : {}),
      };
      reviews[occurrenceId] = entry;
      persistRuleReviews(reviews);
      res.json({ occurrenceId, status: decision === "confirm" ? "confirmed" : "rejected", review: entry });
    }),
  );

  // ── GET /rules — 当前工作目录已发布（生效中）规则摘要 ───────────────────────
  router.get(
    "/rules",
    asyncHandler(async (req, res) => {
      const rawCwd = typeof req.query?.cwd === "string" && req.query.cwd.trim() ? req.query.cwd : defaultCwd;
      const cwd = resolveWorkspacePath(rawCwd, { base: defaultCwd });
      let isDir = false;
      try {
        isDir = fs.statSync(cwd).isDirectory();
      } catch {
        isDir = false;
      }
      if (!isDir) return res.status(400).json({ error: `工作目录不存在：${cwd}`, code: "CWD_NOT_FOUND" });
      const rules = activePublicationsFor(loadRulePublications(), cwd).map(summarizePublication);
      res.json({ cwd, rules, generatedAt: new Date().toISOString() });
    }),
  );

  // ── POST /outcomes/rule-publish — 已确认规则发布生效（含 facet-rbac 指令落库）──
  router.post(
    "/outcomes/rule-publish",
    asyncHandler(async (req, res) => {
      const sessionId = typeof req.body?.sessionId === "string" ? req.body.sessionId.trim() : "";
      const occurrenceId = typeof req.body?.occurrenceId === "string" ? req.body.occurrenceId.trim() : "";
      if (!sessionId || !occurrenceId) {
        return res.status(400).json({ error: "sessionId 和 occurrenceId 必填", code: "PUBLISH_TARGET_REQUIRED" });
      }
      const record = snapshotRecord(sessionId);
      if (!record) return res.status(404).json({ error: "session not found", code: "NO_SESSION" });
      const cwd = resolveWorkspacePath(record.cwd || defaultCwd, { base: defaultCwd });
      const reviews = loadRuleReviews();
      const target = findOutcomeOccurrence(record, occurrenceId, reviews);
      if (!target) return res.status(404).json({ error: "未找到对应的产出物记录", code: "OCCURRENCE_NOT_FOUND" });
      if (target.occurrence.kind !== "rule" && target.occurrence.kind !== "rule_change") {
        return res.status(400).json({ error: "只有规则/规则变更产出物可以发布", code: "NOT_RULE_OCCURRENCE" });
      }
      if (target.outcome.occurrences[0]?.id !== occurrenceId) {
        return res.status(409).json({
          error: "只能发布当前最新 occurrence；旧变更请先重新审阅最新版本",
          code: "RULE_OCCURRENCE_STALE",
        });
      }
      const review = reviews[occurrenceId];
      if (!review || review.decision !== "confirm") {
        return res.status(409).json({
          error: "规则必须先人工确认后才能发布",
          code: "RULE_NOT_CONFIRMED",
        });
      }
      const relPath = normalizeWorkspaceRelPath(target.occurrence.path ?? "");
      const diff = target.occurrence.diff;
      if (!relPath || !diff || diff.truncated || typeof diff.newText !== "string") {
        return res.status(409).json({
          error: "该规则产出没有完整可发布的文本（缺少 diff 或已截断），无法发布",
          code: "RULE_DIFF_REQUIRED",
        });
      }
      let content;
      try {
        const abs = path.resolve(cwd, relPath);
        const st = fs.statSync(abs);
        if (!st.isFile()) {
          return res.status(404).json({ error: `规则文件不存在：${relPath}`, code: "RULE_FILE_MISSING" });
        }
        if (!resolveInsideWorkspace(relPath, cwd)) {
          return res.status(409).json({ error: `规则文件路径越出工作区：${relPath}`, code: "RULE_FILE_UNREADABLE" });
        }
        content = fs.readFileSync(abs, "utf8");
      } catch (err) {
        if (err?.code === "ENOENT") {
          return res.status(404).json({ error: `规则文件不存在：${relPath}`, code: "RULE_FILE_MISSING" });
        }
        return res.status(409).json({
          error: `无法读取规则文件：${err?.message || err}`,
          code: "RULE_FILE_UNREADABLE",
        });
      }
      if (content !== diff.newText) {
        return res.status(409).json({
          error: "规则文件内容在人工确认后被改动，与审阅内容不一致；请重新审阅确认后再发布",
          code: "RULE_CONTENT_CHANGED",
          approvedHash: hashRuleContent(diff.newText),
          currentHash: hashRuleContent(content),
        });
      }
      const parsed = parseRbacDirectives(content);
      if (!parsed.ok) {
        return res.status(400).json({
          error: `规则内 facet-rbac 指令不合法：${parsed.errors.join("；")}`,
          code: "RULE_RBAC_INVALID",
          errors: parsed.errors,
        });
      }
      const publicationId = rulePublicationIdFor(cwd, relPath);
      const key = rulePublicationKey(cwd, relPath);
      const data = loadRulePublications();
      const previous = data.rules[key] ?? null;
      const previousActivePolicies =
        previous?.status === "active" && Array.isArray(previous.rbacPolicies) ? previous.rbacPolicies : [];
      const needsRbacStore = parsed.directives.length > 0 || previousActivePolicies.length > 0;
      if (needsRbacStore && (!rbacStore || typeof rbacStore.upsertPolicy !== "function" || typeof rbacStore.revokePolicy !== "function")) {
        return res.status(503).json({
          error: "RBAC 存储不可用，无法让规则内的 RBAC 指令生效",
          code: "RBAC_STORE_UNAVAILABLE",
        });
      }
      const actor = String(req.acpChatUser?.email || "local");
      const policySpecs = parsed.directives.map((directive) => ({
        ...directive,
        policyId: rulePolicyIdFor(publicationId, directive.id),
      }));
      const appliedPolicyIds = [];
      try {
        for (const spec of policySpecs) {
          await rbacStore.upsertPolicy(
            {
              id: spec.policyId,
              principal: spec.principal,
              resource: spec.resource,
              actions: spec.actions,
              effect: spec.effect,
              mode: spec.mode ?? "enforce",
              note: `由规则发布 ${relPath}（${publicationId}）同步${spec.note ? `：${spec.note}` : ""}`,
            },
            { actor: `rule-publish:${actor}` },
          );
          appliedPolicyIds.push(spec.policyId);
        }
      } catch (err) {
        // 回滚本次写入：撤销新策略 id，并恢复上一版的 active 策略（upsert 会清掉 revoked_at）。
        const previousIdSet = new Set(previousActivePolicies.map((policy) => policy.policyId));
        for (const id of appliedPolicyIds) {
          if (previousIdSet.has(id)) continue;
          try {
            await rbacStore.revokePolicy(id, { actor: `rule-publish-rollback:${actor}` });
          } catch {
            /* best effort */
          }
        }
        for (const old of previousActivePolicies) {
          try {
            await rbacStore.upsertPolicy(
              {
                id: old.policyId,
                principal: old.principal,
                resource: old.resource,
                actions: old.actions,
                effect: old.effect,
                mode: old.mode ?? "enforce",
                note: `由规则发布 ${relPath}（${publicationId}）回滚恢复`,
              },
              { actor: `rule-publish-rollback:${actor}` },
            );
          } catch {
            /* best effort */
          }
        }
        return res.status(502).json({
          error: `RBAC 策略同步失败：${err?.message || err}`,
          code: "RULE_RBAC_APPLY_FAILED",
        });
      }
      const newPolicyIdSet = new Set(appliedPolicyIds);
      for (const old of previousActivePolicies) {
        if (newPolicyIdSet.has(old.policyId)) continue;
        try {
          await rbacStore.revokePolicy(old.policyId, { actor: `rule-publish:${actor}` });
        } catch {
          /* 旧策略撤销失败不阻断新发布，历史中仍可查 */
        }
      }
      const now = new Date().toISOString();
      const contentHash = hashRuleContent(content);
      const history = Array.isArray(previous?.history) ? [...previous.history] : [];
      if (previous?.status === "active") {
        history.push({
          action: "superseded",
          at: now,
          actor,
          contentHash: previous.contentHash ?? null,
          occurrenceId: previous.occurrenceId ?? null,
          policyIds: previousActivePolicies.map((policy) => policy.policyId),
        });
      }
      history.push({
        action: "publish",
        at: now,
        actor,
        contentHash,
        occurrenceId,
        policyIds: appliedPolicyIds,
      });
      const entry = {
        publicationId,
        key,
        cwd,
        path: relPath,
        title: target.outcome.title,
        status: "active",
        content,
        contentHash,
        publishedAt: now,
        publishedBy: actor,
        revokedAt: null,
        revokedBy: null,
        occurrenceId,
        sessionId,
        turnId: target.occurrence.turnId,
        review: {
          occurrenceId,
          decision: review.decision,
          actor: review.actor ?? null,
          at: review.at ?? null,
          ...(review.note ? { note: review.note } : {}),
        },
        rbacPolicies: policySpecs.map((spec) => ({
          directiveId: spec.id,
          policyId: spec.policyId,
          principal: spec.principal,
          resource: spec.resource,
          actions: spec.actions,
          effect: spec.effect,
          mode: spec.mode,
        })),
        history,
      };
      data.rules[key] = entry;
      persistRulePublications(data);
      res.json({
        ok: true,
        publication: summarizePublication(entry),
        activeRuleCount: activePublicationsFor(data, cwd).length,
      });
    }),
  );

  // ── POST /outcomes/rule-revoke — 停用已发布规则并撤销随附 RBAC 策略 ──────────
  router.post(
    "/outcomes/rule-revoke",
    asyncHandler(async (req, res) => {
      const sessionId = typeof req.body?.sessionId === "string" ? req.body.sessionId.trim() : "";
      const relPath = normalizeWorkspaceRelPath(req.body?.path ?? "");
      if (!sessionId || !relPath) {
        return res.status(400).json({ error: "sessionId 和 path 必填", code: "REVOKE_TARGET_REQUIRED" });
      }
      const record = snapshotRecord(sessionId);
      if (!record) return res.status(404).json({ error: "session not found", code: "NO_SESSION" });
      const cwd = resolveWorkspacePath(record.cwd || defaultCwd, { base: defaultCwd });
      const key = rulePublicationKey(cwd, relPath);
      const data = loadRulePublications();
      const pub = data.rules[key];
      if (!pub) {
        return res.status(404).json({ error: `未找到已发布规则：${relPath}`, code: "RULE_PUBLICATION_NOT_FOUND" });
      }
      if (pub.status !== "active") {
        return res.status(409).json({ error: `该规则当前不是生效中发布（status=${pub.status}）`, code: "RULE_NOT_PUBLISHED" });
      }
      const policies = Array.isArray(pub.rbacPolicies) ? pub.rbacPolicies : [];
      if (policies.length > 0 && (!rbacStore || typeof rbacStore.revokePolicy !== "function")) {
        return res.status(503).json({
          error: "RBAC 存储不可用，无法撤销该规则对应的 RBAC 策略",
          code: "RBAC_STORE_UNAVAILABLE",
        });
      }
      const actor = String(req.acpChatUser?.email || "local");
      const revokedPolicyIds = [];
      for (const policy of policies) {
        try {
          await rbacStore.revokePolicy(policy.policyId, { actor: `rule-revoke:${actor}` });
          revokedPolicyIds.push(policy.policyId);
        } catch (err) {
          return res.status(502).json({
            error: `RBAC 策略撤销失败：${err?.message || err}`,
            code: "RULE_RBAC_REVOKE_FAILED",
            revokedPolicyIds,
          });
        }
      }
      const now = new Date().toISOString();
      pub.status = "revoked";
      pub.revokedAt = now;
      pub.revokedBy = actor;
      pub.history = [
        ...(Array.isArray(pub.history) ? pub.history : []),
        { action: "revoke", at: now, actor, policyIds: revokedPolicyIds },
      ];
      data.rules[key] = pub;
      persistRulePublications(data);
      res.json({
        ok: true,
        publication: summarizePublication(pub),
        revokedPolicyIds,
        activeRuleCount: activePublicationsFor(data, cwd).length,
      });
    }),
  );

  // ── GET /sessions ─────────────────────────────────────────────────────────
  router.get(
    "/sessions",
    asyncHandler(async (_req, res) => {
      const sessions = listRecords().map(summaryOf);
      res.json({ sessions });
    }),
  );

  // ── POST /sessions ────────────────────────────────────────────────────────
  router.post(
    "/sessions",
    asyncHandler(async (req, res) => {
      const body = req.body ?? {};
      const harness = normalizeHarnessId(body.harness);
      const installed = new Set(availableHarnesses() ?? []);
      if (!harness || !installed.has(harness)) {
        return res.status(400).json({
          error: `harness 未安装或不在 ACP catalog 中：${harness || "(empty)"}`,
          code: "HARNESS_NOT_INSTALLED",
          installed: [...installed],
        });
      }
      const cwd = resolveWorkspacePath(body.cwd, { base: defaultCwd });
      let isDir = false;
      try {
        isDir = fs.statSync(cwd).isDirectory();
      } catch {
        isDir = false;
      }
      if (!isDir) {
        return res.status(400).json({ error: `工作目录不存在：${cwd}`, code: "CWD_NOT_FOUND" });
      }
      const model = typeof body.model === "string" && body.model.trim() ? body.model.trim() : null;
      const record = emptySessionRecord({ id: newId("acp"), harness, cwd, model });
      writeRecord(storeDir, record);
      const session = getLiveSession(record);
      res.status(201).json(session.summary());
    }),
  );

  // ── GET /sessions/:id ─────────────────────────────────────────────────────
  router.get(
    "/sessions/:id",
    asyncHandler(async (req, res) => {
      const session = live.get(req.params.id);
      if (session) return res.json(session.snapshot());
      const record = loadRecord(req.params.id);
      if (!record) return res.status(404).json({ error: "session not found", code: "NO_SESSION" });
      const last = record.turns[record.turns.length - 1];
      res.json({
        id: record.id,
        harness: record.harness,
        cwd: record.cwd,
        model: record.model ?? null,
        title: record.title,
        createdAt: record.createdAt,
        updatedAt: record.updatedAt,
        turnCount: record.turns.length,
        running: false,
        lastStatus: last?.status ?? null,
        availableCommands: Array.isArray(record.availableCommands) ? record.availableCommands : [],
        capabilities: record.capabilities ?? null,
        contextUsage: record.contextUsage ?? null,
        pendingPermissions: [],
        turns: record.turns.map((turn) => publicTurn(turn, record.id)),
      });
    }),
  );

  // ── PATCH /sessions/:id — rename ──────────────────────────────────────────
  router.patch(
    "/sessions/:id",
    asyncHandler(async (req, res) => {
      const id = req.params.id;
      if (!/^[A-Za-z0-9._-]+$/.test(String(id ?? ""))) {
        return res.status(400).json({ error: "invalid session id", code: "BAD_SESSION_ID" });
      }
      const title = typeof req.body?.title === "string" ? req.body.title.trim() : "";
      if (!title) return res.status(400).json({ error: "title is required", code: "TITLE_REQUIRED" });
      if (title.length > 120) return res.status(400).json({ error: "title is too long", code: "TITLE_TOO_LONG" });
      const session = live.get(id);
      if (session) {
        session.record.title = title;
        session.record.updatedAt = nowIso();
        session.persist();
        return res.json(session.summary());
      }
      const record = loadRecord(id);
      if (!record) return res.status(404).json({ error: "session not found", code: "NO_SESSION" });
      record.title = title;
      record.updatedAt = nowIso();
      writeRecord(storeDir, record);
      res.json(summaryOf(record));
    }),
  );

  // ── POST /sessions/:id/permissions/:permissionId — approve/deny a tool ───
  router.post(
    "/sessions/:id/permissions/:permissionId",
    asyncHandler(async (req, res) => {
      const session = live.get(req.params.id);
      if (!session) return res.status(404).json({ error: "session not active", code: "NO_SESSION" });
      const cancel = req.body?.cancel === true;
      const optionId = typeof req.body?.optionId === "string" ? req.body.optionId : "";
      try {
        const resolved = session.resolvePermission(req.params.permissionId, { optionId, cancel });
        if (!resolved) return res.status(404).json({ error: "permission request not found", code: "PERMISSION_NOT_FOUND" });
        res.json(resolved);
      } catch (err) {
        res.status(Number(err?.status) || 400).json({ error: err?.message ?? "invalid permission option", code: err?.code ?? "BAD_OPTION" });
      }
    }),
  );

  // ── POST /sessions/:id/warm — start ACP so `/` commands are available ────
  router.post(
    "/sessions/:id/warm",
    asyncHandler(async (req, res) => {
      if (!/^[A-Za-z0-9._-]+$/.test(String(req.params.id ?? ""))) {
        return res.status(400).json({ error: "invalid session id", code: "BAD_SESSION_ID" });
      }
      let session = live.get(req.params.id);
      if (!session) {
        const record = loadRecord(req.params.id);
        if (!record) return res.status(404).json({ error: "session not found", code: "NO_SESSION" });
        if (Array.isArray(record.availableCommands) && record.availableCommands.length > 0) {
          return res.json({ id: record.id, availableCommands: record.availableCommands });
        }
        session = getLiveSession(record);
      }
      const availableCommands = await session.warmCommands();
      res.json({ id: req.params.id, availableCommands });
    }),
  );

  // ── POST /sessions/:id/uploads — stage a file for the next turn ───────────
  router.post(
    "/sessions/:id/uploads",
    upload.single("file"),
    asyncHandler(async (req, res) => {
      if (!/^[A-Za-z0-9._-]+$/.test(String(req.params.id ?? ""))) {
        return res.status(400).json({ error: "invalid session id", code: "BAD_SESSION_ID" });
      }
      let session = live.get(req.params.id);
      if (!session) {
        const record = loadRecord(req.params.id);
        if (!record) return res.status(404).json({ error: "session not found", code: "NO_SESSION" });
        session = getLiveSession(record);
      }
      const record = session.record;
      if (!req.file || !req.file.buffer) {
        return res.status(400).json({ error: "file is required", code: "FILE_REQUIRED" });
      }
      const uploadId = newId("upl");
      const name = sanitizeUploadName(req.file.originalname);
      // ACP agents (doubao included) reject file resources outside the session
      // cwd, so staged uploads live in an ignored hidden dir inside the workspace
      // and are removed when the session is deleted.
      const workspaceRoot = resolveWorkspacePath(record.cwd);
      if (!workspaceRoot || !fs.existsSync(workspaceRoot)) {
        return res.status(409).json({ error: "session workspace is unavailable", code: "CWD_NOT_FOUND" });
      }
      const dir = path.join(workspaceRoot, ".facet", "uploads", record.id, uploadId);
      fs.mkdirSync(dir, { recursive: true });
      const absPath = path.join(dir, name);
      fs.writeFileSync(absPath, req.file.buffer);
      const mimeType = req.file.mimetype || guessMimeType(name);
      const meta = {
        id: uploadId,
        name,
        mimeType,
        size: req.file.size ?? req.file.buffer.length,
        kind: uploadKind(mimeType, name),
        path: absPath,
        createdAt: nowIso(),
      };
      if (meta.kind === "audio") {
        const transcript = await transcribeUpload(req, absPath, name, meta.mimeType);
        if (transcript) meta.transcript = transcript;
      }
      record.uploads = Array.isArray(record.uploads) ? [...record.uploads, meta] : [meta];
      session.persist();
      res.status(201).json({
        id: meta.id,
        name: meta.name,
        mimeType: meta.mimeType,
        size: meta.size,
        kind: meta.kind,
        url: `/api/acp-chat/sessions/${encodeURIComponent(record.id)}/uploads/${encodeURIComponent(meta.id)}/content`,
        transcript: meta.transcript ?? null,
      });
    }),
  );

  // ── GET /sessions/:id/uploads/:uploadId/content — serve staged uploads ───
  router.get(
    "/sessions/:id/uploads/:uploadId/content",
    asyncHandler(async (req, res) => {
      const id = req.params.id;
      const uploadId = req.params.uploadId;
      if (!/^[A-Za-z0-9._-]+$/.test(String(id ?? "")) || !/^[A-Za-z0-9._-]+$/.test(String(uploadId ?? ""))) {
        return res.status(400).json({ error: "invalid id", code: "BAD_ID" });
      }
      const liveSession = live.get(id);
      const record = liveSession ? liveSession.record : loadRecord(id);
      if (!record) return res.status(404).json({ error: "session not found", code: "NO_SESSION" });
      const meta = (record.uploads ?? []).find((entry) => entry?.id === uploadId);
      if (!meta?.path) return res.status(404).json({ error: "upload not found", code: "NO_UPLOAD" });
      if (!fs.existsSync(meta.path)) return res.status(404).json({ error: "file missing", code: "FILE_MISSING" });
      res.setHeader("Content-Type", meta.mimeType || guessMimeType(meta.name) || "application/octet-stream");
      res.setHeader("Cache-Control", "private, max-age=3600");
      fs.createReadStream(meta.path).on("error", () => res.end()).pipe(res);
    }),
  );


  // ── Workspace panel: file tree / file read+write / raw image ──────────────
  router.get(
    "/workspace/tree",
    asyncHandler(async (req, res) => {
      const ws = resolveWorkspaceForCwd(req.query?.cwd, defaultCwd);
      if (ws.error) return res.status(ws.error.status).json({ error: ws.error.error, code: ws.error.code });
      const tree = listWorkspaceTree(ws.cwd, typeof req.query?.path === "string" ? req.query.path : "");
      if (tree.error) return res.status(tree.error.status).json({ error: tree.error.error, code: tree.error.code });
      res.json(tree);
    }),
  );

  router.get(
    "/workspace/file",
    asyncHandler(async (req, res) => {
      const ws = resolveWorkspaceForCwd(req.query?.cwd, defaultCwd);
      if (ws.error) return res.status(ws.error.status).json({ error: ws.error.error, code: ws.error.code });
      const info = readWorkspaceFileInfo(ws.cwd, req.query?.path);
      if (info.error) return res.status(info.error.status).json({ error: info.error.error, code: info.error.code });
      res.json(info);
    }),
  );

  router.put(
    "/workspace/file",
    asyncHandler(async (req, res) => {
      const ws = resolveWorkspaceForCwd(req.body?.cwd, defaultCwd);
      if (ws.error) return res.status(ws.error.status).json({ error: ws.error.error, code: ws.error.code });
      const rel = normalizeWorkspaceRelPath(req.body?.path);
      if (!rel) return res.status(400).json({ error: "无效的文件路径", code: "PATH_INVALID" });
      if (typeof req.body?.text !== "string") {
        return res.status(400).json({ error: "text is required", code: "TEXT_REQUIRED" });
      }
      const text = req.body.text;
      const bytes = Buffer.byteLength(text, "utf8");
      if (bytes > MAX_WORKSPACE_FILE_BYTES) {
        return res.status(413).json({ error: "文件内容过大，无法保存", code: "FILE_TOO_LARGE" });
      }
      const abs = resolveInsideWorkspace(rel, ws.cwd);
      if (!abs) return res.status(403).json({ error: "路径不在工作区内", code: "PATH_OUTSIDE_WORKSPACE" });
      let stat;
      try {
        stat = fs.statSync(abs);
      } catch {
        return res.status(404).json({ error: "文件不存在", code: "FILE_NOT_FOUND" });
      }
      if (!stat.isFile()) return res.status(400).json({ error: "不是文件", code: "NOT_FILE" });
      const baseMtimeMs = req.body?.baseMtimeMs;
      if (baseMtimeMs !== undefined && baseMtimeMs !== null) {
        const expected = Number(baseMtimeMs);
        if (!Number.isFinite(expected) || Math.abs(stat.mtimeMs - expected) > 1) {
          return res.status(409).json({
            error: "文件已被其他操作修改，请先重新加载",
            code: "FILE_CHANGED",
            mtimeMs: stat.mtimeMs,
            size: stat.size,
          });
        }
      }
      try {
        fs.writeFileSync(abs, text, "utf8");
      } catch (err) {
        return res.status(500).json({ error: `保存失败：${err?.message || err}`, code: "WRITE_FAILED" });
      }
      const after = fs.statSync(abs);
      res.json({ path: rel, size: after.size, mtimeMs: after.mtimeMs });
    }),
  );

  router.post(
    "/workspace/entry",
    asyncHandler(async (req, res) => {
      const ws = resolveWorkspaceForCwd(req.body?.cwd, defaultCwd);
      if (ws.error) return res.status(ws.error.status).json({ error: ws.error.error, code: ws.error.code });
      const kind = req.body?.kind === "dir" ? "dir" : req.body?.kind === "file" ? "file" : null;
      if (!kind) return res.status(400).json({ error: "无效的条目类型", code: "KIND_INVALID" });
      const created = createWorkspaceEntry(ws.cwd, req.body?.path, kind, req.body?.content ?? "");
      if (created.error) return res.status(created.error.status).json({ error: created.error.error, code: created.error.code });
      res.status(201).json(created);
    }),
  );

  router.post(
    "/workspace/entry/rename",
    asyncHandler(async (req, res) => {
      const ws = resolveWorkspaceForCwd(req.body?.cwd, defaultCwd);
      if (ws.error) return res.status(ws.error.status).json({ error: ws.error.error, code: ws.error.code });
      const renamed = renameWorkspaceEntry(ws.cwd, req.body?.from, req.body?.to);
      if (renamed.error) return res.status(renamed.error.status).json({ error: renamed.error.error, code: renamed.error.code });
      res.json(renamed);
    }),
  );

  router.post(
    "/workspace/entry/delete",
    asyncHandler(async (req, res) => {
      const ws = resolveWorkspaceForCwd(req.body?.cwd, defaultCwd);
      if (ws.error) return res.status(ws.error.status).json({ error: ws.error.error, code: ws.error.code });
      const deleted = deleteWorkspaceEntry(ws.cwd, req.body?.path);
      if (deleted.error) return res.status(deleted.error.status).json({ error: deleted.error.error, code: deleted.error.code });
      res.json(deleted);
    }),
  );

  router.get(
    "/workspace/raw",
    asyncHandler(async (req, res) => {
      const ws = resolveWorkspaceForCwd(req.query?.cwd, defaultCwd);
      if (ws.error) return res.status(ws.error.status).json({ error: ws.error.error, code: ws.error.code });
      const rel = normalizeWorkspaceRelPath(req.query?.path);
      if (!rel) return res.status(400).json({ error: "无效的文件路径", code: "PATH_INVALID" });
      const abs = resolveInsideWorkspace(rel, ws.cwd);
      if (!abs) return res.status(403).json({ error: "路径不在工作区内", code: "PATH_OUTSIDE_WORKSPACE" });
      let stat;
      try {
        stat = fs.statSync(abs);
      } catch {
        return res.status(404).json({ error: "文件不存在", code: "FILE_NOT_FOUND" });
      }
      if (!stat.isFile()) return res.status(400).json({ error: "不是文件", code: "NOT_FILE" });
      const mime = guessMimeType(path.basename(rel));
      if (!mime.startsWith("image/") || mime === "image/svg+xml") {
        return res.status(400).json({ error: "仅支持位图预览", code: "UNSUPPORTED_PREVIEW" });
      }
      res.setHeader("Content-Type", mime);
      res.setHeader("Content-Length", String(stat.size));
      res.setHeader("Content-Security-Policy", "default-src 'none'; sandbox");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, max-age=60");
      fs.createReadStream(abs)
        .on("error", () => res.end())
        .pipe(res);
    }),
  );

  // ── Workspace panel: Git status / diff / stage / commit ────────────────────
  router.get(
    "/workspace/git",
    asyncHandler(async (req, res) => {
      const ws = resolveWorkspaceForCwd(req.query?.cwd, defaultCwd);
      if (ws.error) return res.status(ws.error.status).json({ error: ws.error.error, code: ws.error.code });
      const status = await gitStatusFor(ws.cwd);
      if (status.error) return res.status(status.error.status).json({ error: status.error.error, code: status.error.code });
      res.json({ cwd: ws.cwd, ...status });
    }),
  );

  router.get(
    "/workspace/git/branches",
    asyncHandler(async (req, res) => {
      const ws = resolveWorkspaceForCwd(req.query?.cwd, defaultCwd);
      if (ws.error) return res.status(ws.error.status).json({ error: ws.error.error, code: ws.error.code });
      const branches = await gitBranchesFor(ws.cwd);
      if (branches.error) return res.status(branches.error.status).json({ error: branches.error.error, code: branches.error.code });
      res.json({ cwd: ws.cwd, ...branches });
    }),
  );

  router.post(
    "/workspace/git/checkout",
    asyncHandler(async (req, res) => {
      const ws = resolveWorkspaceForCwd(req.body?.cwd, defaultCwd);
      if (ws.error) return res.status(ws.error.status).json({ error: ws.error.error, code: ws.error.code });
      const checkout = await gitCheckoutFor(ws.cwd, req.body?.branch, Boolean(req.body?.create));
      if (checkout.error) {
        return res.status(checkout.error.status).json({ error: checkout.error.error, code: checkout.error.code });
      }
      res.json(checkout);
    }),
  );

  router.get(
    "/workspace/git/log",
    asyncHandler(async (req, res) => {
      const ws = resolveWorkspaceForCwd(req.query?.cwd, defaultCwd);
      if (ws.error) return res.status(ws.error.status).json({ error: ws.error.error, code: ws.error.code });
      const log = await gitLogFor(ws.cwd, req.query?.limit);
      if (log.error) return res.status(log.error.status).json({ error: log.error.error, code: log.error.code });
      res.json({ cwd: ws.cwd, ...log });
    }),
  );

  router.get(
    "/workspace/git/show",
    asyncHandler(async (req, res) => {
      const ws = resolveWorkspaceForCwd(req.query?.cwd, defaultCwd);
      if (ws.error) return res.status(ws.error.status).json({ error: ws.error.error, code: ws.error.code });
      const detail = await gitShowFor(ws.cwd, req.query?.hash);
      if (detail.error) return res.status(detail.error.status).json({ error: detail.error.error, code: detail.error.code });
      res.json({ cwd: ws.cwd, ...detail });
    }),
  );

  router.get(
    "/workspace/git/diff",
    asyncHandler(async (req, res) => {
      const ws = resolveWorkspaceForCwd(req.query?.cwd, defaultCwd);
      if (ws.error) return res.status(ws.error.status).json({ error: ws.error.error, code: ws.error.code });
      const diff = await gitDiffFor(ws.cwd, req.query?.path);
      if (diff.error) return res.status(diff.error.status).json({ error: diff.error.error, code: diff.error.code });
      res.json(diff);
    }),
  );

  router.post(
    "/workspace/git/stage",
    asyncHandler(async (req, res) => {
      const ws = resolveWorkspaceForCwd(req.body?.cwd, defaultCwd);
      if (ws.error) return res.status(ws.error.status).json({ error: ws.error.error, code: ws.error.code });
      const paths = normalizeGitRelPaths(req.body?.paths);
      if (!paths) return res.status(400).json({ error: "无效的文件列表", code: "PATHS_INVALID" });
      const action = req.body?.action === "unstage" ? "unstage" : "stage";
      const resolved = await gitRepoRoot(ws.cwd);
      if (resolved.error) return res.status(resolved.error.status).json({ error: resolved.error.error, code: resolved.error.code });
      if (resolved.notRepo) return res.status(400).json({ error: "当前目录不是 Git 仓库", code: "NOT_GIT_REPO" });
      const { repoRoot } = resolved;
      let result;
      if (action === "stage") {
        result = await runGit(repoRoot, ["add", "--", ...paths]);
      } else {
        result = await runGit(repoRoot, ["reset", "-q", "HEAD", "--", ...paths]);
        if (result.code !== 0) {
          // Unborn HEAD: fall back to removing the paths from the index.
          result = await runGit(repoRoot, ["rm", "-q", "--cached", "-r", "--ignore-unmatch", "--", ...paths]);
        }
      }
      if (result.code !== 0) {
        return res.status(400).json({ error: result.stderr.trim() || result.stdout.trim() || "git 操作失败", code: "GIT_FAILED" });
      }
      const status = await gitStatusFor(ws.cwd);
      res.json({ ok: true, action, paths, status });
    }),
  );

  router.post(
    "/workspace/git/commit",
    asyncHandler(async (req, res) => {
      const ws = resolveWorkspaceForCwd(req.body?.cwd, defaultCwd);
      if (ws.error) return res.status(ws.error.status).json({ error: ws.error.error, code: ws.error.code });
      const message = typeof req.body?.message === "string" ? req.body.message.trim() : "";
      if (!message) return res.status(400).json({ error: "请填写提交信息", code: "MESSAGE_REQUIRED" });
      if (message.length > 5000) return res.status(400).json({ error: "提交信息过长", code: "MESSAGE_TOO_LONG" });
      const resolved = await gitRepoRoot(ws.cwd);
      if (resolved.error) return res.status(resolved.error.status).json({ error: resolved.error.error, code: resolved.error.code });
      if (resolved.notRepo) return res.status(400).json({ error: "当前目录不是 Git 仓库", code: "NOT_GIT_REPO" });
      const { repoRoot } = resolved;
      const result = await runGit(repoRoot, ["commit", "-m", message]);
      if (result.code !== 0) {
        return res.status(400).json({
          error: result.stderr.trim() || result.stdout.trim() || "git commit 失败",
          code: "COMMIT_FAILED",
          stdout: result.stdout,
        });
      }
      const head = await runGit(repoRoot, ["log", "-1", "--format=%h%x00%s%x00%an%x00%cI"]);
      const [hash, subject, author, date] = head.stdout.trim().split("\x00");
      const status = await gitStatusFor(ws.cwd);
      res.json({ ok: true, commit: { hash, subject, author, date }, status });
    }),
  );

  // ── Workspace panel: streaming command terminal ─────────────────────────────
  router.post(
    "/workspace/exec",
    asyncHandler(async (req, res) => {
      const ws = resolveWorkspaceForCwd(req.body?.cwd, defaultCwd);
      if (ws.error) return res.status(ws.error.status).json({ error: ws.error.error, code: ws.error.code });
      const command = typeof req.body?.command === "string" ? req.body.command.trim() : "";
      if (!command) return res.status(400).json({ error: "请输入命令", code: "COMMAND_REQUIRED" });
      if (command.length > 8000) return res.status(400).json({ error: "命令过长", code: "COMMAND_TOO_LONG" });

      const runId = newId("exec");
      const shell = process.platform === "win32" ? process.env.ComSpec || "cmd.exe" : process.env.SHELL || "/bin/sh";
      const args = process.platform === "win32" ? ["/d", "/s", "/c", command] : ["-lc", command];

      res.status(200);
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();
      res.setTimeout?.(0);

      let closed = false;
      let settled = false;
      const send = (event, data) => {
        if (closed || res.writableEnded || res.destroyed) return;
        try {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        } catch {
          closed = true;
        }
      };

      let child;
      try {
        child = spawn(shell, args, {
          cwd: ws.cwd,
          env: {
            ...process.env,
            TERM: "dumb",
            NO_COLOR: "1",
            FORCE_COLOR: "0",
            GIT_TERMINAL_PROMPT: "0",
            PAGER: "cat",
            LANG: process.env.LANG || "en_US.UTF-8",
          },
          stdio: ["ignore", "pipe", "pipe"],
          detached: process.platform !== "win32",
        });
      } catch (err) {
        send("error", { runId, message: `无法启动终端：${err?.message || err}` });
        if (!res.writableEnded) res.end();
        return;
      }

      registerChildProcess(child, { group: process.platform !== "win32" });
      execRuns.set(runId, child);
      const startedAt = Date.now();
      let outputChars = 0;
      let truncated = false;
      let timedOut = false;

      const pushOutput = (event, chunk) => {
        if (closed || settled || truncated) return;
        const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk ?? "");
        if (!text) return;
        const remaining = EXEC_OUTPUT_LIMIT - outputChars;
        if (text.length > remaining) {
          if (remaining > 0) send(event, { runId, text: text.slice(0, remaining) });
          outputChars = EXEC_OUTPUT_LIMIT;
          truncated = true;
          send("stderr", { runId, text: "\n…输出超过上限，后续内容已截断…\n" });
          return;
        }
        outputChars += text.length;
        send(event, { runId, text });
      };

      send("start", { runId, cwd: ws.cwd, command, startedAt, shell });
      child.stdout?.on("data", (chunk) => pushOutput("stdout", chunk));
      child.stderr?.on("data", (chunk) => pushOutput("stderr", chunk));

      const finish = (payload) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        execRuns.delete(runId);
        send("exit", { runId, durationMs: Date.now() - startedAt, truncated, timedOut, ...payload });
        if (!res.writableEnded) {
          try {
            res.end();
          } catch {
            /* already closed */
          }
        }
      };

      const timer = setTimeout(() => {
        timedOut = true;
        send("stderr", { runId, text: "\n…执行超过 10 分钟，已终止…\n" });
        killProcessGroup(child, "SIGTERM");
        const killTimer = setTimeout(() => killProcessGroup(child, "SIGKILL"), 2_000);
        killTimer.unref?.();
      }, EXEC_TIMEOUT_MS);
      timer.unref?.();

      child.once("error", (err) => {
        finish({ exitCode: null, signal: null, error: err?.message || String(err) });
      });
      child.once("close", (code, signal) => {
        finish({ exitCode: code, signal: signal ?? null });
      });
      res.on("close", () => {
        closed = true;
        if (!settled) {
          killProcessGroup(child, "SIGTERM");
          const killTimer = setTimeout(() => killProcessGroup(child, "SIGKILL"), 1_500);
          killTimer.unref?.();
        }
      });
    }),
  );

  router.post(
    "/workspace/exec/:runId/cancel",
    asyncHandler(async (req, res) => {
      const child = execRuns.get(req.params.runId);
      if (!child) return res.json({ runId: req.params.runId, cancelled: false });
      killProcessGroup(child, "SIGTERM");
      const killTimer = setTimeout(() => killProcessGroup(child, "SIGKILL"), 1_500);
      killTimer.unref?.();
      res.json({ runId: req.params.runId, cancelled: true });
    }),
  );

  // ── Workspace panel: real PTY terminal (xterm.js) ──────────────────────────
  router.post(
    "/workspace/pty",
    asyncHandler(async (req, res) => {
      const ws = resolveWorkspaceForCwd(req.body?.cwd, defaultCwd);
      if (ws.error) return res.status(ws.error.status).json({ error: ws.error.error, code: ws.error.code });
      const pty = loadNodePty();
      if (!pty) {
        return res.status(500).json({
          error: `PTY 不可用：${nodePtyLoadError?.message || nodePtyLoadError || "node-pty 未安装"}`,
          code: "PTY_UNAVAILABLE",
        });
      }
      const { cols, rows } = clampPtySize(req.body?.cols, req.body?.rows);
      const { shell, args } = ptyShellSpec();
      const runId = newId("pty");
      const env = {};
      for (const [key, value] of Object.entries(process.env)) {
        if (typeof value === "string") env[key] = value;
      }
      env.TERM = "xterm-256color";
      env.COLORTERM = env.COLORTERM || "truecolor";
      env.LANG = env.LANG || "en_US.UTF-8";
      env.GIT_TERMINAL_PROMPT = env.GIT_TERMINAL_PROMPT || "0";
      env.PAGER = env.PAGER || "cat";

      let proc;
      try {
        proc = pty.spawn(shell, args, {
          name: "xterm-256color",
          cols,
          rows,
          cwd: ws.cwd,
          env,
        });
      } catch (err) {
        return res.status(500).json({ error: `无法启动终端：${err?.message || err}`, code: "PTY_SPAWN_FAILED" });
      }

      res.status(200);
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();
      res.setTimeout?.(0);

      let closed = false;
      let settled = false;
      const send = (event, data) => {
        if (closed || res.writableEnded || res.destroyed) return;
        try {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        } catch {
          closed = true;
        }
      };

      const startedAt = Date.now();
      const run = {
        runId,
        pty: proc,
        cwd: ws.cwd,
        cols,
        rows,
        startedAt,
        kill: () => {
          try {
            proc.kill("SIGTERM");
          } catch {
            /* already gone */
          }
        },
      };
      ptyRuns.set(runId, run);
      registerChildProcess({ pid: proc.pid, kill: () => run.kill() }, { group: false });

      const heartbeat = setInterval(() => {
        if (closed || settled || res.writableEnded || res.destroyed) return;
        try {
          res.write(": ping\n\n");
        } catch {
          /* stream closed */
        }
      }, PTY_HEARTBEAT_MS);
      heartbeat.unref?.();

      const finish = (payload) => {
        if (settled) return;
        settled = true;
        clearInterval(heartbeat);
        ptyRuns.delete(runId);
        unregisterChildProcess(proc.pid);
        send("exit", { runId, durationMs: Date.now() - startedAt, ...payload });
        closed = true;
        if (!res.writableEnded) {
          try {
            res.end();
          } catch {
            /* already closed */
          }
        }
      };

      send("start", { runId, cwd: ws.cwd, shell, pid: proc.pid, startedAt, cols, rows });
      proc.onData((data) => {
        if (!settled) send("data", { runId, data });
      });
      proc.onExit(({ exitCode, signal }) => {
        finish({ exitCode: typeof exitCode === "number" ? exitCode : null, signal: signal ?? null });
      });

      res.on("close", () => {
        closed = true;
        clearInterval(heartbeat);
        if (!settled) {
          ptyRuns.delete(runId);
          unregisterChildProcess(proc.pid);
          run.kill();
          const killTimer = setTimeout(() => {
            try {
              proc.kill("SIGKILL");
            } catch {
              /* already gone */
            }
          }, 1_500);
          killTimer.unref?.();
        }
      });
    }),
  );

  router.post(
    "/workspace/pty/:runId/input",
    asyncHandler(async (req, res) => {
      const run = ptyRuns.get(req.params.runId);
      if (!run) return res.status(404).json({ error: "终端会话不存在或已结束", code: "PTY_NOT_FOUND" });
      const data = req.body?.data;
      if (typeof data !== "string") return res.status(400).json({ error: "data is required", code: "DATA_REQUIRED" });
      if (Buffer.byteLength(data, "utf8") > MAX_PTY_INPUT_BYTES) {
        return res.status(413).json({ error: "输入内容过长", code: "INPUT_TOO_LARGE" });
      }
      try {
        run.pty.write(data);
      } catch (err) {
        return res.status(409).json({ error: `写入终端失败：${err?.message || err}`, code: "PTY_WRITE_FAILED" });
      }
      res.json({ ok: true, runId: run.runId });
    }),
  );

  router.post(
    "/workspace/pty/:runId/resize",
    asyncHandler(async (req, res) => {
      const run = ptyRuns.get(req.params.runId);
      if (!run) return res.status(404).json({ error: "终端会话不存在或已结束", code: "PTY_NOT_FOUND" });
      const { cols, rows } = clampPtySize(req.body?.cols, req.body?.rows);
      try {
        run.pty.resize(cols, rows);
        run.cols = cols;
        run.rows = rows;
      } catch (err) {
        return res.status(409).json({ error: `调整终端尺寸失败：${err?.message || err}`, code: "PTY_RESIZE_FAILED" });
      }
      res.json({ ok: true, runId: run.runId, cols, rows });
    }),
  );

  router.post(
    "/workspace/pty/:runId/cancel",
    asyncHandler(async (req, res) => {
      const run = ptyRuns.get(req.params.runId);
      if (!run) return res.json({ runId: req.params.runId, cancelled: false });
      run.kill();
      const runId = run.runId;
      const killTimer = setTimeout(() => {
        const still = ptyRuns.get(runId);
        if (!still) return;
        try {
          still.pty.kill("SIGKILL");
        } catch {
          /* already gone */
        }
      }, 1_500);
      killTimer.unref?.();
      res.json({ runId, cancelled: true });
    }),
  );

  // ── GET /sessions/:id/files — `@` mention candidates in the workspace ─────
  router.get(
    "/sessions/:id/files",
    asyncHandler(async (req, res) => {
      const liveSession = live.get(req.params.id);
      const record = liveSession ? liveSession.record : loadRecord(req.params.id);
      if (!record) return res.status(404).json({ error: "session not found", code: "NO_SESSION" });
      const query = typeof req.query?.q === "string" ? req.query.q : "";
      res.json({ files: listWorkspaceFiles(record.cwd, query) });
    }),
  );

  // ── POST /sessions/:id/turn — SSE ─────────────────────────────────────────
  router.post(
    "/sessions/:id/turn",
    asyncHandler(async (req, res) => {
      const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
      const attachmentIds = Array.isArray(req.body?.attachments)
        ? req.body.attachments.filter((id) => typeof id === "string")
        : [];
      if (!text && attachmentIds.length === 0) {
        return res.status(400).json({ error: "text is required", code: "EMPTY_TEXT" });
      }
      let session = live.get(req.params.id);
      if (!session) {
        const record = loadRecord(req.params.id);
        if (!record) return res.status(404).json({ error: "session not found", code: "NO_SESSION" });
        session = getLiveSession(record);
      }
      if (session.busy) return res.status(409).json({ error: "session is busy", code: "BUSY" });

      res.status(200);
      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache, no-transform");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      res.flushHeaders?.();
      res.setTimeout?.(0);
      let closed = false;
      const send = (event, data) => {
        if (closed || res.writableEnded || res.destroyed) return;
        try {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        } catch {
          closed = true;
        }
      };
      const keepalive = setInterval(() => send("ping", { t: Date.now() }), 15_000);
      keepalive.unref?.();
      res.on("close", () => {
        closed = true;
        clearInterval(keepalive);
      });
      try {
        await session.runTurn({ text, attachments: attachmentIds }, send);
      } catch (err) {
        if (!res.headersSent) throw err;
        send("error", { message: truncate(err?.message || String(err), 1_000), code: err?.code ?? "TURN_FAILED" });
        send("done", { status: "error", error: truncate(err?.message || String(err), 1_000) });
      } finally {
        clearInterval(keepalive);
        if (!res.writableEnded) res.end();
      }
    }),
  );

  // ── POST /sessions/:id/cancel ─────────────────────────────────────────────
  router.post(
    "/sessions/:id/cancel",
    asyncHandler(async (req, res) => {
      const session = live.get(req.params.id);
      const cancelled = session ? await session.cancel() : false;
      res.json({ id: req.params.id, cancelled });
    }),
  );

  // ── DELETE /sessions/:id ──────────────────────────────────────────────────
  router.delete(
    "/sessions/:id",
    asyncHandler(async (req, res) => {
      const id = req.params.id;
      if (!/^[A-Za-z0-9._-]+$/.test(String(id ?? ""))) {
        return res.status(400).json({ error: "invalid session id", code: "BAD_SESSION_ID" });
      }
      const session = live.get(id);
      const cwd = session?.record?.cwd ?? loadRecord(id)?.cwd ?? null;
      if (session) {
        await session.stop();
        live.delete(id);
      }
      const file = path.join(storeDir, `${id}.json`);
      try {
        if (fs.existsSync(file)) fs.unlinkSync(file);
      } catch {
        /* already gone */
      }
      try {
        fs.rmSync(path.join(storeDir, "uploads", id), { recursive: true, force: true });
        const workspaceRoot = cwd ? resolveWorkspacePath(cwd) : null;
        if (workspaceRoot) fs.rmSync(path.join(workspaceRoot, ".facet", "uploads", id), { recursive: true, force: true });
      } catch {
        /* already gone */
      }
      res.json({ id, deleted: true });
    }),
  );

  app.use("/api/acp-chat", router);

  app.use("/api/acp-chat", (err, _req, res, _next) => {
    if (res.headersSent) {
      try {
        res.end();
      } catch {
        /* already gone */
      }
      return;
    }
    const status = Number(err?.status) || (err?.code === "LIMIT_FILE_SIZE" ? 413 : 500);
    if (err?.code === "LIMIT_FILE_SIZE") {
      return res.status(413).json({ error: `文件太大（最大 ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)}MB）`, code: err.code });
    }
    res.status(status).json({
      error: status < 500 ? err?.message ?? "request failed" : "acp chat service unavailable",
      code: err?.code ?? "INTERNAL",
    });
  });

  return {
    size: () => live.size,
    snapshots: () => [...live.values()].map((session) => session.snapshot()),
    stopAll: async () => {
      for (const child of execRuns.values()) killProcessGroup(child, "SIGTERM");
      execRuns.clear();
      for (const run of ptyRuns.values()) {
        run.kill();
        try {
          run.pty.kill("SIGKILL");
        } catch {
          /* already gone */
        }
      }
      ptyRuns.clear();
      await Promise.allSettled([...live.values()].map((session) => session.stop()));
      live.clear();
    },
  };
}