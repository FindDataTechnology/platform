// ── Plugin contribution classes (openspec: harden-plugin-supply-gates) ──────
//
// What a supplied bundle is ALLOWED to contribute to the runtime, decided by the
// platform's whitelist rather than by the bundle's own claims.
//
// The v1 rule is a finding, not a preference: the platform's only tool gate is
// keyed by MCP server name (`capByOperatorFace(scope.mcpTools, Object.keys(servers))`,
// fed from mcp.json), and plugin-native tools carry no server key —
// `plugins/list` reports bundle-level name/version/enabled and never tool names.
// So a bundle that contributes tools would sit OUTSIDE every gate we have.
// `tool` is therefore forbidden alongside the three classes that would bypass
// billing or credentials, until a name-level gate exists (design D3').
//
// Zero dependencies: the gateway and the bake step both validate with this file.

/** Classes a bundle may declare today. */
export const ALLOWED_CONTRIBUTIONS = ["skill", "ui", "service"];

/**
 * Classes that are refused, with the reason each is refused. Keeping the reason
 * next to the value is what makes the gate defensible in review: a future
 * reader has to argue with the reason, not just flip a string.
 */
export const FORBIDDEN_CONTRIBUTIONS = {
  tool: "plugin-native tools have no MCP server key, so no tool-face gate can bound them (design D3')",
  llm: "only the platform may register model routes — 萬星词元 lane + turn metering (D1)",
  credential: "a bundle may never hold or establish a platform credential channel (D4)",
  channel: "outbound channel processes are operator infrastructure, not a bundle's to start",
};

const MAX_CONTRIBUTIONS = 4;

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/**
 * Validate one supply-whitelist entry's contribution declaration.
 *
 * @param {unknown} entry  { name|id, version?, contributes[] }
 * @param {string} [at]   field path used in error messages
 * @returns {{error: string, entry?: string}[]}
 */
export function validateContributionDeclaration(entry, at = "supply entry") {
  const errors = [];
  if (!isPlainObject(entry)) {
    errors.push({ error: "supply entry must be an object", entry: at });
    return errors;
  }
  const name = typeof entry.name === "string" ? entry.name : typeof entry.id === "string" ? entry.id : "";
  if (!name) errors.push({ error: "supply entry needs a name (bundle package name)", entry: at });

  const contributes = entry.contributes;
  if (!Array.isArray(contributes) || contributes.length === 0) {
    // Missing declaration is NOT "assume harmless": an undeclared bundle has
    // not been reviewed for what it adds, and the whitelist is an act of review.
    errors.push({ error: "contributes must be a non-empty array of contribution classes", entry: `${at}.contributes` });
    return errors;
  }
  if (contributes.length > MAX_CONTRIBUTIONS) {
    errors.push({ error: `contributes accepts at most ${MAX_CONTRIBUTIONS} classes`, entry: `${at}.contributes` });
  }

  const seen = new Set();
  for (const cls of contributes) {
    if (typeof cls !== "string" || !cls) {
      errors.push({ error: "contribution class must be a non-empty string", entry: `${at}.contributes` });
      continue;
    }
    if (seen.has(cls)) {
      errors.push({ error: `contribution class '${cls}' is declared twice`, entry: `${at}.contributes` });
      continue;
    }
    seen.add(cls);
    if (Object.hasOwn(FORBIDDEN_CONTRIBUTIONS, cls)) {
      errors.push({ error: `contribution class '${cls}' is not allowed: ${FORBIDDEN_CONTRIBUTIONS[cls]}`, entry: `${at}.contributes` });
    } else if (!ALLOWED_CONTRIBUTIONS.includes(cls)) {
      errors.push({
        error: `unknown contribution class '${cls}' (allowed: ${ALLOWED_CONTRIBUTIONS.join(", ")})`,
        entry: `${at}.contributes`,
      });
    }
  }
  return errors;
}

