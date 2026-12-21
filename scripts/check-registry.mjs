#!/usr/bin/env node
// ── facet-components registry gate ───────────────────────────────────────────
//
//   node scripts/check-registry.mjs            # 判据：registry 完整、与源码同步
//   node scripts/check-registry.mjs --self-test  # 闸本身的负例（node --test）
//
// 判据分三组，任何一组红都非零退出并逐条点名：
//   ① 条目形状：每条 registry item 必有 name/type/title/description/files/
//      dependencies/registryDependencies/cssVars；files[].path 在仓里存在且
//      content 与磁盘逐字一致；type 在白名单里。
//   ② 图一致：registryDependencies 只指向本 registry 内存在的条目；
//      capability-index.json 的每个组件 id 都被某条 item 的 capabilityIds 覆盖。
//   ③ 派生同步：registry/ 与 `build-registry.mjs` 重新生成的结果逐字一致，
//      且没有条目被删/改名后残留的孤儿 JSON。
//   ④ 分节归属：`src/styles.css` 的每个 Layer 2 分节都在 SECTION_OWNERS 里有归属，
//      归属表也不残留已消失的分节（否则那段变量的 cssVars 被静默丢掉）。
//
// 退出码：0 全绿 / 1 有条目违规或漂移 / 2 判不出（registry 未生成或读不到）。
//
// 负例为什么在这里：本卡的改动白名单只有 `scripts/check-registry.mjs` 一个测试
// 面（`scripts/test-*.mjs` 不在白名单，新增文件会进不了车道也提交不了）。因此
// 负例内嵌成本文件的 `--self-test`，由 node:test 驱动，不写出任何测试文件。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildRegistry,
  parseStyleVars,
  sectionOwnershipIssues,
  SECTION_OWNERS,
} from "../packages/facet-components/scripts/build-registry.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, "..");
export const PACKAGE_ROOT = path.join(REPO_ROOT, "packages", "facet-components");
export const REGISTRY_DIR = path.join(PACKAGE_ROOT, "registry");

const ALLOWED_ITEM_TYPES = new Set(["registry:theme", "registry:lib", "registry:ui"]);
const ALLOWED_FILE_TYPES = new Set([
  "registry:file",
  "registry:lib",
  "registry:component",
  "registry:ui",
  "registry:theme",
]);
const THEME_ITEM = "facet-theme";
const KEBAB = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const REQUIRED_ITEM_FIELDS = [
  "name",
  "type",
  "title",
  "description",
  "files",
  "dependencies",
  "registryDependencies",
  "cssVars",
];

/** 一条违规：{ code, subject, message }。`subject` 是出问题的 item / 文件。 */
function violation(code, subject, message) {
  return { code, subject, message };
}

/**
 * 纯校验：不读全局状态，一切经 model 注入，便于负例构造。
 *
 * model = {
 *   index,                     // registry/index.json 解析结果
 *   itemsByName: Map<name,item>, // registry/<name>.json 解析结果
 *   capabilityIds: string[],    // capability-index.json 的组件 id
 *   fileExists(p): boolean,    // 包内相对路径是否存在
 *   readContent(p): string|null,
 * }
 */
export function validate(model) {
  const out = [];
  const { index, itemsByName, capabilityIds } = model;

  if (!index || typeof index !== "object") {
    return [violation("index-missing", "registry/index.json", "目录文件缺失或不是对象")];
  }
  if (typeof index.name !== "string" || !index.name.trim()) {
    out.push(violation("index-name", "registry/index.json", "缺 name"));
  }
  if (!Array.isArray(index.items) || index.items.length === 0) {
    out.push(violation("index-items", "registry/index.json", "items 为空"));
    return out;
  }

  const indexNames = [];
  for (const entry of index.items) {
    if (!entry || typeof entry !== "object" || typeof entry.name !== "string" || !entry.name) {
      out.push(violation("item-name", String(entry?.name ?? "?"), "index 条目缺 name"));
      continue;
    }
    indexNames.push(entry.name);
    for (const field of REQUIRED_ITEM_FIELDS) {
      if (!(field in entry)) {
        out.push(violation(`missing-${field}`, entry.name, `index 条目缺 ${field}`));
      }
    }
    if (!Array.isArray(entry.files)) {
      out.push(violation("missing-files", entry.name, "index 条目 files 不是数组"));
      continue;
    }
    if (entry.files.length === 0) {
      out.push(violation("empty-files", entry.name, "index 条目 files 为空"));
    }
    for (const file of entry.files) {
      for (const field of ["path", "type", "target"]) {
        if (typeof file?.[field] !== "string" || !file[field]) {
          out.push(violation(`file-${field}`, entry.name, `index files 条目缺 ${field}`));
        }
      }
    }
  }

  const duplicates = indexNames.filter((name, i) => indexNames.indexOf(name) !== i);
  for (const name of new Set(duplicates)) {
    out.push(violation("duplicate-name", name, "index 里同名条目出现多次"));
  }

  for (const name of indexNames) {
    if (!KEBAB.test(name)) {
      out.push(violation("name-not-kebab", name, "name 不是 kebab-case"));
    }
    const item = itemsByName.get(name);
    if (!item) {
      out.push(violation("item-file-missing", name, `registry/${name}.json 不存在`));
      continue;
    }
    out.push(...validateItem(item, model, name));
  }

  for (const name of itemsByName.keys()) {
    if (!indexNames.includes(name)) {
      out.push(violation("orphan-item", name, `registry/${name}.json 不在 index.items 里`));
    }
  }

  const covered = new Set();
  for (const item of itemsByName.values()) {
    for (const id of item.capabilityIds ?? []) covered.add(id);
  }
  for (const id of capabilityIds ?? []) {
    if (!covered.has(id)) {
      out.push(
        violation("capability-uncovered", id, "capability-index 的组件没有任何 registry item 覆盖"),
      );
    }
  }

  return out;
}

