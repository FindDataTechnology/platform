#!/usr/bin/env node
// ── shadcn registry items for facet-components ───────────────────────────────
//
//   node packages/facet-components/scripts/build-registry.mjs           # write
//   node packages/facet-components/scripts/build-registry.mjs --check   # compare only
//
// 产出 `registry/index.json`（shadcn registry 目录，可被 components.json 的
// `registries` 指向）与每项一条 `registry/<name>.json`（registry-item，含 files 的
// 内联 content，因此静态托管即可 `npx shadcn add <url>` 安装）。
//
// 四条不变量（`scripts/check-registry.mjs` 逐条验）：
//   1. 每条 item 必有 name/type/files/dependencies/cssVars，且 files[].path 在仓里
//      真实存在、content 与磁盘逐字一致；
//   2. registryDependencies 只指向本 registry 里存在的 item（由源码相对 import 求
//      跨目录依赖得到，不手写）；
//   3. capability-index.json 的每个组件 id 都被某条 item 的 capabilityIds 覆盖；
//   4. `src/styles.css` 的每个 Layer 2 分节都在 SECTION_OWNERS 里有归属，且归属表
//      不残留已消失的分节——否则该分节的 --fc-* 变量不落进任何 item 的 cssVars，
//      消费仓装完组件后变量无处可来（静默，不会报错）。
//
// 生成物是**派生物**：源码改了不重跑本脚本，`node scripts/check-registry.mjs` 报
// stale。这也是本仓「生成物与源漂移」的既有判据形态（同 design-lint 棘轮）。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PACKAGE_ROOT = path.resolve(HERE, "..");
export const REGISTRY_DIR = path.join(PACKAGE_ROOT, "registry");
export const INDEX_PATH = path.join(REGISTRY_DIR, "index.json");

/** shadcn registry: 条目类型白名单（只列本库真会产出的）。 */
export const ITEM_TYPES = ["registry:theme", "registry:lib", "registry:ui"];

/**
 * 条目定义。`dirs` 为整目录纳入；`files` 为逐文件纳入（互斥使用）。
 * `capabilityIds` 指向 `schemas/capability-index.json` 的组件 id —— 一个 item 可以
 * 覆盖多个能力（KPIRow 与 DashboardGrid 同目录、同一个入口导出）。
 */
export const ITEMS = [
  {
    name: "facet-theme",
    type: "registry:theme",
    title: "Facet theme variables",
    description:
      "The appearance contract: every --fc-* CSS variable declared on :root, semantic layer and component layer, in one stylesheet.",
    files: ["src/styles.css"],
    capabilityIds: [],
  },
  {
    name: "facet-internal",
    type: "registry:lib",
    title: "Facet internal primitives",
    description:
      "Shared internals the paradigm components import: button, icons, dom helpers, focus/portal interaction, motion and shared types.",
    dirs: ["src/internal"],
    capabilityIds: [],
  },
  {
    name: "data-table",
    type: "registry:ui",
    dirs: ["src/data-table"],
    capabilityIds: ["data-table"],
  },
  {
    name: "master-detail",
    type: "registry:ui",
    dirs: ["src/master-detail"],
    capabilityIds: ["master-detail"],
  },
  {
    name: "form-dialog",
    type: "registry:ui",
    dirs: ["src/form-dialog"],
    capabilityIds: ["form-dialog"],
  },
  {
    name: "filter-bar",
    type: "registry:ui",
    dirs: ["src/filter-bar"],
    capabilityIds: ["filter-bar"],
  },
  {
    name: "dashboard-grid",
    type: "registry:ui",
    dirs: ["src/dashboard-grid"],
    capabilityIds: ["dashboard-grid", "kpi-row"],
  },
  {
    name: "ui-states",
    type: "registry:ui",
    dirs: ["src/ui-states"],
    capabilityIds: ["ui-states"],
  },
  {
    name: "data-hooks",
    type: "registry:lib",
    dirs: ["src/data-hooks"],
    capabilityIds: ["data-hooks"],
  },
  {
    name: "tanstack-query-adapter",
    type: "registry:lib",
    files: ["src/adapters/tanstack-query.ts"],
    capabilityIds: ["tanstack-query-adapter"],
  },
];