/**
 * Validate a whole supply list: { bundles: [ ... ] }.
 * A missing/absent list is an honest empty supply, not an error.
 */
export function validateSupplyManifest(doc) {
  if (doc === undefined || doc === null) return [];
  if (!isPlainObject(doc)) return [{ error: "supply manifest must be an object", entry: "" }];
  const bundles = doc.bundles;
  if (bundles === undefined || bundles === null) return [];
  if (!Array.isArray(bundles)) return [{ error: "bundles must be an array", entry: "bundles" }];
  const errors = [];
  const names = new Set();
  bundles.forEach((entry, i) => {
    const at = `bundles[${i}]`;
    errors.push(...validateContributionDeclaration(entry, at));
    const name = entry && (entry.name ?? entry.id);
    if (typeof name === "string" && name) {
      if (names.has(name)) errors.push({ error: `bundle '${name}' is listed twice`, entry: at });
      names.add(name);
    }
  });
  return errors;
}

/** The classes a bundle is permitted to exercise, or null when it declared none. */
export function allowedClassesOf(entry) {
  const declared = Array.isArray(entry?.contributes) ? entry.contributes : [];
  return declared.filter((cls) => ALLOWED_CONTRIBUTIONS.includes(cls));
}

// ── facetPlugin 段（openspec: facet-plugin-host，ADR-0007）────────────────────
//
// ADR-0007 的裁定是「同一份核心 + 不同的插件清单」：本地与线上跑同 tag 的同一
// 份 facet-core，差异只由「装了哪些插件、哪些 enabled」表达。这条裁定只有在**声
// 明本身可校验**时才成立——否则「清单」又会退化成运行期的 if。
//
// 本段只定义声明的形状与白名单；装载、启停、审计归 facet/plugin-host.js。分成
// 两处是刻意的：发布机没有插件宿主，但发布机必须能拒绝一份谎报的声明（同样的
// 分工理由，见文件头 supply 校验的说明）。
//
// 与 validateContributionDeclaration 的关系：contributes 的纪律只有一套，本函数
// 把 entry 直接交给它，因此 `tool` 仍然带着既有理由被拒（无具名工具闸）。将来要
// 松也只松一处，不会裂成两份真源。
//
// 零依赖：这个文件继续不 import 任何东西（它是发布闸与装载闸共用的唯一一份）。

/** plugin id：kebab-case。首段必须是字母——数字/短横开头的 id 解析出来也有歧义。 */
export const FACET_PLUGIN_ID_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
export const FACET_PLUGIN_ID_MAX = 32;

/**
 * 已被核心或 SPA 外壳占用的**首段**路径名。
 *
 * 插件路由必须落在 `/<pluginId>/` 下（见 pluginOwnsPath），所以「id 与占用名相
 * 同」就是「插件路由落进别人的命名空间」的唯一入口——在这里堵住比在装载时逐条
 * 比路由表可靠：路由表会随核心演进漂移，首段不会。
 */
export const RESERVED_PLUGIN_IDS = Object.freeze([
  // 核心 HTTP 面
  "api",
  "auth",
  "health",
  "whoami",
  // 机器面与生成物族（unify-supply-spine-lineage D3）
  "llms",
  "robots",
  "catalog",
  "marketplace",
  "generated",
  "materials",
  // SPA 外壳自己的顶层视图
  "packs",
  "pack",
  "market",
  "settings",
  "studio",
  "board",
  "fleets",
  "fleet",
  "login",
  "logout",
  "docs",
  "assets",
  "static",
  "web",
  "admin",
  "session",
]);

/** 声明允许的键。多余的键点名拒绝——被静默丢掉的一条声明，作者以为它生效了。 */
export const FACET_PLUGIN_KEYS = Object.freeze(["id", "provides", "contributes", "requires"]);
export const FACET_PLUGIN_PROVIDES_KEYS = Object.freeze(["routes", "surfaces", "exec"]);