/** 单条 registry item 的形状校验。`fallbackName` 让「缺 name」也点得名。 */
export function validateItem(item, model, fallbackName = item?.name) {
  const out = [];
  const hasName = typeof item?.name === "string" && item.name;
  const name = hasName ? item.name : String(fallbackName ?? "?");
  if (!hasName) out.push(violation("missing-name", name, "item 缺 name"));

  for (const field of REQUIRED_ITEM_FIELDS) {
    if (field === "name") continue;
    if (!(field in item)) out.push(violation(`missing-${field}`, name, `item 缺 ${field}`));
  }

  if (typeof item.type !== "string" || !ALLOWED_ITEM_TYPES.has(item.type)) {
    out.push(violation("item-type", name, `type 不在白名单：${item.type}`));
  }
  if (typeof item.title !== "string" || !item.title.trim()) {
    out.push(violation("item-title", name, "缺 title"));
  }
  if (typeof item.description !== "string" || !item.description.trim()) {
    out.push(violation("item-description", name, "缺 description"));
  }
  if (!Array.isArray(item.dependencies) || item.dependencies.some((d) => typeof d !== "string" || !d)) {
    out.push(violation("item-dependencies", name, "dependencies 必须是字符串数组"));
  }
  if (!Array.isArray(item.registryDependencies)) {
    out.push(violation("item-registryDependencies", name, "registryDependencies 必须是数组"));
  }
  if (!Array.isArray(item.capabilityIds)) {
    out.push(violation("item-capabilityIds", name, "capabilityIds 必须是数组"));
  }

  const cssVars = item.cssVars;
  if (!cssVars || typeof cssVars !== "object" || Array.isArray(cssVars)) {
    out.push(violation("item-cssVars", name, "cssVars 必须是对象"));
  } else {
    const groups = Object.keys(cssVars);
    for (const group of groups) {
      if (!["theme", "light", "dark"].includes(group)) {
        out.push(violation("cssVars-group", name, `cssVars 有未知分组 ${group}`));
      }
    }
    const total = groups.reduce((n, g) => n + Object.keys(cssVars[g] ?? {}).length, 0);
    if (item.type === "registry:theme" && total === 0) {
      out.push(violation("theme-cssVars-empty", name, "theme 条目的 cssVars 为空"));
    }
    if (total === 0 && !(item.registryDependencies ?? []).includes(THEME_ITEM)) {
      out.push(
        violation("cssVars-empty-no-theme", name, "cssVars 为空且未依赖 facet-theme，变量无处可来"),
      );
    }
    for (const [group, vars] of Object.entries(cssVars)) {
      for (const key of Object.keys(vars ?? {})) {
        if (!key.startsWith("--")) {
          out.push(violation("cssVars-key", name, `cssVars.${group} 的键不是变量名：${key}`));
        }
      }
    }
  }

  if (!Array.isArray(item.files) || item.files.length === 0) {
    out.push(violation("empty-files", name, "files 为空或不是数组"));
    return out;
  }

  for (const file of item.files) {
    const rel = file?.path;
    if (typeof rel !== "string" || !rel) {
      out.push(violation("file-path", name, "files 条目缺 path"));
      continue;
    }
    if (typeof file.type !== "string" || !ALLOWED_FILE_TYPES.has(file.type)) {
      out.push(violation("file-type", name, `${rel} 的 type 不在白名单：${file.type}`));
    }
    if (typeof file.target !== "string" || !file.target) {
      out.push(violation("file-target", name, `${rel} 缺 target`));
    } else {
      // vendored 落点必须保住 src/ 的相对结构，否则跨条目 import 解析不到。
      const expected =
        item.type === "registry:theme"
          ? "styles/facet-components.css"
          : path.posix.join("components/facet", rel.replace(/^src\//, ""));
      if (file.target !== expected) {
        out.push(
          violation("file-target-layout", name, `${rel} 的 target 应为 ${expected}，实际 ${file.target}`),
        );
      }
    }
    if (typeof file.content !== "string") {
      out.push(violation("file-content", name, `${rel} 缺内联 content`));
      continue;
    }
    if (!model.fileExists(rel)) {
      out.push(violation("file-not-found", name, `${rel} 在仓里不存在`));
      continue;
    }
    if (model.readContent(rel) !== file.content) {
      out.push(violation("file-content-drift", name, `${rel} 的 content 与磁盘不一致`));
    }
  }

  const known = new Set(model.itemsByName.keys());
  for (const dep of item.registryDependencies ?? []) {
    if (typeof dep !== "string" || !dep) {
      out.push(violation("registryDependency-value", name, "registryDependencies 含空值"));
      continue;
    }
    if (!known.has(dep)) {
      out.push(violation("registryDependency-unknown", name, `registryDependencies 指向不存在的条目 ${dep}`));
    }
  }

  return out;
}

/**
 * 派生同步：want 是 `buildRegistry()` 的结果（relPath → 文本），
 * readText 读磁盘，listRegistry 列 registry/ 下已有文件。
 */
export function staleness(want, { readText, listRegistry }) {
  const out = [];
  for (const [rel, text] of want) {
    if (readText(rel) !== text) out.push(violation("stale", rel, "与重新生成的结果不一致"));
  }
  const known = new Set(want.keys());
  for (const rel of listRegistry()) {
    if (!rel.endsWith(".json")) continue;
    if (!known.has(rel)) out.push(violation("orphan-file", rel, "生成器不再产出该文件"));
  }
  return out;
}

/**
 * ④ 分节归属违规：纯函数（vars 注入），把 build-registry 的
 * `sectionOwnershipIssues` 翻成点名可读的违规条目。
 */
export function sectionViolations(vars) {
  return sectionOwnershipIssues(vars ?? { layer2: {} }).map((issue) =>
    violation(
      issue.kind === "unowned" ? "section-unowned" : "section-owner-stale",
      `Layer 2: ${issue.section}`,
      issue.kind === "unowned"
        ? "src/styles.css 的分节在 SECTION_OWNERS 里没有归属项，其 --fc-* 变量不会进任何 item 的 cssVars"
        : "SECTION_OWNERS 指向的分节在 src/styles.css 里已不存在（分节改名/删除后归属表没跟上）",
    ),
  );
}

/** 读真实 styles.css 的变量表；文件不在返回 null（build-registry 那边会先炸）。 */
function readStyleVars() {
  const stylesPath = path.join(PACKAGE_ROOT, "src", "styles.css");
  if (!fs.existsSync(stylesPath)) return null;
  return parseStyleVars(fs.readFileSync(stylesPath, "utf8"));
}

function render(v) {
  return `${v.code} ${v.subject}: ${v.message}`;
}

async function run() {
  const indexPath = path.join(REGISTRY_DIR, "index.json");
  if (!fs.existsSync(indexPath)) {
    console.error(`judge-unavailable: ${indexPath} 不存在（先跑 build-registry.mjs）`);
    process.exit(2);
  }

  const index = JSON.parse(fs.readFileSync(indexPath, "utf8"));
  const itemsByName = new Map();
  for (const entry of index.items ?? []) {
    const file = path.join(REGISTRY_DIR, `${entry?.name}.json`);
    if (!fs.existsSync(file)) continue;
    itemsByName.set(entry.name, JSON.parse(fs.readFileSync(file, "utf8")));
  }

  const capabilityIndexPath = path.join(PACKAGE_ROOT, "schemas", "capability-index.json");
  const capabilityIds = fs.existsSync(capabilityIndexPath)
    ? JSON.parse(fs.readFileSync(capabilityIndexPath, "utf8")).components.map((c) => c.id)
    : [];

  const model = {
    index,
    itemsByName,
    capabilityIds,
    fileExists: (rel) => fs.existsSync(path.join(PACKAGE_ROOT, rel)),
    readContent: (rel) => {
      try {
        return fs.readFileSync(path.join(PACKAGE_ROOT, rel), "utf8");
      } catch {
        return null;
      }
    },
  };

  const violations = [...validate(model), ...staleness(buildRegistry(), {
    readText: (rel) => {
      try {
        return fs.readFileSync(path.join(PACKAGE_ROOT, rel), "utf8");
      } catch {
        return null;
      }
    },
    listRegistry: () =>
      fs.existsSync(REGISTRY_DIR)
        ? fs.readdirSync(REGISTRY_DIR).map((name) => `registry/${name}`).sort()
        : [],
  }), ...sectionViolations(readStyleVars())];

  if (violations.length) {
    for (const v of violations) console.error(render(v));
    console.error(`\nregistry 红：${violations.length} 条违规（items=${itemsByName.size}）`);
    process.exit(1);
  }

  const files = [...itemsByName.values()].reduce((n, item) => n + item.files.length, 0);
  console.log(
    `registry 绿：${itemsByName.size} 条 item / ${files} 个文件；capability 覆盖 ${capabilityIds.length} 个组件`,
  );
}

/** 负例：证明每条判据在坏数据上真会红。 */
export function selfTest() {
  const baseItem = () => ({
    name: "data-table",
    type: "registry:ui",
    title: "DataTable",
    description: "table",
    version: "1.0.0",
    dependencies: [],
    registryDependencies: ["facet-theme", "facet-internal"],
    capabilityIds: ["data-table"],
    cssVars: { light: { "--fc-table-bg": "var(--fc-color-surface)" } },
    files: [
      {
        path: "src/data-table/index.tsx",
        type: "registry:component",
        target: "components/facet/data-table/index.tsx",
        content: "export const x = 1;\n",
      },
    ],
  });

  const baseModel = () => {
    const item = baseItem();
    const entry = {
      name: item.name,
      type: item.type,
      title: item.title,
      description: item.description,
      dependencies: item.dependencies,
      registryDependencies: item.registryDependencies,
      capabilityIds: item.capabilityIds,
      cssVars: item.cssVars,
      files: item.files.map(({ path: p, type, target }) => ({ path: p, type, target })),
    };
    const theme = {
      name: "facet-theme",
      type: "registry:theme",
      title: "Theme",
      description: "vars",
      dependencies: [],
      registryDependencies: [],
      capabilityIds: [],
      cssVars: { light: { "--fc-color-primary": "#2563eb" } },
      files: [
        {
          path: "src/styles.css",
          type: "registry:file",
          target: "styles/facet-components.css",
          content: ":root{}\n",
        },
      ],
    };
    const internal = {
      name: "facet-internal",
      type: "registry:lib",
      title: "Internal",
      description: "shared",
      dependencies: [],
      registryDependencies: ["facet-theme"],
      capabilityIds: [],
      cssVars: {},
      files: [
        {
          path: "src/internal/button.tsx",
          type: "registry:lib",
          target: "components/facet/internal/button.tsx",
          content: "export const b = 1;\n",
        },
      ],
    };
    const items = [item, theme, internal];
    return {
      index: {
        name: "facet-components",
        items: [entry, ...items.slice(1).map((i) => ({ ...i, files: i.files.map(({ content, ...rest }) => rest) }))],
      },
      itemsByName: new Map(items.map((i) => [i.name, i])),
      capabilityIds: ["data-table"],
      fileExists: () => true,
      readContent: (rel) => {
        const hit = items.flatMap((i) => i.files ?? []).find((f) => f.path === rel);
        return hit ? hit.content : null;
      },
    };
  };

  const codes = (model) => validate(model).map((v) => v.code);

  test("基线 fixture 是绿的（否则下面的负例不算数）", () => {
    assert.deepEqual(validate(baseModel()), []);
  });

  test("负例：item 缺 files → 点名该 item", () => {
    const model = baseModel();
    delete model.itemsByName.get("data-table").files;
    const found = validate(model).filter((v) => v.code === "missing-files");
    assert.equal(found.length, 1);
    assert.equal(found[0].subject, "data-table");
  });

  test("负例：files 为空数组 → 点名该 item", () => {
    const model = baseModel();
    model.itemsByName.get("data-table").files = [];
    assert.ok(codes(model).includes("empty-files"));
  });

  test("负例：item 缺 name → 点名该 item", () => {
    const model = baseModel();
    delete model.itemsByName.get("data-table").name;
    assert.ok(codes(model).includes("missing-name"));
  });

  test("负例：文件在仓里不存在 → 点名路径", () => {
    const model = baseModel();
    model.fileExists = (rel) => rel !== "src/data-table/index.tsx";
    const found = validate(model).filter((v) => v.code === "file-not-found");
    assert.equal(found.length, 1);
    assert.equal(found[0].subject, "data-table");
    assert.match(found[0].message, /src\/data-table\/index\.tsx/);
  });

  test("负例：content 与磁盘漂移 → 红", () => {
    const model = baseModel();
    const read = model.readContent;
    model.readContent = (rel) =>
      rel === "src/data-table/index.tsx" ? "export const x = 2;\n" : read(rel);
    const found = validate(model).filter((v) => v.code === "file-content-drift");
    assert.equal(found.length, 1);
    assert.match(found[0].message, /src\/data-table\/index\.tsx/);
  });

  test("负例：缺 cssVars → 点名该 item", () => {
    const model = baseModel();
    delete model.itemsByName.get("data-table").cssVars;
    assert.ok(codes(model).includes("missing-cssVars"));
  });

  test("负例：type 不在白名单 → 红", () => {
    const model = baseModel();
    model.itemsByName.get("data-table").type = "registry:page";
    assert.ok(codes(model).includes("item-type"));
  });

  test("负例：registryDependencies 指向不存在的条目 → 点名", () => {
    const model = baseModel();
    model.itemsByName.get("data-table").registryDependencies = ["facet-theme", "ghost-item"];
    const found = validate(model).filter((v) => v.code === "registryDependency-unknown");
    assert.equal(found.length, 1);
    assert.match(found[0].message, /ghost-item/);
  });

  test("负例：capability 没被任何 item 覆盖 → 点名该组件", () => {
    const model = baseModel();
    model.capabilityIds = ["data-table", "filter-bar"];
    const found = validate(model).filter((v) => v.code === "capability-uncovered");
    assert.equal(found.length, 1);
    assert.equal(found[0].subject, "filter-bar");
  });

  test("负例：cssVars 为空且不依赖 facet-theme → 红", () => {
    const model = baseModel();
    const item = model.itemsByName.get("data-table");
    item.cssVars = {};
    item.registryDependencies = ["facet-internal"];
    assert.ok(codes(model).includes("cssVars-empty-no-theme"));
  });

  test("负例：target 没保住 src 结构 → 红（vendored 后跨条目 import 会断）", () => {
    const model = baseModel();
    model.itemsByName.get("data-table").files[0].target = "components/x/index.tsx";
    const found = validate(model).filter((v) => v.code === "file-target-layout");
    assert.equal(found.length, 1);
  });

  test("负例：同名条目重复 → 红", () => {
    const model = baseModel();
    model.index.items = [...model.index.items, { ...model.index.items[0] }];
    assert.ok(codes(model).includes("duplicate-name"));
  });

  test("负例：生成物漂移与孤儿文件被 staleness 抓到", () => {
    const want = new Map([["registry/index.json", "{}\n"]]);
    const found = staleness(want, {
      readText: () => '{ "stale": true }\n',
      listRegistry: () => ["registry/index.json", "registry/ghost.json"],
    });
    assert.deepEqual(
      found.map((v) => v.code).sort(),
      ["orphan-file", "stale"],
    );
    assert.deepEqual(
      staleness(want, { readText: () => "{}\n", listRegistry: () => ["registry/index.json"] }),
      [],
    );
  });

  test("负例：styles.css 出现未归属分节 → 点名该分节（否则其变量静默进不了 cssVars）", () => {
    // 用真实归属表的全部分节 + 一个新分节，模拟「作者加了 Layer 2 段却忘了登记」。
    const layer2 = Object.fromEntries(
      Object.keys(SECTION_OWNERS).map((section) => [section, { "--fc-known": "1" }]),
    );
    layer2["new-widget"] = { "--fc-widget-gap": "2px" };
    const found = sectionViolations({ layer1: {}, layer2 });
    assert.equal(found.length, 1);
    assert.equal(found[0].code, "section-unowned");
    assert.match(found[0].subject, /new-widget/);
  });

  test("负例：SECTION_OWNERS 残留已消失的分节 → 点名该分节", () => {
    const found = sectionOwnershipIssues(
      { layer1: {}, layer2: { "data-table": { "--fc-table-hover": "x" } } },
      { "data-table": ["data-table"], "ghost-section": ["ui-states"] },
    );
    assert.deepEqual(found, [{ kind: "stale-owner", section: "ghost-section" }]);
  });
}

const invokedDirectly =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  // `node --test scripts/check-registry.mjs` 下走负例（node 会给 NODE_TEST_CONTEXT），
  // 直接跑才是判据本体。
  if (process.argv.includes("--self-test") || process.env.NODE_TEST_CONTEXT !== undefined) {
    selfTest();
  } else {
    await run();
  }
}
