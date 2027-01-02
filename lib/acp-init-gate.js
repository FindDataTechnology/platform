/**
 * acp-init-gate — 单 harness 的 ACP initialize 闸（跨进程文件锁版）。
 *
 * 为什么要有它（doubao CLI 实测 2027-01-02）：
 * doubao CLI（2.41.1）背后是一个本机共享后台服务（native 日志里：
 * `bootstrap_check_in doubao-cli-<uuid> … Permission denied (1100)` /
 * `[ServiceIPC] stage=failed … 连接共享服务超时` / `等待旧豆包 CLI 后台退出或连接新后台超时`）。
 * 18 路 sprint lane 同时 initialize（= 18 个 doubao CLI 进程同时去抢/起同一个共享后台）时，
 * 大部分抢不到：`ACP initialize failed: ACP agent exited (code 3, signal null)`，
 * 一轮只剩 1–2 个会话活下来。
 *
 * 所以同一个 harness 同时只放 limit 个（画像 initGate.limit，doubao=1）去做
 * 「拉 ACP 进程 + initialize 握手 + 第一次会话建立（session/new|load）」。
 * 会话起来之后并发照旧（18 路不受影响）。
 *
 * 2027-01-02 二轮：闸的覆盖区间从「initialize 握手」延到「会话建立完成」——
 * session/new 会把 3 个 stdio MCP server（永忆/知库/core mcp）拉起来等 READY，
 * doubao CLI 侧 15s 硬上限（mcp_start_timeout "MCP servers did not become
 * ready in time."）；18 路同时建会话就大面积超时 → transient retry 用尽 →
 * systemic ACP failure requeue 死循环。现在名额在 AcpHarnessAdapter.start()
 * 前拿、在 #ensureSession 的 finally 里放（成功/失败都放）。
 *
 * 跨进程：sprint loop 的 18 个 `facet chat` 是 18 个进程，每个进程里的
 * AcpHarnessAdapter.start()（agent-runner/harness/acp.js）各自来过这道闸 ——
 * 用锁目录里的槽位锁文件（O_EXCL 创建 + 写 pid）做互斥：
 *   - 持有者 pid 已死（kill(pid,0) → ESRCH）或锁文件超过 staleMs → 视为陈旧，可抢；
 *   - 等锁超过 waitMs → fail-open 直接放行（闸门绝不能把 turn 卡死）；
 *   - 锁目录不可写 → fail-open（不加闸）。
 *
 * 注意：createSession 是惰性的 —— `facet chat` 里 openAcpSession 返回、甚至
 * `.facet-chat-session.json` 落盘（persistChatSessionId），都发生在真正
 * initialize 之前。所以闸门不能挂在「会话文件写出来了」这种信号上，
 * 必须挂在 adapter 的 initialize 握手本身。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// 18 槽同时派发时，闸门要把 18 个会话建立串行走完：实测每个 session/new|load 约
// 20–60s（大仓 + 高负载更慢）→ 一轮 7–15 分钟。原 waitMs 6 分钟太短：排到最后的包
// 等满 6 分钟就 fail-open 直接放行，几路并发 initialize 又撞回 doubao 共享后台争抢
// → 07–09 分钟后集中报 "ACP initialize failed (code 3)" / "initialize timed out"
// → 3 次/180s 触发 systemicPause（2027-01-02 05:53–05:55Z 实测 pkt-015/016/018）。
// 所以等待窗口要盖住整轮串行；staleMs 相应放宽（持有者 pid 死了仍然立刻回收）。
const DEFAULT_WAIT_MS = 30 * 60 * 1000;
const DEFAULT_POLL_MS = 250;
const DEFAULT_STALE_MS = 12 * 60 * 1000;

function numberFrom(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}

function sanitizeKey(key) {
  const cleaned = String(key ?? "").trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "_").slice(0, 64);
  return cleaned || "harness";
}

/** 锁目录：默认 ~/.facet/locks（可被 FACET_ACP_INIT_GATE_DIR 覆盖）。 */
export function acpInitGateDir(env = process.env) {
  const custom = env?.FACET_ACP_INIT_GATE_DIR;
  if (custom && String(custom).trim()) return String(custom).trim();
  return path.join(os.homedir(), ".facet", "locks");
}