/**
 * `src/styles.css` 的 Layer 2 分节 → 归属 item。新分节不在表里就抛错：逼作者
 * 显式声明归属，而不是让 cssVars 静默漏掉一段。
 */
export const SECTION_OWNERS = {
  "ui-states": ["ui-states"],
  menu: ["ui-states"],
  "data-table": ["data-table"],
  "filter-bar": ["filter-bar"],
  "form-dialog": ["form-dialog"],
  dialog: ["form-dialog", "ui-states"],
  "master-detail": ["master-detail"],
  "dashboard-grid + KPI": ["dashboard-grid"],
};

/** shadcn 视作宿主自带的 import：不进 dependencies。 */
const HOST_PROVIDED = new Set(["react", "react-dom", "react-dom/client"]);

/** 解析只读：styles.css 的 Layer 1 与 Layer 2 变量表。 */
export function parseStyleVars(css) {
  const layer1 = {};
  const layer2 = {};
  let section = null;
  for (const line of css.split("\n")) {
    const marker = line.match(/Layer 2:\s*(.*?)\s*─+/);
    if (marker) {
      section = marker[1].trim();
      layer2[section] ??= {};
      continue;
    }
    // 顶层 `}` 收掉 :root 块：其后的声明（如 @media 里的 motion 覆写）回 Layer 1。
    if (line.trim() === "}") {
      section = null;
      continue;
    }
    const decl = line.match(/^\s*(--[A-Za-z0-9-]+):\s*(.+?);\s*$/);
    if (!decl) continue;
    const target = section ? layer2[section] : layer1;
    target[decl[1]] = decl[2];
  }
  return { layer1, layer2 };
}

/**
 * Layer 2 分节 ↔ 归属表的完整性（两个方向都查）：
 *   - `unowned`：styles.css 里出现但 SECTION_OWNERS 没登记的分节——它的变量会被
 *     静默丢掉，不落进任何 item 的 cssVars；
 *   - `stale-owner`：SECTION_OWNERS 登记了但 styles.css 里已不存在的分节——分节
 *     改名/删除后归属表没跟上，后续同名分节再出现会继承一份错归属。
 * `sectionOwners` 可注入，便于负例构造。
 */
export function sectionOwnershipIssues(vars, sectionOwners = SECTION_OWNERS) {
  const sections = Object.keys(vars?.layer2 ?? {});
  const issues = [];
  for (const section of sections) {
    if (!(section in sectionOwners)) issues.push({ kind: "unowned", section });
  }
  for (const section of Object.keys(sectionOwners)) {
    if (!sections.includes(section)) issues.push({ kind: "stale-owner", section });
  }
  return issues.sort((a, b) => (a.section < b.section ? -1 : a.section > b.section ? 1 : 0));
}

/** 逐文件内容（posix 相对路径 → 文本），供依赖/内容收集。 */
function readFileText(root, relPath) {
  return fs.readFileSync(path.join(root, relPath), "utf8");
}

/** 目录下按名字排序的全部源文件（posix 相对路径）。 */
function filesUnder(root, relDir) {
  const out = [];
  const walk = (rel) => {
    for (const entry of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const child = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else if (/\.(ts|tsx|css)$/.test(entry.name)) out.push(child);
    }
  };
  walk(relDir);
  return out.sort();
}

/** 一个文件里的 import 说明符（`from "x"` 与裸 `import "x"` 两种写法）。 */
export function importSpecifiers(text) {
  const specs = new Set();
  for (const m of text.matchAll(/from\s*["']([^"']+)["']/g)) specs.add(m[1]);
  for (const m of text.matchAll(/import\s*["']([^"']+)["']/g)) specs.add(m[1]);
  return [...specs];
}

const RESOLVE_SUFFIXES = ["", ".ts", ".tsx", ".js", ".css", "/index.ts", "/index.tsx"];