/**
 * 执行形态的闭集：单机 spawn（local）与集群调度（k8s）。新增一种形态 = 新增一个
 * 插件 + 这里加一个值；MUST NOT 在核心里长出一个功能级分支去认它。
 */
export const FACET_EXEC_KINDS = Object.freeze(["local", "k8s"]);

/**
 * 核心自己拥有的路由前缀。插件不得在其下挂任何东西（spec: 核心与插件的边界）。
 * 以 `/` 结尾的是前缀；没有结尾 `/` 的是精确路径（`/healthz` 不等于 `/health`）。
 */
export const CORE_ROUTE_PREFIXES = Object.freeze([
  "/api/",
  "/auth/",
  "/health",
  "/llms.txt",
  "/llms-full.txt",
  "/catalog.json",
  "/robots.txt",
  "/marketplace.json",
  "/generated/",
  "/materials/",
]);

const MAX_FACET_ROUTES = 16;
const MAX_FACET_SURFACES = 8;
const MAX_FACET_PATH_CHARS = 128;
const MAX_FACET_SURFACE_CHARS = 64;

/**
 * True when `path` names `/<id>` or lives under it.
 *
 * The only wildcard allowed is a trailing `/*`, and it is a *declaration* of a
 * whole subtree, not a glob the router has to interpret: `/audit/*` covers
 * `/audit` and `/audit/…`.
 */
export function pluginOwnsPath(id, routePath) {
  if (typeof id !== "string" || !id || typeof routePath !== "string") return false;
  const bare = routePath.endsWith("/*") ? routePath.slice(0, -2) : routePath;
  return bare === `/${id}` || bare.startsWith(`/${id}/`);
}

/** True when `path` is inside a namespace the core already answers. */
export function isCoreRoutePath(path, prefixes = CORE_ROUTE_PREFIXES) {
  const p = typeof path === "string" ? path : "";
  if (!p) return false;
  return prefixes.some((prefix) => (prefix.endsWith("/") ? p.startsWith(prefix) : p === prefix));
}

// ── semver（够用的子集，不引依赖）──────────────────────────────────────────
//
// 只实现「判一个版本在不在范围里」，且**只认自己实现过的算子**：不认识的写法返
// 回 null，由调用方点名拒绝。猜一个范围的含义比拒绝它危险得多——猜错会让一个要
// 求新核的插件在旧核上装上去，然后在运行期以别的方式坏掉。

/** `1`、`1.2`、`1.2.3`、`1.2.3-rc.1`、`v1.2.3`；缺段补 0。 */
export function parseVersion(raw) {
  if (typeof raw !== "string") return null;
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(raw.trim());
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2] ?? 0),
    patch: Number(m[3] ?? 0),
    pre: m[4] ? m[4].split(".") : [],
  };
}

