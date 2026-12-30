// ── facet plugin host (openspec: facet-plugin-host; ADR-0007) ────────────────
//
// ADR-0007 裁定「本地与线上是同一份核心 + 不同的插件清单」。清单要成为**可执行
// 结构**，需要一个东西把「声明」翻译成「挂上去的面」，并且在装卸时不改核心一行
// 代码。这个文件就是那个东西。
//
// 三条边界，写在最前面因为它们决定了后面每一行的形状：
//
//   1. **核心不 import 任何插件。** 插件代码只在装载时经 `import()` 动态取，且
//      入口必须落在插件包目录内（realpath containment，复用 safePackagePath 的
//      相对路径纪律）。所以 `facet/index.js` 里 grep 不到任何插件名——这不是巧
//      合，是判据（tasks 2.2）。
//   2. **命名空间隔离，而不是「装载时比对路由表」。** 插件路由只能挂 `/<id>/`
//      下；核心自己的命名空间（/api/、/auth/、机器面…）在 `RESERVED_PLUGIN_IDS`
//      与 `CORE_ROUTE_PREFIXES` 两处堵住。路由表会随核心演进漂移，首段不会。
//   3. **装卸是「换指针」，不是「改文件」。** 内容落在不可变的
//      `plugins/<id>/<hash12>/`，注册表是一份 JSON（原子 rename + last-good）。
//      任一步失败就回滚到装载前：注册表没动，新目录删掉，不留半装插件。
//
// 热生效怎么做到的：宿主只往 express 挂**一个**中间件，路由表在自己内存里。所
// 以「装」不需要重启进程，「卸」不需要摘中间件——只是内存表少了一项。这也是
// 「卸载瞬间 404」最省事且最诚实的实现：路径仍归这个 plugin id 所有，但面已经
// 不在了，于是答 404 而不是让它掉进 SPA 外壳拿一个 200 的 index.html（软 200
// 是本仓反复踩过的坑，machine-paths.js 头注里有完整教训）。
//
// 跨进程：CLI 写的是同一份注册表（同一个 root）。运行中的进程按注册表 mtime 在
// 下一次请求时同步，因此 `facet plugin enable x` 对已经在跑的 facet 立即生效，
// 不需要写面、不需要信号、不需要重启。注册表写入走 mkdir 锁（applied-ledger 的
// 同款纪律），单写者 + 原子 rename。

import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  CORE_ROUTE_PREFIXES,
  coreVersionSatisfied,
  execKindsOf,
  isCoreRoutePath,
  pluginOwnsPath,
  validateFacetPlugin,
} from "../lib/plugin-contribution-spec.js";
import { safePackagePath } from "../lib/skill-files.js";
import { unsupportedHarness } from "../packages/facet-kernel/src/harness.js";

/** 插件入口的约定路径（相对插件包根）。固定路径而不是 manifest 里的一个键：
 *  声明形状因此与 spec delta 逐字一致，不需要为一个安装细节扩契约。 */
export const PLUGIN_ENTRY_CANDIDATES = Object.freeze(["facet-plugin/index.mjs", "facet-plugin/index.js"]);

/** 启停态。只有两种：装了但停用是**一种**状态，不是「不存在」。 */
export const PLUGIN_STATES = Object.freeze(["enabled", "disabled"]);

/** 审计动作。MUST NOT 存在第四种装载路径（spec: 无事件记录的装载路径不存在）。 */
export const PLUGIN_ACTIONS = Object.freeze(["add", "enable", "disable", "remove"]);

const REGISTRY_BASENAME = "registry.json";
// 已卸载插件的命名空间墓碑（ac-pad-2 判据：卸载后 /<id>/... 必须 404，不能掉进
// 宿主的 SPA 兜底答 200 外壳）。墓碑只记 id + 卸载时间，重装同 id 时清除——
// 「核心不认识任何插件」的判据不受影响：这是宿主自己的台账，不是插件清单。
const TOMBSTONES_BASENAME = "tombstones.json";
const EVENTS_BASENAME = "events.json";
const CONTENT_DIRNAME = "plugins";
// 插件的**可变**存储，与不可变的 `plugins/<id>/<hash12>/` 内容树分开：替换安装会
// GC 内容目录，插件自己的台账不能被一起 GC 掉；也绝不在核心源码树里写一个字节。
const STATE_DIRNAME = "state";
const STAGING_DIRNAME = ".staging";
const LOCK_DIRNAME = ".lock";
const REGISTRY_VERSION = 1;
const MAX_EVENTS = 5000;
const HASH_PREFIX = 12;
// 激活超时：插件入口的 import / activate() 是插件自己的代码，可能永不 resolve。
// 一个挂起的插件不能把 open() 和 dispatch() 一起卡死（review M1）。
const DEFAULT_ACTIVATION_TIMEOUT_MS = 1000;

// ── 纯函数：不碰盘、不碰网络，单测直接打这里 ────────────────────────────────

/** 稳定序列化：键排序、跳过 undefined。声明哈希必须是「同一份声明同一个值」。 */
export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  const keys = Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
}

/** 声明的 sha256。审计与目录名都用它：同一份声明 → 同一个值。 */
export function declarationHash(plugin) {
  return createHash("sha256").update(canonicalJson(plugin)).digest("hex");
}