function lockIsStale(file, staleForMs) {
  let stat = null;
  try {
    stat = fs.statSync(file);
  } catch {
    return false; // 文件已经没了：不算陈旧（下一轮 tryAcquire 会自然拿到）
  }
  if (Date.now() - stat.mtimeMs > staleForMs) return true;
  try {
    const meta = JSON.parse(fs.readFileSync(file, "utf8"));
    const pid = Number(meta?.pid);
    if (Number.isInteger(pid) && pid > 0 && !pidAlive(pid)) return true;
  } catch {
    // 可能刚好写到一半：不当陈旧，等 mtime 超时兜底
  }
  return false;
}

function tryAcquireSlot(file, meta) {
  let fd = null;
  try {
    fd = fs.openSync(file, "wx");
  } catch (err) {
    if (err?.code === "EEXIST") return { busy: true };
    return { error: err };
  }
  try {
    fs.writeSync(fd, JSON.stringify(meta));
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore */ }
  }
  return { acquired: true };
}

function makeRelease(file) {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    try {
      const meta = JSON.parse(fs.readFileSync(file, "utf8"));
      if (Number(meta?.pid) !== process.pid) return; // 不是我们的锁了，别动
    } catch { /* 读不了/已删：照常 rm */ }
    try { fs.rmSync(file, { force: true }); } catch { /* ignore */ }
  };
}

/**
 * 申请一个 initialize 名额。limit 为空/<=0（没有画像的 harness）→ 直通，返回空函数。
 * 返回幂等的 release()：调用后释放槽位（删锁文件）。
 *
 * @param {{ key?: string, limit?: number|null, dir?: string|null, waitMs?: number, pollMs?: number, staleMs?: number, env?: object }} opts
 * @returns {Promise<() => void>}
 */
export async function acquireAcpInitSlot(opts = {}) {
  const { key, limit, dir = null, waitMs, pollMs, staleMs, env = process.env } = opts;
  const max = Math.floor(Number(limit));
  if (!key || !Number.isFinite(max) || max <= 0) return () => {};
  const gateDir = dir || acpInitGateDir(env);
  try {
    fs.mkdirSync(gateDir, { recursive: true });
  } catch {
    return () => {}; // 锁目录不可用 → fail-open（不加闸）
  }
  const waitFor = numberFrom(waitMs ?? env?.FACET_ACP_INIT_GATE_WAIT_MS, DEFAULT_WAIT_MS);
  const poll = numberFrom(pollMs ?? env?.FACET_ACP_INIT_GATE_POLL_MS, DEFAULT_POLL_MS);
  const staleFor = numberFrom(staleMs ?? env?.FACET_ACP_INIT_GATE_STALE_MS, DEFAULT_STALE_MS);
  const deadline = Date.now() + waitFor;
  const base = `acp-init-${sanitizeKey(key)}`;
  const meta = (slot) => ({ pid: process.pid, key: String(key), slot, at: Date.now() });
  for (;;) {
    for (let slot = 0; slot < max; slot += 1) {
      const file = path.join(gateDir, `${base}.${slot}.lock`);
      const got = tryAcquireSlot(file, meta(slot));
      if (got.acquired) return makeRelease(file);
      if (got.error) return () => {}; // 锁目录不可写（EACCES/EROFS…）→ fail-open
      if (lockIsStale(file, staleFor)) {
        try { fs.rmSync(file, { force: true }); } catch { /* ignore */ }
        const retry = tryAcquireSlot(file, meta(slot));
        if (retry.acquired) return makeRelease(file);
      }
    }
    if (Date.now() >= deadline) return () => {}; // 等到超时 → fail-open，绝不卡死 turn
    await new Promise((resolve) => setTimeout(resolve, poll));
  }
}

/** 当前闸门快照（运维/测试观测用）：{ key: { files: [...], held: [pid…] } }。 */
export function acpInitGateSnapshot(dir = null, keys = []) {
  const gateDir = dir || acpInitGateDir();
  const out = {};
  let names = [];
  try { names = fs.readdirSync(gateDir).filter((f) => f.startsWith("acp-init-") && f.endsWith(".lock")); } catch { return out; }
  for (const name of names) {
    const key = name.replace(/^acp-init-/, "").replace(/\.\d+\.lock$/, "");
    if (keys.length && !keys.includes(key)) continue;
    let pid = null;
    try { pid = Number(JSON.parse(fs.readFileSync(path.join(gateDir, name), "utf8"))?.pid) || null; } catch { /* ignore */ }
    out[key] ||= { files: [], held: [] };
    out[key].files.push(name);
    if (pid) out[key].held.push(pid);
  }
  return out;
}