/** 把相对 import 解析成包内文件（posix）；解析不到返回 null。 */
export function resolveImport(root, fromPath, spec) {
  const base = path.posix.join(path.posix.dirname(fromPath), spec);
  for (const suffix of RESOLVE_SUFFIXES) {
    const candidate = base + suffix;
    if (fs.existsSync(path.join(root, candidate))) return candidate;
  }
  return null;
}

/** 文件 → 归属 item（按 ITEMS 的 dirs/files 前缀）；无归属返回 null。 */
export function itemOwners(items = ITEMS, root = PACKAGE_ROOT) {
  const owner = new Map();
  for (const item of items) {
    const paths = item.files ?? [];
    for (const rel of paths) owner.set(rel, item.name);
    for (const dir of item.dirs ?? []) {
      for (const rel of filesUnder(root, dir)) owner.set(rel, item.name);
    }
  }
  return owner;
}

/** item → 它自己的文件清单（posix）。 */
function ownFiles(root, item) {
  const files = [...(item.files ?? [])];
  for (const dir of item.dirs ?? []) files.push(...filesUnder(root, dir));
  return files.sort();
}

/**
 * 文件在消费仓里的落点。非 theme 条目保持 `src/` 下的相对结构（`src/a/b.tsx` →
 * `components/facet/a/b.tsx`），否则跨条目 import（`../internal/types`）在 vendored
 * 之后解析不到——这正是「装完编译不过」的隐性坑。
 */