/** 请求路径归一：去掉查询串与尾部斜杠；空路径按 `/`。 */
export function normalizeRequestPath(raw) {
  const text = typeof raw === "string" ? raw : "";
  const query = text.indexOf("?");
  const bare = query === -1 ? text : text.slice(0, query);
  if (!bare) return "/";
  return bare.length > 1 && bare.endsWith("/") ? bare.slice(0, -1) : bare;
}

/** 声明路径（可带尾部 `/*`）是否覆盖某个具体请求路径。 */
export function routeMatchesPath(pattern, requestPath) {
  if (typeof pattern !== "string" || !pattern) return false;
  const bare = pattern.endsWith("/*") ? pattern.slice(0, -2) : pattern;
  const target = normalizeRequestPath(requestPath);
  return target === bare || target.startsWith(`${bare}/`);
}

/**
 * 具体 handler 路径是否命中请求。
 *
 * 与 routeMatchesPath 的差别是刻意的：声明的 `/audit/runs` 覆盖的是「这个面」，
 * 而挂上去的 handler `/audit/runs` 只答它自己——否则它会顺手接管
 * `/audit/runs/anything`，把同插件里更具体的路径吃掉。只有显式写 `/*` 的
 * handler 才拥有子树。
 */
export function handlerMatchesPath(handlerPath, requestPath) {
  if (typeof handlerPath !== "string" || !handlerPath) return false;
  const target = normalizeRequestPath(requestPath);
  if (handlerPath.endsWith("/*")) return routeMatchesPath(handlerPath, target);
  return target === normalizeRequestPath(handlerPath);
}

/** 路由表里挑一条：最长具体路径优先，`ALL`/`*` 方法通吃。 */
export function matchRoute(routes, { method, path: requestPath } = {}) {
  const wanted = String(method ?? "GET").toUpperCase();
  let best = null;
  for (const route of Array.isArray(routes) ? routes : []) {
    if (!route || typeof route.path !== "string" || typeof route.handler !== "function") continue;
    const verb = String(route.method ?? "GET").toUpperCase();
    if (verb !== "ALL" && verb !== "*" && verb !== wanted) continue;
    if (!handlerMatchesPath(route.path, requestPath)) continue;
    if (!best || route.path.length > best.path.length) best = route;
  }
  return best;
}

/** 请求路径的首段落在哪个已知插件 id 上（用于「停用即 404」）。 */
export function ownedPluginId(requestPath, ids) {
  const first = normalizeRequestPath(requestPath).split("/").filter(Boolean)[0];
  if (!first) return null;
  return (Array.isArray(ids) ? ids : []).includes(first) ? first : null;
}

/** 审计事件：字段就是 spec 要的那四个，外加动作本身。 */
export function auditEvent({ action, pluginId, declarationHash: hash = null, operator = null, time = null, detail = null }) {
  if (!PLUGIN_ACTIONS.includes(action)) throw new Error(`unknown plugin action '${action}' (expected ${PLUGIN_ACTIONS.join("|")})`);
  if (!pluginId) throw new Error("audit event needs a pluginId");
  return {
    time: time ?? new Date().toISOString(),
    action,
    operator: operator ?? "unknown",
    pluginId,
    declarationHash: hash,
    ...(detail ? { detail } : {}),
  };
}

/** 从一份文档里取插件声明：pack manifest 的 `facetPlugin` 段，或一份裸声明。 */
export function pluginDeclarationOf(doc) {
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return null;
  if (doc.facetPlugin && typeof doc.facetPlugin === "object") return doc.facetPlugin;
  if (typeof doc.id === "string" && doc.provides && typeof doc.provides === "object") return doc;
  return null;
}

/** 列表投影：磁盘记录 + 运行期状态 → 人读/机器读的同一份。 */
export function projectPlugins(records, runtime = new Map()) {
  return (Array.isArray(records) ? records : []).map((record) => {
    const live = runtime.get(record.id) ?? null;
    const declaration = record.declaration ?? {};
    const surfaces = Array.isArray(declaration.provides?.surfaces) ? declaration.provides.surfaces : [];
    // 有面就算 active：路由、执行适配器、或声明并已装上的 surface。只按 routes/
    // adapters 判会把 surface-only 插件（R6 的 tide-dashboard 形状）报成
    // 「enabled 但没起来」，读面（facet/mcp-catalog-local.js）会把正常判成 failed。
    const hasFace = Boolean(live?.routes?.length || live?.adapters?.length || surfaces.length);
    return {
      id: record.id,
      version: record.version ?? null,
      packId: record.packId ?? null,
      state: record.state,
      active: live ? !live.error && hasFace : false,
      error: live?.error ?? null,
      declarationHash: record.declarationHash,
      routes: Array.isArray(declaration.provides?.routes) ? declaration.provides.routes : [],
      surfaces,
      exec: execKindsOf(declaration),
      installedAt: record.installedAt ?? null,
      updatedAt: record.updatedAt ?? null,
    };
  });
}

// ── 盘上纪律：原子 rename + last-good + mkdir 锁 ─────────────────────────────
// 与 lib/applied-ledger.js 同款理由：半写的注册表比没有注册表更坏——它会让「没
// 装」看起来像「装了但坏了」，而所有回滚判断都读这张表。

