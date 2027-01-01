// ── turn 边界 suspend（execution-plane-decoupling 6.2）────────────────────────
//
// 把「一轮结束就把 CPU/内存还回去、只留卷快照」接成真流程：
//   1) turn 结束 → 向沙箱要 workspace 导出（GET /workspace/export，session-runner）；
//   2) 用 workspace-cow 在本地做 COW：上一次快照落 base（只读）→ 本轮导出写 upper →
//      commit 成新 manifest（文件内容进对象存储，manifest 自身也是对象）；
//   3) supervisor.suspend(sessionId, { reason:"turn-end", workspaceManifest })：
//      租约进 parked、slot 还池、Pod 删掉、日志记 session.suspended（带 manifest digest）；
//   4) 下一轮回来：supervisor.admit 看到 parked 会 wake（重放日志→重新 claim→新 Pod），
//      再按 manifest 从对象存储把文件还原进新沙箱（POST /workspace/restore）。
//
// 旧层永远不被改写：COW 的 base 目录是 0444，commit 只读合并视图，新内容进入新 blob；
// manifest digest 不同则旧 manifest + 旧 blob 仍然可取。

import fs from "node:fs";
import path from "node:path";
import {
  createWorkspaceCow,
  materializeWorkspacePayload,
  readWorkspaceManifest,
} from "./workspace-cow.js";

export const TURN_BOUNDARY_SUSPEND_SCHEMA = "turn-boundary-suspend/1";

export class TurnSuspendError extends Error {
  constructor(code, message, detail = null) {
    super(message);
    this.name = "TurnSuspendError";
    this.code = code;
    this.detail = detail;
  }
}

function safeSeg(sessionId) {
  return String(sessionId).replace(/[^a-zA-Z0-9._-]+/g, "_").slice(0, 80) || "session";
}

export function createTurnBoundarySuspend({ supervisor, k8s, store, rootDir, log = null } = {}) {
  if (!supervisor || typeof supervisor.suspend !== "function") throw new TurnSuspendError("NO_SUPERVISOR", "需要带 suspend() 的 supervisor");
  if (!k8s || typeof k8s.getJson !== "function" || typeof k8s.postJson !== "function") throw new TurnSuspendError("NO_K8S", "需要带 getJson/postJson 的 k8s 端口");
  if (!store || typeof store.put !== "function") throw new TurnSuspendError("NO_STORE", "需要对象存储");
  if (!rootDir) throw new TurnSuspendError("NO_ROOT", "需要本地 COW 临时目录 rootDir");

  const manifests = new Map();

  function manifestOf(sessionId) {
    if (manifests.has(sessionId)) return manifests.get(sessionId);
    const entries = supervisor.sessions?.get?.(sessionId)?.log?.entries ?? [];
    for (let i = entries.length - 1; i >= 0; i -= 1) {
      const e = entries[i];
      if (e.type === "session.suspended" && e.payload?.workspaceManifest) return e.payload.workspaceManifest;
    }
    return null;
  }

  async function exportWorkspace(sessionId) {
    const r = supervisor.route(sessionId);
    if (!r?.endpoint) throw new TurnSuspendError("NO_ROUTE", `会话 ${sessionId} 没有活着的沙箱，无法导出 workspace`);
    const res = await k8s.getJson(r.endpoint, "/workspace/export");
    if (res?.status !== 200 || !res?.body?.ok) {
      throw new TurnSuspendError("EXPORT_FAILED", `会话 ${sessionId} workspace 导出失败（status=${res?.status ?? 0}）：${res?.body?.error ?? "unknown"}`);
    }
    return Array.isArray(res.body.files) ? res.body.files : [];
  }

  // turn 结束调用：快照进对象存储（COW 合并上一层）→ 挂起沙箱（归还 slot/Pod）。
  async function suspendAfterTurn(sessionId, { reason = "turn-end" } = {}) {
    if (!sessionId) throw new TurnSuspendError("BAD_SESSION", "suspendAfterTurn 需要 sessionId");
    const files = await exportWorkspace(sessionId);
    const prevDigest = manifestOf(sessionId);
    const cowRoot = path.join(rootDir, "cow", safeSeg(sessionId));
    fs.rmSync(cowRoot, { recursive: true, force: true });
    const cow = createWorkspaceCow({ store, manifestDigest: prevDigest, rootDir: cowRoot });
    await cow.init();
    try {
      for (const f of files) {
        const buf = Buffer.isBuffer(f?.data) ? f.data : Buffer.from(String(f?.b64 ?? ""), "base64");
        cow.writeFile(f?.path, buf);
      }
      const manifest = await cow.commit({ sessionId });
      manifests.set(sessionId, manifest.digest);
      const suspended = await supervisor.suspend(sessionId, { reason, workspaceManifest: manifest.digest });
      if (!suspended?.suspended) {
        throw new TurnSuspendError("SUSPEND_REFUSED", `supervisor 拒绝挂起会话 ${sessionId}：${suspended?.reason ?? "unknown"}`);
      }
      if (log?.info) log.info(`[session-plane] 会话 ${sessionId} turn 边界挂起：manifest=${manifest.digest.slice(0, 12)}… files=${manifest.files.length} bytes=${manifest.files.reduce((n, f) => n + f.size, 0)}`);
      return {
        sessionId,
        suspended: true,
        manifest: manifest.digest,
        previousManifest: prevDigest,
        files: manifest.files.length,
        bytes: manifest.files.reduce((n, f) => n + f.size, 0),
      };
    } finally {
      cow.destroy();
    }
  }

  // 下一轮开始前调用（沙箱已由 admit/wake 建好）：按上一次 manifest 把文件还原进新沙箱。
  async function restoreBeforeTurn(sessionId) {
    const digest = manifestOf(sessionId);
    if (!digest) return { sessionId, restored: false, files: 0 };
    const manifest = await readWorkspaceManifest({ store, digest });
    const payload = await materializeWorkspacePayload({ store, manifest });
    const r = supervisor.route(sessionId);
    if (!r?.endpoint) throw new TurnSuspendError("NO_ROUTE", `会话 ${sessionId} 没有活着的沙箱，无法还原 workspace`);
    const res = await k8s.postJson(r.endpoint, "/workspace/restore", { files: payload });
    if (res?.status !== 200 || !res?.body?.ok) {
      throw new TurnSuspendError("RESTORE_FAILED", `会话 ${sessionId} workspace 还原失败（status=${res?.status ?? 0}）：${res?.body?.error ?? "unknown"}`);
    }
    return { sessionId, restored: true, manifest: digest, files: payload.length };
  }

  return { manifestOf, exportWorkspace, suspendAfterTurn, restoreBeforeTurn, manifests };
}