function targetOf(item, relPath) {
  if (item.type === "registry:theme") return "styles/facet-components.css";
  return path.posix.join("components/facet", relPath.replace(/^src\//, ""));
}

/** 文件条目类型：theme 的 css 作为普通文件，其余随 item 类型走。 */
function fileTypeOf(item, relPath) {
  if (item.type === "registry:theme" || relPath.endsWith(".css")) return "registry:file";
  return item.type === "registry:ui" ? "registry:component" : "registry:lib";
}

/** 组 cssVars：item 拥有的 Layer 2 分节 + theme 的全量。 */
function cssVarsFor(item, vars) {
  if (item.type === "registry:theme") {
    const all = { ...vars.layer1 };
    for (const section of Object.keys(vars.layer2)) Object.assign(all, vars.layer2[section]);
    return { light: all };
  }
  const owned = {};
  for (const [section, names] of Object.entries(SECTION_OWNERS)) {
    if (!names.includes(item.name)) continue;
    Object.assign(owned, vars.layer2[section] ?? {});
  }
  return Object.keys(owned).length ? { light: owned } : {};
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

/**
 * 纯生成：不写盘，返回 { relPath → 文本 }（registry/ 下全部文件，含 index.json）。
 * `scripts/check-registry.mjs` 复用它做 stale 判据。
 */
export function buildRegistry({ root = PACKAGE_ROOT, items = ITEMS } = {}) {
  const pkg = readJson(path.join(root, "package.json"));
  const capabilityIndex = readJson(path.join(root, "schemas", "capability-index.json"));
  const vars = parseStyleVars(readFileText(root, "src/styles.css"));
  const owners = itemOwners(items, root);

  const capabilityById = new Map(capabilityIndex.components.map((c) => [c.id, c]));

  const built = items.map((item) => {
    const capability = item.capabilityIds.length
      ? capabilityById.get(item.capabilityIds[0])
      : undefined;
    const title = item.title ?? capability?.name ?? item.name;
    const description =
      item.description ?? capability?.description ?? `facet-components ${item.name}`;

    const own = ownFiles(root, item);
    const registryDependencies = new Set();
    const dependencies = new Set();

    for (const rel of own) {
      for (const spec of importSpecifiers(readFileText(root, rel))) {
        if (spec.startsWith(".")) {
          const resolved = resolveImport(root, rel, spec);
          const owner = resolved ? owners.get(resolved) : undefined;
          if (owner && owner !== item.name) registryDependencies.add(owner);
          continue;
        }
        if (HOST_PROVIDED.has(spec) || spec.startsWith("node:") || spec.startsWith("/")) continue;
        dependencies.add(spec);
      }
    }

    // 主题变量是所有条目的共同前提：安装任何一件都得先有 --fc-* 变量。
    if (item.name !== "facet-theme") registryDependencies.add("facet-theme");

    const order = items.map((i) => i.name);
    const sortedRegistryDeps = [...registryDependencies].sort(
      (a, b) => order.indexOf(a) - order.indexOf(b),
    );

    return {
      name: item.name,
      type: item.type,
      title,
      description,
      version: pkg.version,
      dependencies: [...dependencies].sort(),
      registryDependencies: sortedRegistryDeps,
      capabilityIds: [...item.capabilityIds],
      cssVars: cssVarsFor(item, vars),
      files: own.map((rel) => ({
        path: rel,
        type: fileTypeOf(item, rel),
        target: targetOf(item, rel),
        content: readFileText(root, rel),
      })),
    };
  });

  const out = new Map();

  const index = {
    $schema: "https://ui.shadcn.com/schema/registry.json",
    name: "facet-components",
    homepage: "https://github.com/FindDataTechnology/paas/tree/main/packages/facet-components",
    version: pkg.version,
    items: built.map((item) => ({
      name: item.name,
      type: item.type,
      title: item.title,
      description: item.description,
      version: item.version,
      dependencies: item.dependencies,
      registryDependencies: item.registryDependencies,
      capabilityIds: item.capabilityIds,
      cssVars: item.cssVars,
      files: item.files.map(({ path: p, type, target }) => ({ path: p, type, target })),
    })),
  };
  out.set("registry/index.json", `${JSON.stringify(index, null, 2)}\n`);

  for (const item of built) {
    const payload = {
      $schema: "https://ui.shadcn.com/schema/registry-item.json",
      ...item,
    };
    out.set(`registry/${item.name}.json`, `${JSON.stringify(payload, null, 2)}\n`);
  }

  return out;
}

/** 写盘或检查漂移。返回 { stale: string[], written: string[] }。 */
export function materialize({ root = PACKAGE_ROOT, write = true } = {}) {
  const want = buildRegistry({ root });
  const stale = [];
  const written = [];

  for (const [rel, text] of want) {
    const abs = path.join(root, rel);
    if (fs.existsSync(abs) && fs.readFileSync(abs, "utf8") === text) continue;
    stale.push(rel);
    if (write) {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, text);
      written.push(rel);
    }
  }

  // 条目被删/改名后残留的 JSON 也算漂移。
  const registryDir = path.join(root, "registry");
  if (fs.existsSync(registryDir)) {
    for (const name of fs.readdirSync(registryDir)) {
      if (!name.endsWith(".json")) continue;
      const rel = `registry/${name}`;
      if (want.has(rel)) continue;
      stale.push(rel);
      if (write) {
        fs.rmSync(path.join(root, rel));
        written.push(`-${rel}`);
      }
    }
  }

  return { stale, written };
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  const checkOnly = process.argv.includes("--check");

  // 未归属分节先拦：写盘之后才发现就等于把一段变量静默丢了。
  const issues = sectionOwnershipIssues(
    parseStyleVars(readFileText(PACKAGE_ROOT, "src/styles.css")),
  );
  if (issues.length) {
    for (const issue of issues) {
      console.error(
        issue.kind === "unowned"
          ? `section-unowned ${issue.section}: src/styles.css 的 Layer 2 分节在 SECTION_OWNERS 里没有归属项`
          : `section-owner-stale ${issue.section}: SECTION_OWNERS 指向的分节在 src/styles.css 里已不存在`,
      );
    }
    console.error(
      `\nregistry 未生成：先补/修 build-registry.mjs 的 SECTION_OWNERS（${issues.length} 条）`,
    );
    process.exit(1);
  }

  const { stale, written } = materialize({ write: !checkOnly });
  if (checkOnly) {
    if (stale.length) {
      console.error(`registry stale（源码变了没重跑 build-registry）：${stale.join(", ")}`);
      process.exit(1);
    }
    console.log("registry in sync");
  } else {
    console.log(`registry written: ${written.length} file(s)`);
    for (const rel of written) console.log(`  ${rel}`);
  }
}