function readJsonRecords(file, key) {
  const parse = (candidate) => {
    const doc = JSON.parse(readFileSync(candidate, "utf8"));
    return Array.isArray(doc?.[key]) ? doc[key] : null;
  };
  try {
    const records = parse(file);
    if (records) return { records, recovered: false };
  } catch (err) {
    if (err?.code !== "ENOENT") {
      try {
        const records = parse(`${file}.lastgood`);
        if (records) return { records, recovered: true };
      } catch {
        /* 两处都读不出来 */
      }
    }
  }
  try {
    const records = parse(`${file}.lastgood`);
    if (records) return { records, recovered: true };
  } catch {
    /* 没有可恢复的 */
  }
  return { records: [], recovered: false };
}

function writeJsonRecords(file, key, records) {
  mkdirSync(path.dirname(file), { recursive: true });
  // 只把**能解析**的版本留作 last-good；把损坏的表拷成 last-good 会毁掉唯一
  // 还能恢复的那份（applied-ledger 的同一条纪律）。
  if (existsSync(file)) {
    try {
      JSON.parse(readFileSync(file, "utf8"));
      copyFileSync(file, `${file}.lastgood`);
    } catch {
      /* 保住旧的 last-good */
    }
  }
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(tmp, `${JSON.stringify({ version: REGISTRY_VERSION, [key]: records }, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  renameSync(tmp, file);
  try {
    chmodSync(file, 0o600);
  } catch {
    /* 无 POSIX 模式的文件系统上尽力而为 */
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** 跨进程写锁（mkdir 是原子的）。锁只持有毫秒级：读-改-写整段。 */
function withStoreLock(root, fn) {
  const lock = path.join(root, LOCK_DIRNAME);
  mkdirSync(root, { recursive: true });
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (err) {
      if (err?.code !== "EEXIST") throw err;
      if (Date.now() > deadline) throw new Error(`plugin store is locked by another writer (${lock})`);
      sleepSync(25);
    }
  }
  try {
    return fn();
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

/** 竞速一个可能永不结算的 promise；超时抛错（调用方按激活失败处理）。 */
function withTimeout(promise, timeoutMs, message) {
  if (!(timeoutMs > 0)) return promise;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    // 不能 unref()：`open()` 跑在 `app.listen` 之前，此刻进程里往往**只有**这个
    // 定时器是活句柄。unref 之后 Node 判定事件循环已空 → unsettled top-level
    // await → 进程 exit=13，一个挂起的插件从「卡住启动」恶化成「直接退出」。
    // 一个 1s 的启动定时器不需要 unref（review M1，真进程实测 exit=13）。
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function firstExisting(dir, candidates) {
  for (const candidate of candidates) {
    const abs = path.join(dir, candidate);
    if (existsSync(abs)) return candidate;
  }
  return null;
}

function stampOf(file) {
  try {
    const st = statSync(file);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return null;
  }
}

/**
 * 本核心的版本号。单一来源是 `facet/cli/package.json`（CLI 也是从那里读的；硬
 * 编码的副本曾经把 0.1.0 装了三版）。宿主与 CLI 用同一个函数读，`requires.core`
 * 的判定才不会一处松一处紧。
 */
export function defaultCoreVersion() {
  try {
    const file = fileURLToPath(new URL("./cli/package.json", import.meta.url));
    const version = JSON.parse(readFileSync(file, "utf8"))?.version;
    return typeof version === "string" && version ? version : null;
  } catch {
    return null;
  }
}

// ── 宿主 ────────────────────────────────────────────────────────────────────

/**
 * @param {{
 *   root: string,                     // 插件仓根（注册表 + 内容都在这里）
 *   coreVersion?: string|null,        // 本核心版本，`requires.core` 拿它比
 *   harness?: object|null,            // facet-kernel 的 harness registry（exec 插件用）
 *   operator?: string|null,           // 审计里的「谁」
 *   now?: () => Date,
 *   log?: {warn?: Function, info?: Function},
 *   coreRoutes?: readonly string[],   // 核心占用前缀，默认 CORE_ROUTE_PREFIXES
 *   activationTimeoutMs?: number,     // 单插件激活上限，超时按激活失败处理
 *   importer?: (url: string) => Promise<any>,  // 测试可替换（默认动态 import）
 * }} options
 */
export function createPluginHost({
  root,
  coreVersion = undefined,
  harness = null,
  operator = null,
  now = () => new Date(),
  log = console,
  coreRoutes = CORE_ROUTE_PREFIXES,
  activationTimeoutMs = DEFAULT_ACTIVATION_TIMEOUT_MS,
  importer = (url) => import(url),
  resolveUser = null,
} = {}) {
  if (typeof root !== "string" || !root) throw new TypeError("createPluginHost requires a root directory");

  const resolvedCoreVersion = coreVersion === undefined ? defaultCoreVersion() : coreVersion;
  const registryFile = path.join(root, REGISTRY_BASENAME);
  const tombstonesFile = path.join(root, TOMBSTONES_BASENAME);
  const eventsFile = path.join(root, EVENTS_BASENAME);
  const contentRoot = path.join(root, CONTENT_DIRNAME);
  const stagingRoot = path.join(root, STAGING_DIRNAME);

  const operatorName = () => {
    if (typeof operator === "string" && operator) return operator;
    if (operator && typeof operator === "function") return String(operator() || "unknown");
    return process.env.FACET_OPERATOR || os.userInfo().username || "unknown";
  };
  const nowIso = () => {
    const value = typeof now === "function" ? now() : new Date();
    return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
  };

  // 运行期：id → { routes, adapters, error, declarationHash }
  const runtime = new Map();
  let opened = false;
  let lastStamp = null;
  let queue = Promise.resolve();
  // sync 时缓存：dispatch 落在每个未命中的请求上，绝不能在那里读盘。
  let knownIds = new Set();
  // 墓碑 id（已卸但命名空间仍归它）：dispatch 用 knownIds ∪ 墓碑 判 ownership，
  // 让卸载后的面稳定 404 而不是落进 SPA 兜底。
  let knownGraveIds = new Set();
  let knownRecords = [];

  // 审计事件订阅：`activate(ctx)` 里挂进来的回调按 plugin id 归组。停用/卸载整组
  // 丢掉——「插件 disable 后不再收到通知」是结构上的，不是尽力而为。
  const auditListeners = new Map();

  function readRegistry() {
    return readJsonRecords(registryFile, "plugins");
  }

  function writeRegistry(records) {
    writeJsonRecords(registryFile, "plugins", records);
  }

  function readTombstones() {
    return readJsonRecords(tombstonesFile, "tombstones");
  }

  function readEvents() {
    return readJsonRecords(eventsFile, "events");
  }

  /** 追加一条审计。装载路径只有一种，且**每条都先落事件再返回**。 */
  function record(entry) {
    withStoreLock(root, () => {
      const { records } = readEvents();
      const next = [...records, entry];
      writeJsonRecords(eventsFile, "events", next.length > MAX_EVENTS ? next.slice(next.length - MAX_EVENTS) : next);
    });
    return entry;
  }

  function audit(action, record_, detail = null) {
    const entry = writeAudit(action, record_, detail);
    notifyAudit(entry);
    return entry;
  }

  /** 只落盘、不分发：需要「先摘订阅再分发」的路径（disable）用它。 */
  function writeAudit(action, record_, detail = null) {
    return record(
      auditEvent({
        action,
        pluginId: record_.id,
        declarationHash: record_.declarationHash ?? null,
        operator: operatorName(),
        time: nowIso(),
        detail,
      }),
    );
  }

  /** 落盘之后才分发：订阅者看到的每条事件都已经在宿主台账里，不会出现「插件记了、
   *  宿主没有」的半事实。订阅者抛异常只让这一个订阅者哑掉，不带崩装载路径。 */
  function notifyAudit(entry) {
    for (const listeners of auditListeners.values()) {
      for (const notify of listeners) {
        try {
          notify(entry);
        } catch (err) {
          log?.warn?.(`[facet-plugins] audit subscriber failed: ${err?.message ?? err}`);
        }
      }
    }
  }

  // ── 激活 ─────────────────────────────────────────────────────────────────

  function resolveEntry(pluginDir, entryRel) {
    // 两道：先按包内相对路径纪律（拒绝对路径、`..`、反斜杠），再用 realpath 确认
    // 落地仍在包内——符号链接把入口指到包外的情形，只有第二道能发现。
    const clean = safePackagePath(entryRel);
    if (!clean) throw new Error(`plugin entry '${entryRel}' is not a package-relative path`);
    const abs = path.join(pluginDir, clean);
    const realDir = realpathSync(pluginDir);
    let realAbs;
    try {
      realAbs = realpathSync(abs);
    } catch {
      throw new Error(`plugin entry '${clean}' does not exist in ${pluginDir}`);
    }
    if (realAbs !== realDir && !realAbs.startsWith(`${realDir}${path.sep}`)) {
      throw new Error(`plugin entry '${clean}' resolves outside its package (${realAbs})`);
    }
    return realAbs;
  }

  async function activate(record_, collected = { adapters: [] }) {
    const pluginDir = path.join(root, record_.dir);
    if (!existsSync(pluginDir)) throw new Error(`plugin content is missing at ${record_.dir}`);
    const entryRel = record_.entry ?? firstExisting(pluginDir, PLUGIN_ENTRY_CANDIDATES);
    if (!entryRel) throw new Error(`plugin has no entry (expected ${PLUGIN_ENTRY_CANDIDATES.join(" or ")})`);
    const entryAbs = resolveEntry(pluginDir, entryRel);

    // Cache-bust by declaration hash: reinstalling a different body under the
    // same id must not reuse the previous module instance.
    const module_ = await importer(`${pathToFileURL(entryAbs).href}?h=${record_.declarationHash}`);
    const impl = module_?.plugin ?? module_?.default ?? null;
    if (!impl || typeof impl !== "object") throw new Error("plugin entry must export `plugin` (or a default object)");

    const declaration = record_.declaration ?? {};
    const declaredRoutes = Array.isArray(declaration.provides?.routes) ? declaration.provides.routes : [];
    const handlers = Array.isArray(impl.routes) ? impl.routes : [];
    const routes = [];
    for (const handler of handlers) {
      const method = String(handler?.method ?? "GET").toUpperCase();
      const routePath = handler?.path;
      if (typeof routePath !== "string" || typeof handler?.handler !== "function") {
        throw new Error("plugin route must be { method?, path, handler(req,res) }");
      }
      if (!pluginOwnsPath(record_.id, routePath)) {
        throw new Error(`plugin route '${routePath}' is outside its namespace '/${record_.id}/'`);
      }
      if (!declaredRoutes.some((declared) => routeMatchesPath(declared, routePath))) {
        // 挂了没声明的面 = 谎报贡献的反方向，一样不接受：声明就是装之前被审过的
        // 那一份，装上去的面必须能被那份声明解释。
        throw new Error(`plugin route '${routePath}' is not covered by any declared provides.routes entry`);
      }
      routes.push({ method, path: normalizeRequestPath(routePath), handler: handler.handler });
    }
    for (const declared of declaredRoutes) {
      if (!routes.some((route) => routeMatchesPath(declared, route.path))) {
        throw new Error(`declared route '${declared}' has no handler (a declaration with no face is a lie)`);
      }
    }

    const kinds = execKindsOf(declaration);
    // 注册名写进调用方给的 collected：import/activate 可能永不结算（超时后本函数
    // 的局部变量谁也拿不到），只有这个外部数组能让失败路径知道「已经注册了谁」。
    const adapters = collected.adapters;
    if (kinds.length > 0) {
      if (!harness || typeof harness.register !== "function") {
        throw new Error("plugin declares provides.exec but this host was created without a harness registry");
      }
      if (typeof impl.registerAdapter !== "function") {
        throw new Error("plugin declares provides.exec but its entry exports no registerAdapter({ register })");
      }
      try {
        impl.registerAdapter({
          register(name, factory) {
            // 激活已经被宣告失败（超时/抛错）之后的迟到注册一律丢弃：它进不了
            // 任何运行期记录的 adapters 数组，deactivate 就永远摘不掉它——插件
            // 停用了却还能经 harness 起进程（M1b 的「泄漏」正是这一条）。
            if (collected.abandoned) {
              log?.warn?.(`[facet-plugins] '${record_.id}' registered adapter '${name}' after its activation was abandoned; dropped`);
              return;
            }
            if (!kinds.includes(name)) {
              throw new Error(`adapter '${name}' is not declared in provides.exec (${kinds.join(", ")})`);
            }
            if (typeof factory !== "function") throw new Error(`adapter '${name}' needs a factory function`);
            harness.register(name, factory);
            adapters.push(name);
          },
        });
        const missing = kinds.filter((kind) => !adapters.includes(kind));
        if (missing.length > 0) throw new Error(`declared exec kind(s) registered no adapter: ${missing.join(", ")}`);
      } catch (err) {
        // 半注册的适配器要摘掉：一个激活失败的插件不能留下一半可用的工厂。
        for (const name of adapters) {
          try {
            harness.register(name, () => {
              throw unsupportedHarness(name);
            });
          } catch {
            /* 摘不掉也没有更好的答案 */
          }
        }
        throw err;
      }
    }

    // 插件拿到的 ctx 只有三样：自己的 id、自己的 state dir、审计事件的两个读法。
    // `events` 是**历史快照**——自己的 add 事件在 install 时就落了盘，而激活发生在
    // 之后（import 是异步的），只订阅会永远错过「我被装上了」这一条；`onAuditEvent`
    // 接的是此后的事件。两者合起来，插件才能看到自己的装卸。
    const stateDir = path.join(root, STATE_DIRNAME, record_.id);
    if (typeof impl.activate === "function") {
      // 只为真的要 state 的插件建目录：不 activate 的插件不该在盘上多一个空目录。
      mkdirSync(stateDir, { recursive: true });
      await impl.activate({
        pluginId: record_.id,
        stateDir,
        events: readEvents().records,
        onAuditEvent(cb) {
          if (typeof cb !== "function") throw new TypeError("onAuditEvent(cb) needs a function");
          const listeners = auditListeners.get(record_.id) ?? new Set();
          listeners.add(cb);
          auditListeners.set(record_.id, listeners);
          return () => listeners.delete(cb);
        },
      });
    }

    return { routes, adapters, error: null, declarationHash: record_.declarationHash };
  }

  function deactivate(record_, live) {
    // kernel 的 harness registry 是只增的（register 没有反注册）。停用一个 exec
    // 插件必须让它**不可创建**，而不是让旧工厂继续活着——把名字换成一个拒答工
    // 厂，`create()` 就会拿到 unsupportedHarness 的 -32005，与「没注册」同形。
    for (const name of live?.adapters ?? []) {
      try {
        harness?.register?.(name, () => {
          throw unsupportedHarness(name);
        });
      } catch {
        /* harness 不可用时没有可摘的东西 */
      }
    }
    runtime.delete(record_.id);
    auditListeners.delete(record_.id);
  }

  // ── 同步（注册表 → 内存表）───────────────────────────────────────────────

  async function syncNow({ force = false } = {}) {
    const stamp = stampOf(registryFile);
    if (!force && opened && stamp === lastStamp) return;
    const { records } = readRegistry();
    const desired = new Map(records.filter((r) => r.state === "enabled").map((r) => [r.id, r]));

    // 先摘：不在期望集合里、或声明变了（hash 不同）的，都要重装。
    for (const [id, live] of [...runtime.entries()]) {
      const wanted = desired.get(id);
      if (!wanted || wanted.declarationHash !== live.declarationHash) {
        const stale = records.find((r) => r.id === id) ?? { id, declarationHash: live.declarationHash };
        deactivate(stale, live);
      }
    }
    // 再挂：失败只记在运行期，不让一个坏插件把宿主带崩（spec: 卸载后核心健康）。
    // 激活可能永不 resolve（插件的 import/activate 是它自己的代码）：超时按失败
    // 处理，否则 open() 卡在 listen 之前、dispatch() 卡在 next() 之前（review M1）。
    for (const [id, record_] of desired) {
      if (runtime.has(id)) continue;
      // 适配器注册发生在 activate 内部、超时点之前，所以「注册了谁」必须由外部
      // 数组收集：失败路径要能立刻拒答并把名字留在运行期记录里，让 deactivate
      // 还能摘（M1b：否则 disable 之后该插件仍能经 harness 起进程）。
      const collected = { adapters: [] };
      try {
        runtime.set(
          id,
          await withTimeout(
            activate(record_, collected),
            activationTimeoutMs,
            `plugin '${id}' activation timed out after ${activationTimeoutMs} ms`,
          ),
        );
      } catch (err) {
        // 激活失败也可能已经订阅过了（ctx 先给出去、后决定成败）：一个没起来的
        // 插件不能继续收事件。
        auditListeners.delete(id);
        // 先宣告这次激活作废：此后插件在悬挂的 activate 里再调 register 会被丢弃
        // （否则名字进不了任何记录，deactivate 摘不掉——M1b）。
        collected.abandoned = true;
        // 已经注册进 kernel registry 的适配器：立刻换成拒答工厂（没起来的插件不留
        // 可用工厂），并把名字写进运行期记录（deactivate 按这个数组摘名）。
        for (const name of collected.adapters) {
          try {
            harness?.register?.(name, () => {
              throw unsupportedHarness(name);
            });
          } catch {
            /* harness 不可用时没有可摘的东西 */
          }
        }
        runtime.set(id, {
          routes: [],
          adapters: [...collected.adapters],
          error: String(err?.message ?? err),
          declarationHash: record_.declarationHash,
        });
        log?.warn?.(`[facet-plugins] '${id}' is enabled but did not activate: ${err?.message ?? err}`);
      }
    }
    opened = true;
    lastStamp = stampOf(registryFile);
    knownRecords = records;
    knownIds = new Set(records.map((r) => r.id));
    knownGraveIds = new Set(readTombstones().records.filter((g) => !knownIds.has(g.id)).map((g) => g.id));
  }

  /** 串行化的 sync：并发请求不会双重激活同一个插件。 */
  function sync(options) {
    const run = () => syncNow(options);
    queue = queue.then(run, run);
    return queue;
  }

  // ── 装 / 卸 / 启停 ───────────────────────────────────────────────────────

  /**
   * 装载：校验 → 落 staging → 换指针（注册表原子写）→ 事件。
   * 任一步失败：staging/新目录删掉，注册表保持装前状态。
   */
  function install({ source, replace = false } = {}) {
    if (typeof source !== "string" || !source) throw new Error("install requires a source directory");
    const sourceDir = path.resolve(source);
    if (!existsSync(sourceDir) || !statSync(sourceDir).isDirectory()) {
      throw new Error(`plugin source is not a directory: ${source}`);
    }
    const manifestFile = firstExisting(sourceDir, ["manifest.json", "facet-plugin.json"]);
    if (!manifestFile) throw new Error(`no manifest.json or facet-plugin.json in ${sourceDir}`);
    const doc = JSON.parse(readFileSync(path.join(sourceDir, manifestFile), "utf8"));
    const declaration = pluginDeclarationOf(doc);
    if (!declaration) throw new Error(`'${manifestFile}' carries no facetPlugin declaration`);

    const errors = validateFacetPlugin(declaration, { coreRoutes });
    if (errors.length > 0) throw new Error(formatErrors(errors));
    const versionCheck = coreVersionSatisfied(declaration, resolvedCoreVersion);
    if (!versionCheck.ok) throw new Error(versionCheck.error);

    const id = declaration.id;
    const hash = declarationHash(declaration);
    const existing = readRegistry().records.find((r) => r.id === id);
    if (existing && !replace) {
      throw new Error(`plugin '${id}' is already installed (${existing.declarationHash.slice(0, HASH_PREFIX)}); pass replace to swap it`);
    }

    const state = existing?.state ?? "enabled";
    const dirRel = path.join(CONTENT_DIRNAME, id, hash.slice(0, HASH_PREFIX));
    const targetDir = path.join(root, dirRel);

    mkdirSync(stagingRoot, { recursive: true });
    const staging = path.join(stagingRoot, `${id}-${process.pid}-${Date.now()}`);
    try {
      cpSync(sourceDir, staging, { recursive: true });
      const entry = firstExisting(staging, PLUGIN_ENTRY_CANDIDATES);
      if (!entry) throw new Error(`plugin package has no entry (expected ${PLUGIN_ENTRY_CANDIDATES.join(" or ")})`);
      // 入口必须过包内纪律——在换指针之前验，而不是等第一次请求。
      resolveEntry(staging, entry);

      mkdirSync(path.dirname(targetDir), { recursive: true });
      if (existsSync(targetDir)) rmSync(targetDir, { recursive: true, force: true });
      renameSync(staging, targetDir);
    } catch (err) {
      rmSync(staging, { recursive: true, force: true });
      throw err;
    }

    const time = nowIso();
    const record_ = {
      id,
      packId: typeof doc.name === "string" && doc.name ? doc.name : (typeof doc.id === "string" ? doc.id : null),
      version: typeof doc.version === "string" ? doc.version : null,
      declaration,
      declarationHash: hash,
      dir: dirRel,
      entry: firstExisting(targetDir, PLUGIN_ENTRY_CANDIDATES),
      state,
      installedAt: existing?.installedAt ?? time,
      updatedAt: time,
    };

    // 同一成功域：注册表提交与审计事件要么都成，要么都回滚。审计写在锁外，
    // 它失败（磁盘满 / events.json 不可写）时插件不能「已装但零事件」——那同时
    // 违反 R2（失败回滚到装前）与 R5（MUST NOT 有无事件记录的装载路径）。
    const registryBefore = readRegistry().records;
    const tombstonesBefore = readTombstones().records;
    try {
      withStoreLock(root, () => {
        const { records: graves } = readTombstones();
        if (graves.some((g) => g.id === id)) {
          writeJsonRecords(tombstonesFile, "tombstones", graves.filter((g) => g.id !== id));
        }
        const { records } = readRegistry();
        const next = records.filter((r) => r.id !== id);
        next.push(record_);
        writeRegistry(next);
      });
      audit("add", record_, { version: record_.version, replaced: Boolean(existing) });
    } catch (err) {
      // 注册表 / 墓碑恢复到装前，新内容目录删掉：失败不得留下半装插件。
      try {
        withStoreLock(root, () => {
          writeRegistry(registryBefore);
          writeJsonRecords(tombstonesFile, "tombstones", tombstonesBefore);
        });
      } catch (rollbackErr) {
        log?.warn?.(
          `[facet-plugins] rollback after failed install of '${id}' could not rewrite the registry: ${rollbackErr?.message ?? rollbackErr}`,
        );
      }
      rmSync(targetDir, { recursive: true, force: true });
      throw err;
    }

    // GC 只在装载（含事件）成功之后做：审计失败要能回滚，旧版本目录必须在回滚
    // 之前还活着。GC 自己失败不让安装变失败（多留一份旧目录不是半装）。
    try {
      gc(id, hash);
    } catch (err) {
      log?.warn?.(`[facet-plugins] gc after installing '${id}' failed: ${err?.message ?? err}`);
    }
    return record_;
  }

  function gc(id, currentHash) {
    const dir = path.join(contentRoot, id);
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir)) {
      if (name === currentHash.slice(0, HASH_PREFIX)) continue;
      rmSync(path.join(dir, name), { recursive: true, force: true });
    }
  }

  /** 停用：先摘面（内存表 + exec 拒答），注册表落 disabled，事件。 */
  function disable(id) {
    return setState(id, "disabled");
  }

  function enable(id) {
    return setState(id, "enabled");
  }

  function setState(id, state) {
    if (!PLUGIN_STATES.includes(state)) throw new Error(`unknown plugin state '${state}'`);
    let prior = null;
    const record_ = withStoreLock(root, () => {
      const { records } = readRegistry();
      const found = records.find((r) => r.id === id);
      if (!found) throw new Error(`plugin '${id}' is not installed`);
      if (found.state === state) return found;
      prior = found;
      const next = records.map((r) => (r.id === id ? { ...r, state, updatedAt: nowIso() } : r));
      writeRegistry(next);
      return next.find((r) => r.id === id);
    });
    if (!prior) return record_; // 幂等：状态没变就不写事件（不制造同义重复记录）
    let entry;
    try {
      entry = writeAudit(state === "enabled" ? "enable" : "disable", record_);
    } catch (err) {
      // 事件写不成 → 状态回到改前。否则 list 说 disabled、台账里却没有这一笔
      // （M2：审计与状态变更必须同一成功域）。
      try {
        withStoreLock(root, () => {
          const { records } = readRegistry();
          writeRegistry(records.map((r) => (r.id === id ? prior : r)));
        });
      } catch (rollbackErr) {
        log?.warn?.(
          `[facet-plugins] rollback after failed ${state === "enabled" ? "enable" : "disable"} of '${id}' could not rewrite the registry: ${rollbackErr?.message ?? rollbackErr}`,
        );
      }
      throw err;
    }
    // 事件已落盘，再摘面；分发放在摘订阅之后——插件收不到自己的 disable
    // （「停用后静默」是结构上的，不是尽力而为）。
    const live = runtime.get(id);
    if (state === "disabled" && live) deactivate(record_, live);
    if (state === "disabled") runtime.delete(id);
    notifyAudit(entry);
    return record_;
  }

  /** 卸载：先 disable（spec），再撤资产，再删记录，事件。 */
  function remove(id, { force = false } = {}) {
    const existing = readRegistry().records.find((r) => r.id === id);
    if (!existing) throw new Error(`plugin '${id}' is not installed`);
    if (existing.state === "enabled") {
      try {
        disable(id);
      } catch (err) {
        // spec：remove SHALL 先 disable —— 默认路径上 disable 失败就中止（插件
        // 还在，台账没那一笔）。force 是操作者的显式越权：坏台账不该让插件永远
        // 卸不掉，此时记 warn 继续。
        if (!force) throw err;
        log?.warn?.(`[facet-plugins] remove('${id}') continuing past a failed disable: ${err?.message ?? err}`);
      }
    }
    const live = runtime.get(id);
    if (live) deactivate(existing, live);
    runtime.delete(id);

    // 资产先改名（可逆），注册表提交，最后写事件；审计失败时把资产改回来。
    // 删除不可逆，所以「删完再写事件」这条路在 M2 下不成立。
    const contentDir = path.join(contentRoot, id);
    const hadContent = existsSync(contentDir);
    const trash = path.join(stagingRoot, `trash-${id}-${process.pid}-${Date.now()}`);
    const registryBefore = readRegistry().records;
    const tombstonesBefore = readTombstones().records;
    try {
      if (hadContent) {
        mkdirSync(stagingRoot, { recursive: true });
        renameSync(contentDir, trash);
      }
      withStoreLock(root, () => {
        const { records } = readRegistry();
        writeRegistry(records.filter((r) => r.id !== id));
        const { records: graves } = readTombstones();
        writeJsonRecords(tombstonesFile, "tombstones", [
          ...graves.filter((g) => g.id !== id),
          { id, removedAt: nowIso() },
        ]);
      });
      audit("remove", existing);
    } catch (err) {
      try {
        withStoreLock(root, () => {
          writeRegistry(registryBefore);
          writeJsonRecords(tombstonesFile, "tombstones", tombstonesBefore);
        });
      } catch (rollbackErr) {
        log?.warn?.(
          `[facet-plugins] rollback after failed remove of '${id}' could not rewrite the registry: ${rollbackErr?.message ?? rollbackErr}`,
        );
      }
      if (hadContent) {
        try {
          renameSync(trash, contentDir);
        } catch (restoreErr) {
          log?.warn?.(`[facet-plugins] could not restore '${id}' content after failed remove: ${restoreErr?.message ?? restoreErr}`);
        }
      }
      throw err;
    }
    if (hadContent) {
      try {
        rmSync(trash, { recursive: true, force: true });
      } catch (err) {
        log?.warn?.(`[facet-plugins] leftover trash for '${id}': ${err?.message ?? err}`);
      }
    }
    knownGraveIds = new Set([...knownGraveIds, id]);
    return existing;
  }

  // ── 读面 ─────────────────────────────────────────────────────────────────

  function list() {
    const { records } = readRegistry();
    return projectPlugins(records, runtime);
  }

  function events() {
    return readEvents().records;
  }

  /** 运行期已知的 harness 名字（exec 插件注册进来的那些）。 */
  function harnessNames() {
    return typeof harness?.names === "function" ? harness.names() : [];
  }

  // ── 请求派发 ─────────────────────────────────────────────────────────────

  async function dispatch(req, res, next) {
    await sync();
    const requestPath = normalizeRequestPath(req?.path ?? req?.url ?? "/");
    const method = String(req?.method ?? "GET").toUpperCase();

    for (const live of runtime.values()) {
      if (!live?.routes?.length) continue;
      const hit = matchRoute(live.routes, { method, path: requestPath });
      if (!hit) continue;
      try {
        // Host-resolved identity, when the caller supplied a resolver. A plugin
        // that proxies to an upstream (e.g. the zhiyantai kernel) can require a
        // logged-in FACET user without re-inventing session parsing.
        req.facetUser = typeof resolveUser === "function" ? resolveUser(req) : null;
        await hit.handler(req, res);
      } catch (err) {
        if (!res.headersSent) respond(res, 500, { error: `plugin handler failed: ${err?.message ?? err}` });
        else log?.warn?.(`[facet-plugins] handler failed after headers sent: ${err?.message ?? err}`);
      }
      return undefined;
    }

    // 路径归这个插件所有，但面不在 → 404，且**不能**掉进 SPA 外壳。软 200 的
    // index.html 会让「停用了」和「页面在这儿」长得一模一样。
    const owner = ownedPluginId(requestPath, [...knownIds, ...knownGraveIds]);
    if (owner) {
      const entry = knownRecords.find((r) => r.id === owner);
      if (!entry) {
        // 墓碑：这个命名空间曾属于一个已卸载的插件——仍答 404（ac-pad-2）。
        return respond(res, 404, { error: `plugin '${owner}' is not installed`, plugin: owner });
      }
      return respond(res, 404, {
        error: `plugin '${owner}' is ${entry?.state ?? "unknown"}${runtime.get(owner)?.error ? ` (activation failed: ${runtime.get(owner).error})` : ""}`,
        plugin: owner,
      });
    }
    return next();
  }

  /** 挂到 express 的那一个中间件（全进程只挂一个，路由表在我们手里）。 */
  function middleware() {
    return (req, res, next) => {
      Promise.resolve(dispatch(req, res, next)).catch((err) => {
        if (res.headersSent) {
          log?.warn?.(`[facet-plugins] dispatch failed after headers sent: ${err?.message ?? err}`);
          return;
        }
        respond(res, 503, { error: `plugin host failed: ${err?.message ?? err}` });
      });
    };
  }

  async function close() {
    for (const [id, live] of [...runtime.entries()]) {
      deactivate({ id, declarationHash: live.declarationHash }, live);
    }
    runtime.clear();
    opened = false;
  }

  return {
    root,
    // 本核心的版本（读面用它回答「这台机器跑的是哪版核」，也是 ac-oct-1「两宿主
    // 同一份核心」的可读证据）。
    coreVersion: resolvedCoreVersion,
    install,
    remove,
    enable,
    disable,
    list,
    events,
    harnessNames,
    dispatch,
    middleware,
    sync,
    close,
    // 读一次注册表 + 挂起来（facet/index.js 在启动序列末尾调用）。
    open: () => sync({ force: true }),
    stateOf: (id) => readRegistry().records.find((r) => r.id === id)?.state ?? null,
  };
}

function formatErrors(errors) {
  return errors.map((err) => (err.entry ? `${err.entry}: ${err.error}` : err.error)).join("; ");
}

function respond(res, status, body) {
  res.statusCode = status;
  try {
    res.setHeader("content-type", "application/json; charset=utf-8");
  } catch {
    /* 头部已发出的情况下尽力而为 */
  }
  res.end(JSON.stringify(body));
}

export { CORE_ROUTE_PREFIXES, isCoreRoutePath };