/** semver 2.0.0 的先后序：prerelease 低于同版正式版。 */
export function compareVersions(a, b) {
  for (const key of ["major", "minor", "patch"]) {
    if (a[key] !== b[key]) return a[key] < b[key] ? -1 : 1;
  }
  if (a.pre.length === 0 && b.pre.length === 0) return 0;
  if (a.pre.length === 0) return 1;
  if (b.pre.length === 0) return -1;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i += 1) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const numericX = /^\d+$/.test(x);
    const numericY = /^\d+$/.test(y);
    if (numericX && numericY) {
      if (Number(x) !== Number(y)) return Number(x) < Number(y) ? -1 : 1;
    } else if (numericX) {
      return -1; // 数字标识低于字母标识
    } else if (numericY) {
      return 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

function parseComparator(token) {
  const m = /^(>=|<=|==|>|<|=|\^|~)?\s*(.+)$/.exec(String(token).trim());
  if (!m) return null;
  const version = parseVersion(m[2]);
  if (!version) return null;
  return { op: m[1] === "==" ? "=" : m[1] ?? "=", version };
}

/**
 * 解析一个核心版本范围。返回「OR of AND」的算子数组；语法不认识返回 null。
 *
 * `*` 是恒真（空 AND 分支）；空格是 AND；`||` 是 OR。
 */
export function parseCoreRange(range) {
  if (typeof range !== "string" || !range.trim()) return null;
  const text = range.trim();
  if (text === "*") return [[]];
  const branches = [];
  for (const orPart of text.split("||")) {
    const tokens = orPart.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return null;
    const comparators = [];
    for (const token of tokens) {
      const parsed = parseComparator(token);
      if (!parsed) return null;
      comparators.push(parsed);
    }
    branches.push(comparators);
  }
  return branches.length > 0 ? branches : null;
}

function comparatorHolds(version, { op, version: target }) {
  const order = compareVersions(version, target);
  switch (op) {
    case ">=":
      return order >= 0;
    case "<=":
      return order <= 0;
    case ">":
      return order > 0;
    case "<":
      return order < 0;
    case "=":
      return order === 0;
    case "^": {
      // ^1.2.3 → >=1.2.3 <2.0.0；^0.2.3 → >=0.2.3 <0.3.0；^0.0.3 → =0.0.3
      if (order < 0) return false;
      if (target.major > 0) return version.major === target.major;
      if (target.minor > 0) return version.major === 0 && version.minor === target.minor;
      return version.major === 0 && version.minor === 0 && version.patch === target.patch;
    }
    case "~": {
      // ~1.2.3 → >=1.2.3 <1.3.0
      if (order < 0) return false;
      return version.major === target.major && version.minor === target.minor;
    }
    default:
      return false;
  }
}

/** 版本是否落在范围内。任一输入不可解析即 false（不猜）。 */
export function satisfiesCoreRange(version, range) {
  const v = parseVersion(version);
  const branches = parseCoreRange(range);
  if (!v || !branches) return false;
  return branches.some((comparators) => comparators.every((c) => comparatorHolds(v, c)));
}

// ── 声明校验 ───────────────────────────────────────────────────────────────

/**
 * Validate one `facetPlugin` declaration.
 *
 * Three negatives are load-bearing and each fails on its own (spec scenarios):
 *   · a route with no own prefix (`/api/tide` under id `tide`) → named conflict;
 *   · a `tool` contribution → refused with the existing reason;
 *   · an id that would claim a core namespace (`api`) → refused.
 *
 * @param {unknown} entry
 * @param {{ at?: string, coreRoutes?: readonly string[] }} [options]
 * @returns {{ error: string, entry: string }[]}
 */
export function validateFacetPlugin(entry, { at = "facetPlugin", coreRoutes = CORE_ROUTE_PREFIXES } = {}) {
  const errors = [];
  if (!isPlainObject(entry)) {
    errors.push({ error: "facetPlugin must be an object of { id, provides, contributes, requires? }", entry: at });
    return errors;
  }

  for (const key of Object.keys(entry)) {
    if (!FACET_PLUGIN_KEYS.includes(key)) {
      errors.push({
        error: `facetPlugin has unknown key '${key}' (only ${FACET_PLUGIN_KEYS.join(", ")})`,
        entry: `${at}.${key}`,
      });
    }
  }

  const id = typeof entry.id === "string" ? entry.id.trim() : "";
  if (!id) {
    errors.push({ error: "facetPlugin.id is required (kebab-case, e.g. 'audit')", entry: `${at}.id` });
  } else if (!FACET_PLUGIN_ID_RE.test(id) || id.length > FACET_PLUGIN_ID_MAX) {
    errors.push({
      error: `facetPlugin.id must be kebab-case [a-z][a-z0-9-]*, at most ${FACET_PLUGIN_ID_MAX} chars (got '${id}')`,
      entry: `${at}.id`,
    });
  } else if (RESERVED_PLUGIN_IDS.includes(id)) {
    errors.push({
      error: `facetPlugin.id '${id}' would claim '/${id}/', which the core or the SPA shell already owns — pick another id`,
      entry: `${at}.id`,
    });
  }

  const provides = entry.provides;
  if (!isPlainObject(provides)) {
    errors.push({
      error: "facetPlugin.provides is required ({ routes?, surfaces?, exec? } — at least one)",
      entry: `${at}.provides`,
    });
  } else {
    for (const key of Object.keys(provides)) {
      if (!FACET_PLUGIN_PROVIDES_KEYS.includes(key)) {
        errors.push({
          error: `facetPlugin.provides has unknown key '${key}' (only ${FACET_PLUGIN_PROVIDES_KEYS.join(", ")})`,
          entry: `${at}.provides.${key}`,
        });
      }
    }
    if (provides.routes === undefined && provides.surfaces === undefined && provides.exec === undefined) {
      errors.push({
        error: "facetPlugin.provides declares nothing (routes/surfaces/exec are all absent)",
        entry: `${at}.provides`,
      });
    }
    errors.push(...validateRoutes(provides.routes, { at: `${at}.provides.routes`, id, coreRoutes }));
    errors.push(...validateSurfaces(provides.surfaces, { at: `${at}.provides.surfaces`, id }));
    errors.push(...validateExec(provides.exec, { at: `${at}.provides.exec` }));
  }

  // contributes：交给既有纪律，不在第二处重写白名单。
  errors.push(...validateContributionDeclaration({ name: id || "facet-plugin", contributes: entry.contributes }, at));

  if (entry.requires !== undefined) {
    if (!isPlainObject(entry.requires)) {
      errors.push({ error: "facetPlugin.requires must be an object of { core? }", entry: `${at}.requires` });
    } else {
      for (const key of Object.keys(entry.requires)) {
        if (key !== "core") {
          errors.push({ error: `facetPlugin.requires has unknown key '${key}' (only core)`, entry: `${at}.requires.${key}` });
        }
      }
      const core = entry.requires.core;
      if (core !== undefined) {
        if (typeof core !== "string" || !core.trim()) {
          errors.push({ error: "facetPlugin.requires.core must be a semver range string", entry: `${at}.requires.core` });
        } else if (parseCoreRange(core) === null) {
          errors.push({
            error:
              `facetPlugin.requires.core '${core}' is not a range this host understands ` +
              "(supported: >=, >, <=, <, =, ^, ~, '*'; space = AND, '||' = OR)",
            entry: `${at}.requires.core`,
          });
        }
      }
    }
  }

  return errors;
}

function validateRoutes(routes, { at, id, coreRoutes }) {
  if (routes === undefined) return [];
  if (!Array.isArray(routes) || routes.length === 0 || routes.length > MAX_FACET_ROUTES) {
    return [{ error: `facetPlugin.provides.routes must be a non-empty array of at most ${MAX_FACET_ROUTES} paths`, entry: at }];
  }
  const errors = [];
  const seen = new Set();
  routes.forEach((route, index) => {
    const atRoute = `${at}[${index}]`;
    if (typeof route !== "string" || !route.startsWith("/") || route.length > MAX_FACET_PATH_CHARS) {
      errors.push({ error: "route must be an absolute path string starting with '/'", entry: atRoute });
      return;
    }
    if (route.includes("*") && !route.endsWith("/*")) {
      errors.push({ error: `route '${route}' may only carry a trailing '*' wildcard`, entry: atRoute });
      return;
    }
    if (!id || !pluginOwnsPath(id, route)) {
      // The spec's negative: `/api/tide` under id `tide` — no own prefix, and it
      // lands inside a namespace the core already answers. Name BOTH facts.
      const core = isCoreRoutePath(route, coreRoutes) ? " and it falls inside a core route namespace" : "";
      errors.push({
        error: `route '${route}' is outside this plugin's namespace '/${id || "<id>"}/'${core} — a plugin may only mount under its own id`,
        entry: atRoute,
      });
      return;
    }
    if (seen.has(route)) {
      errors.push({ error: `route '${route}' is declared twice`, entry: atRoute });
      return;
    }
    seen.add(route);
  });
  return errors;
}

function validateSurfaces(surfaces, { at, id }) {
  if (surfaces === undefined) return [];
  if (!Array.isArray(surfaces) || surfaces.length === 0 || surfaces.length > MAX_FACET_SURFACES) {
    return [{ error: `facetPlugin.provides.surfaces must be a non-empty array of at most ${MAX_FACET_SURFACES} names`, entry: at }];
  }
  const errors = [];
  const seen = new Set();
  surfaces.forEach((surface, index) => {
    const atSurface = `${at}[${index}]`;
    if (typeof surface !== "string" || !surface || surface.length > MAX_FACET_SURFACE_CHARS) {
      errors.push({ error: "surface must be a non-empty name of at most 64 chars", entry: atSurface });
      return;
    }
    // Surface names are UI-facing identities, not paths: `<id>` itself,
    // `<id>-…` or `<id>/…`. Anything else is another plugin's face.
    const owns = Boolean(id) && (surface === id || surface.startsWith(`${id}-`) || surface.startsWith(`${id}/`));
    if (!owns) {
      errors.push({
        error: `surface '${surface}' is outside this plugin's namespace (must be '${id || "<id>"}', '${id || "<id>"}-…' or '${id || "<id>"}/…')`,
        entry: atSurface,
      });
      return;
    }
    if (seen.has(surface)) {
      errors.push({ error: `surface '${surface}' is declared twice`, entry: atSurface });
      return;
    }
    seen.add(surface);
  });
  return errors;
}

function validateExec(exec, { at }) {
  if (exec === undefined) return [];
  // spec delta 写 `exec?: string[]`，proposal 写 `exec?: "local"|"k8s"`。两种写
  // 法都收，归一成数组——两个文档差一个字符就整条红，是纪律的噪音不是纪律。
  const list = Array.isArray(exec) ? exec : [exec];
  if (list.length === 0 || list.length > FACET_EXEC_KINDS.length) {
    return [{ error: `facetPlugin.provides.exec must declare 1-${FACET_EXEC_KINDS.length} execution kinds`, entry: at }];
  }
  const errors = [];
  const seen = new Set();
  for (const kind of list) {
    if (typeof kind !== "string" || !kind) {
      errors.push({ error: "execution kind must be a non-empty string", entry: at });
      continue;
    }
    if (!FACET_EXEC_KINDS.includes(kind)) {
      errors.push({
        error: `unknown execution kind '${kind}' (known: ${FACET_EXEC_KINDS.join(", ")}; a new kind is a new plugin + a new value here)`,
        entry: at,
      });
      continue;
    }
    if (seen.has(kind)) errors.push({ error: `execution kind '${kind}' is declared twice`, entry: at });
    seen.add(kind);
  }
  return errors;
}

/** 归一后的执行形态：`"local"` 与 `["local"]` 同义。 */
export function execKindsOf(entry) {
  const exec = entry?.provides?.exec;
  if (exec === undefined || exec === null) return [];
  return Array.isArray(exec) ? exec.filter((k) => typeof k === "string") : [exec];
}

/** `requires.core` 是否被本核心满足。未声明 = 不设门槛；核心版本未知 = 说不清，拒。 */
export function coreVersionSatisfied(entry, coreVersion) {
  const range = entry?.requires?.core;
  if (range === undefined || range === null || range === "") return { ok: true };
  if (typeof coreVersion !== "string" || !coreVersion) {
    // 「不知道自己是哪版」不等于「满足」。猜一次满足，就会让要求新核的插件在旧
    // 核上装上去，然后在运行期以别的方式坏掉——那种坏法没人能查。
    return { ok: false, error: `plugin requires core '${range}' but this host does not know its own core version` };
  }
  if (!satisfiesCoreRange(coreVersion, range)) {
    return { ok: false, error: `plugin requires core '${range}' but this core is '${coreVersion}'` };
  }
  return { ok: true };
}
