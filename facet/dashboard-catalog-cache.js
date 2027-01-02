// ── Dashboard catalog cache: serve the last good catalog, rebuild off-path ───
//
// /api/dashboards 要把内置板 + 每块 pack 板的 spec 全量投影一遍。这份目录与"谁
// 在看"无关，只跟已装包有关，但构建它要读已装包的清单，在一台磁盘/内存吃紧的
// 机器上能跑到十几秒。把它放在请求路径里，页面就会卡在"加载看板 spec…"，而且
// 卡住的页面会自己重试、把事件循环喂满（2027-01-02 本机实证）。
//
// 所以这里定了三条 posture：
//   1. 有旧目录就先给旧目录（stale-while-revalidate），构建在后台跑，绝不阻塞；
//   2. 进程刚起来、内存里还没有时，先读盘上快照（上一次构建的结果），仍然不阻塞；
//   3. 连快照都没有（真·第一次）才同步构建一次，并把结果落盘。
//
// `key` 是"已装包签名"：签名变了说明包集合变了，下一次请求先给旧目录、后台重建，
// 建好之后自动切到新目录——所以"装完包看板晚一拍出现"，而不是"装完包页面转半天"。

import fs from "node:fs";
import path from "node:path";

const DEFAULT_TTL_MS = 60_000;

export function defaultSnapshotPath(env = process.env) {
  const explicit = String(env?.FACET_DASHBOARD_CATALOG_SNAPSHOT || "").trim();
  if (explicit) return explicit;
  const home = String(env?.HOME || "").trim();
  if (!home) return null;
  return path.join(home, ".facet", "cache", "dashboard-catalog.json");
}

export function createDashboardCatalogCache({
  build,
  ttlMs = DEFAULT_TTL_MS,
  snapshotPath = null,
  now = () => Date.now(),
  log = console,
  defer = (fn) => {
    const timer = setTimeout(fn, 0);
    if (typeof timer?.unref === "function") timer.unref();
    return timer;
  },
} = {}) {
  if (typeof build !== "function") throw new TypeError("createDashboardCatalogCache requires build(key, packs)");

  let cached = null; // { key, at, payload }
  let snapshotLoaded = false;
  let building = false;
  let pending = null; // { key, packs }

  function loadSnapshot() {
    if (snapshotLoaded) return;
    snapshotLoaded = true;
    if (!snapshotPath) return;
    try {
      const raw = fs.readFileSync(snapshotPath, "utf8");
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.key === "string" && parsed.payload && Array.isArray(parsed.payload.dashboards)) {
        cached = { key: parsed.key, at: Number(parsed.at) || 0, payload: parsed.payload };
      }
    } catch {
      // 没有快照 / 快照坏了都退回正常路径：第一次构建会重新写一份。
    }
  }

  function saveSnapshot(entry) {
    if (!snapshotPath) return;
    try {
      fs.mkdirSync(path.dirname(snapshotPath), { recursive: true });
    } catch {
      return;
    }
    // 先写临时文件再 rename：读的那一侧永远看不到半截 JSON。
    const tmp = `${snapshotPath}.${process.pid}.tmp`;
    fs.promises
      .writeFile(tmp, JSON.stringify({ key: entry.key, at: entry.at, payload: entry.payload }))
      .then(() => fs.promises.rename(tmp, snapshotPath))
      .catch((err) => log?.warn?.(`[dashboards] catalog snapshot write failed: ${err?.message ?? err}`));
  }

  function rebuild(key, packs) {
    if (building) {
      pending = { key, packs };
      return;
    }
    building = true;
    defer(() => {
      try {
        const payload = build(key, packs);
        cached = { key, at: now(), payload };
        saveSnapshot(cached);
      } catch (err) {
        log?.warn?.(`[dashboards] catalog rebuild failed: ${err?.message ?? err}`);
      } finally {
        building = false;
        if (pending) {
          const next = pending;
          pending = null;
          if (!cached || cached.key !== next.key) rebuild(next.key, next.packs);
        }
      }
    });
  }

  /**
   * Return the catalog for `key`. Never blocks on a rebuild when any catalog is
   * already known; `meta.stale` tells the caller it is serving a previous build.
   */
  function get({ key = "", packs = [] } = {}) {
    loadSnapshot();
    if (!cached) {
      const payload = build(key, packs);
      cached = { key, at: now(), payload };
      saveSnapshot(cached);
      return { payload, meta: { stale: false, ageMs: 0, built: true } };
    }
    const ageMs = Math.max(0, now() - cached.at);
    const sameKey = cached.key === key;
    const fresh = sameKey && ttlMs > 0 && ageMs < ttlMs;
    if (!fresh) rebuild(key, packs);
    return { payload: cached.payload, meta: { stale: !fresh, ageMs } };
  }

  /** Warm the cache once without any caller waiting for it. */
  function warm({ key = "", packs = [] } = {}) {
    try {
      get({ key, packs });
    } catch {
      // 预热失败不影响任何请求：真实请求会自己重建。
    }
  }

  return { get, warm, peek: () => cached };
}
