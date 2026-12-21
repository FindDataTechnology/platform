#!/usr/bin/env node
// ── agent discovery gate: llms.txt ↔ capability-index.json ↔ registry/index.json ─
//
//   node packages/facet-components/scripts/check-agent-discovery.mjs           # the judgement
//   node packages/facet-components/scripts/check-agent-discovery.mjs --write   # regenerate llms.txt
//   node packages/facet-components/scripts/check-agent-discovery.mjs --self-test  # the gate's own negatives
//
// The spec (`component-registry`: agent 发现入口) says an agent that reads
// `llms.txt` alone must be able to install and version-check every component.
// That only holds if the file carries the same facts as the machine contract.
// So `llms.txt` is **derived**: the tables are rendered from
// `schemas/capability-index.json` + `registry/index.json`, and this gate fails
// when the file on disk is not byte-identical to that rendering. One source,
// one rendering — there is no second list of install commands to drift.
//
// Judged, each against a failure mode it really catches:
//   1. every capability component is covered by exactly one registry item
//      (`capabilityIds`) and that item's `version` equals the component's;
//   2. the URL template pins `{name}` and resolves under the release repo path
//      — a template without the placeholder would ship one URL for ten items;
//   3. the install command names `@facet/<item>` and the `registries` map has
//      the same `@facet` prefix — `npx shadcn add @facet/x` resolves only if
//      both halves agree;
//   4. each item is installable (non-empty `files`) and the advertised preset
//      exists with its own `name` equal to the short code in the command;
//   5. llms.txt carries every row with the same name/item/version/URL/command
//      and otherwise renders exactly from the two JSON files, so a hand edit
//      that "fixes" one row cannot stay green.
//
// Negative cases live in this file (`--self-test`, driven by node:test): this
// card's write whitelist has no room for a `test-*.mjs` file, and the unit lane
// only collects `test-*.mjs` / `*.test.mjs`, so a new test file would be
// authored, committed and run by no lane. The self-test mutates a model built
// from the real files, so every judgement is proven on the real shape.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import assert from "node:assert/strict";

export const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const LLMS_PATH = join(PACKAGE_ROOT, "llms.txt");

const INSTALL_PREFIX = "@facet/";
const RELEASE_REPO = "FindDataTechnology/platform";
const RELEASE_BRANCH = "main";
const RELEASE_ROOT = `https://raw.githubusercontent.com/${RELEASE_REPO}/${RELEASE_BRANCH}/packages/facet-components`;

function readJson(file) {
  return JSON.parse(readFileSync(file, "utf8"));
}

/** Strip one layer of inline-code backticks; leaves other cells readable. */
function plain(cell) {
  const text = String(cell ?? "").trim();
  return text.startsWith("`") && text.endsWith("`") ? text.slice(1, -1) : text;
}

function fill(template, name) {
  return String(template ?? "").replaceAll("{name}", name);
}

/**
 * Join the three documents into one row per component. Pure — everything comes
 * from the parsed documents, so the self-test can mutate real data in place.
 */
export function discoveryModel({ index, registryIndex, preset, itemFileExists = () => true }) {
  const errors = [];
  const unverified = [];
  const registry = index?.registry ?? {};
  for (const field of ["name", "urlTemplate", "indexUrl", "installCommand", "registries", "themeItem"]) {
    if (!registry[field]) errors.push(`registry-field: capability-index.registry.${field} is missing`);
  }
  if (typeof registry.urlTemplate === "string") {
    if (!registry.urlTemplate.includes("{name}")) {
      errors.push("registry-template: urlTemplate has no {name} placeholder — every item would share one URL");
    }
    if (!registry.urlTemplate.startsWith(`${RELEASE_ROOT}/`)) {
      errors.push(`registry-origin: urlTemplate does not point into ${RELEASE_REPO}@${RELEASE_BRANCH}/packages/facet-components`);
    }
    if (!registry.urlTemplate.endsWith("/registry/{name}.json")) {
      errors.push("registry-template-path: urlTemplate does not target registry/<name>.json, the generator's output path");
    }
  }
  if (typeof registry.indexUrl === "string") {
    if (!registry.indexUrl.startsWith(`${RELEASE_ROOT}/`)) {
      errors.push(`registry-index-origin: indexUrl does not point into ${RELEASE_REPO}@${RELEASE_BRANCH}/packages/facet-components`);
    }
    if (!registry.indexUrl.endsWith("/registry/index.json")) {
      errors.push("registry-index-path: indexUrl does not target registry/index.json");
    }
  }
  if (typeof registry.installCommand === "string") {
    if (!registry.installCommand.includes("{name}")) {
      errors.push("registry-install-template: installCommand has no {name} placeholder");
    }
    if (!registry.installCommand.includes(INSTALL_PREFIX)) {
      errors.push(`registry-install-prefix: installCommand does not name ${INSTALL_PREFIX}<name>`);
    }
  }
  const registries = registry.registries ?? {};
  const facetKey = INSTALL_PREFIX.slice(0, -1);
  if (!registries[facetKey]) {
    errors.push(`registry-map: registries has no "${facetKey}" entry`);
  } else if (registries[facetKey] !== registry.urlTemplate) {
    errors.push(`registry-map: registries["${facetKey}"] differs from urlTemplate`);
  }
  if (registryIndex?.name !== registry.name) {
    errors.push(`registry-name: registry/index.json name "${registryIndex?.name}" != capability-index registry.name "${registry.name}"`);
  }

  const items = Array.isArray(registryIndex?.items) ? registryIndex.items : [];
  const components = Array.isArray(index?.components) ? index.components : [];
  const knownIds = new Set(components.map((entry) => entry.id));
  for (const item of items) {
    for (const id of item.capabilityIds ?? []) {
      if (!knownIds.has(id)) errors.push(`item-capability-unknown: item "${item.name}" claims unknown capability "${id}"`);
    }
    if (!Array.isArray(item.files) || item.files.length === 0) {
      errors.push(`item-empty: registry item "${item.name}" has no files — its install URL would install nothing`);
    }
  }
  if (registry.themeItem && !items.some((item) => item.name === registry.themeItem)) {
    errors.push(`registry-theme-item: "${registry.themeItem}" is not in registry/index.json`);
  }
  // The URL template names a file the generator writes into registry/. If that
  // file is not in the tree, the URL cannot resolve after merge either — unless
  // it is published by a later step. Reported, never silently assumed.
  for (const item of items) {
    if (!itemFileExists(`registry/${item.name}.json`)) {
      unverified.push(`registry/${item.name}.json is not in the tree — its install URL is unverified until the file is committed/published`);
    }
  }

  const rows = components.map((component) => {
    const owners = items.filter((item) => (item.capabilityIds ?? []).includes(component.id));
    if (owners.length === 0) {
      errors.push(`component-uncovered: ${component.id} has no registry item`);
      return null;
    }
    if (owners.length > 1) {
      errors.push(`capability-covered-twice: ${component.id} is claimed by ${owners.map((item) => item.name).join(", ")}`);
    }
    const item = owners[0];
    if (item.version !== component.version) {
      errors.push(`item-version: ${component.id} is v${component.version} but registry item "${item.name}" is v${item.version}`);
    }
    return {
      id: component.id,
      name: component.name,
      item: item.name,
      version: component.version,
      url: fill(registry.urlTemplate, item.name),
      install: fill(registry.installCommand, item.name),
      schemaPath: component.schemaPath,
      guidePath: component.guidePath,
    };
  });

  if (!preset) {
    if (registry.preset?.path) errors.push(`preset-missing: ${registry.preset.path} does not exist`);
  } else {
    const configured = registry.preset ?? {};
    if (configured.code !== preset.name) {
      errors.push(`preset-code: registry.preset.code "${configured.code}" != ${configured.path} name "${preset.name}"`);
    }
    if (!String(configured.installCommand ?? "").includes(`--preset ${configured.code}`)) {
      errors.push(`preset-install: installCommand does not pass "--preset ${configured.code}"`);
    }
  }

  return { errors, unverified, model: { version: index?.version, registry, rows: rows.filter(Boolean) } };
}

/** Render the whole llms.txt from the model — the only writer of this file. */
export function renderLlms(model) {
  const rows = model.rows
    .map(
      (row) =>
        `| \`${row.id}\` | ${row.name} | \`${row.item}\` | ${row.version} | ${row.url} | \`${row.install}\` |`,
    )
    .join("\n");
  const contracts = model.rows
    .map((row) => `| \`${row.id}\` | \`${row.schemaPath}\` | \`${row.guidePath}\` |`)
    .join("\n");
  const registry = model.registry;
  const preset = registry.preset ?? {};
  const presetUrl = preset.path ? `${RELEASE_ROOT}/${preset.path}` : "(no preset advertised)";
  const themeInstall = fill(registry.installCommand, registry.themeItem);
  return `# facet-components

> Paradigm UI components for the FindData web family, with machine-readable configs.
> This file is the agent discovery entry: it names every component, its registry
> item, version, install command and the schema/guide to load next. Paths are
> relative to the package root (\`<pkg>/\`). Generated from
> \`schemas/capability-index.json\` + \`registry/index.json\` by
> \`scripts/check-agent-discovery.mjs --write\` — edit the JSON, then regenerate.

- Package: \`@finddatatechnology/facet-components\`
- Contract version: ${model.version}
- Registry: \`${registry.name}\` — ${registry.indexUrl}
- shadcn \`components.json\`: \`{"registries": {"@facet": "${registry.urlTemplate}"}}\`
- Theme first: \`${themeInstall}\`
- Preset: \`${preset.code}\` — \`${preset.installCommand}\` (or ${presetUrl})

## Components

Each row is enough to install: the URL serves the registry item (source inlined),
and the command works once \`components.json\` carries the \`@facet\` mapping above.

| id | Component | registry item | version | registry URL | install command |
| --- | --- | --- | --- | --- | --- |
${rows}

## Per-component contracts

Read the schema before writing config, and the guide's "When to use" before
choosing a component. Load only the row(s) you need.

| id | schema | guide |
| --- | --- | --- |
${contracts}

## Checks

- \`npm run verify-schema-version\` — capability-index/schema/guide versions and examples
- \`npm run contracts\` — every schema key exists as a component prop
- \`node scripts/check-agent-discovery.mjs\` — this file agrees with its two JSON sources
`;
}

/** Parse the Components table back out of an llms.txt body. */
export function parseLlmsRows(text) {
  const lines = String(text).split("\n");
  const start = lines.findIndex((line) => line.trim() === "## Components");
  const rows = [];
  if (start === -1) return { found: false, rows };
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (/^##\s/.test(line)) break;
    if (!line.startsWith("|")) continue;
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (cells.length < 6) continue;
    if (cells[0] === "id" || /^-{3,}$/.test(cells[0])) continue;
    rows.push({
      id: plain(cells[0]),
      name: plain(cells[1]),
      item: plain(cells[2]),
      version: plain(cells[3]),
      url: plain(cells[4]),
      install: plain(cells[5]),
    });
  }
  return { found: true, rows };
}

/** Field-by-field consistency, each mismatch naming its component. */
export function judgeLlms(llmsText, model) {
  const errors = [];
  const { found, rows } = parseLlmsRows(llmsText);
  if (!found) return ["llms-table: llms.txt has no '## Components' section"];
  const expected = new Map(model.rows.map((row) => [row.id, row]));
  const seen = new Set();
  for (const row of rows) {
    if (!expected.has(row.id)) {
      errors.push(`llms-extra-row: ${row.id} is not in capability-index.json`);
      continue;
    }
    if (seen.has(row.id)) errors.push(`llms-duplicate-row: ${row.id} appears twice`);
    seen.add(row.id);
    const want = expected.get(row.id);
    if (row.name !== want.name) errors.push(`llms-name: ${row.id} is "${row.name}", index says "${want.name}"`);
    if (row.item !== want.item) errors.push(`llms-item: ${row.id} names "${row.item}", registry item is "${want.item}"`);
    if (row.version !== want.version) errors.push(`llms-version: ${row.id} says ${row.version}, contract says ${want.version}`);
    if (row.url !== want.url) errors.push(`llms-url: ${row.id} points at ${row.url}, expected ${want.url}`);
    if (row.install !== want.install) errors.push(`llms-install: ${row.id} runs "${row.install}", expected "${want.install}"`);
  }
  for (const id of expected.keys()) {
    if (!seen.has(id)) errors.push(`llms-missing-row: ${id} is in capability-index.json but not in llms.txt`);
  }
  const versionLine = llmsText.match(/^- Contract version: (.+)$/m);
  if (!versionLine) errors.push("llms-version-line: no '- Contract version: <v>' line");
  else if (versionLine[1].trim() !== model.version) {
    errors.push(`llms-version-line: file says ${versionLine[1].trim()}, capability-index is ${model.version}`);
  }
  return errors;
}

/** The full judgement. `llmsText` is injected so negatives can pass mutations. */
export function judge({ index, registryIndex, preset, llmsText, itemFileExists }) {
  const { errors, unverified, model } = discoveryModel({ index, registryIndex, preset, itemFileExists });
  if (llmsText === null || llmsText === undefined) {
    errors.push("llms-missing: llms.txt does not exist — the discovery entry point is what agents read");
    return { errors, unverified, model };
  }
  errors.push(...judgeLlms(llmsText, model));
  if (errors.length > 0) return { errors, unverified, model };

  const rendered = renderLlms(model);
  if (String(llmsText) !== rendered) {
    const want = rendered.split("\n");
    const got = String(llmsText).split("\n");
    const at = want.findIndex((line, i) => line !== got[i]);
    errors.push(
      `llms-drift: llms.txt differs from its rendered form at line ${at + 1} (file: ${JSON.stringify(got[at] ?? null)}, expected: ${JSON.stringify(want[at] ?? null)})`,
    );
  }
  return { errors, unverified, model };
}

/** Read the real documents; what a green run judges. */
export function loadRealModel(root = PACKAGE_ROOT) {
  const index = readJson(join(root, "schemas/capability-index.json"));
  const registryIndex = readJson(join(root, "registry/index.json"));
  const presetPath = index.registry?.preset?.path ? join(root, index.registry.preset.path) : null;
  const preset = presetPath && existsSync(presetPath) ? readJson(presetPath) : null;
  const llmsText = existsSync(join(root, "llms.txt")) ? readFileSync(join(root, "llms.txt"), "utf8") : null;
  return { index, registryIndex, preset, llmsText, itemFileExists: (rel) => existsSync(join(root, rel)) };
}

/* ─────────────────────────── self-test (negatives) ───────────────────────── */

function baseFixture({ itemFileExists } = {}) {
  const real = loadRealModel();
  const { model } = discoveryModel({ ...real, itemFileExists });
  return {
    index: structuredClone(real.index),
    registryIndex: structuredClone(real.registryIndex),
    preset: structuredClone(real.preset),
    llmsText: renderLlms(model),
    itemFileExists,
  };
}

export function selfTest() {
  test("真实文件：llms.txt 与两个 JSON 源逐字段一致（绿）", () => {
    assert.deepEqual(judge(baseFixture()).errors, []);
  });

  test("负例：某行版本漂移 → llms-version 点名该组件", () => {
    const fixture = baseFixture();
    fixture.llmsText = fixture.llmsText.replace("| 1.0.0 |", "| 0.9.0 |");
    assert.match(judge(fixture).errors.join("\n"), /llms-version: data-table/);
  });

  test("负例：删掉一个组件行 → llms-missing-row 点名", () => {
    const fixture = baseFixture();
    fixture.llmsText = fixture.llmsText.replace(/^\| `master-detail` .*$/m, "");
    assert.match(judge(fixture).errors.join("\n"), /llms-missing-row: master-detail/);
  });

  test("负例：多出一行不存在的组件 → llms-extra-row", () => {
    const fixture = baseFixture();
    fixture.llmsText = fixture.llmsText.replace(
      /\n\n## Per-component contracts/,
      "\n| `ghost` | Ghost | `ghost` | 1.0.0 | https://example.com | `npx shadcn@latest add @facet/ghost` |\n\n## Per-component contracts",
    );
    assert.match(judge(fixture).errors.join("\n"), /llms-extra-row: ghost/);
  });

  test("负例：URL 换成外域 → llms-url（安装会落到别人的文件）", () => {
    const fixture = baseFixture();
    fixture.llmsText = fixture.llmsText.replaceAll(RELEASE_ROOT, "https://example.com");
    assert.match(judge(fixture).errors.join("\n"), /llms-url: data-table/);
  });

  test("负例：安装命令装错条目 → llms-install", () => {
    const fixture = baseFixture();
    fixture.llmsText = fixture.llmsText.replace("@facet/data-table`", "@facet/filter-bar`");
    assert.match(judge(fixture).errors.join("\n"), /llms-install: data-table/);
  });

  test("负例：registry item 版本落后于组件契约 → item-version", () => {
    const fixture = baseFixture();
    fixture.registryIndex.items.find((entry) => entry.name === "data-table").version = "0.9.0";
    assert.match(judge(fixture).errors.join("\n"), /item-version: data-table/);
  });

  test("负例：KPI 行失去覆盖它的 item → component-uncovered", () => {
    const fixture = baseFixture();
    const item = fixture.registryIndex.items.find((entry) => entry.name === "dashboard-grid");
    item.capabilityIds = item.capabilityIds.filter((id) => id !== "kpi-row");
    assert.match(judge(fixture).errors.join("\n"), /component-uncovered: kpi-row/);
  });

  test("负例：两个 item 抢一个能力 → capability-covered-twice", () => {
    const fixture = baseFixture();
    fixture.registryIndex.items.find((entry) => entry.name === "ui-states").capabilityIds.push("data-table");
    assert.match(judge(fixture).errors.join("\n"), /capability-covered-twice: data-table/);
  });

  test("负例：urlTemplate 丢了 {name} → registry-template（十项同一 URL）", () => {
    const fixture = baseFixture();
    fixture.index.registry.urlTemplate = `${RELEASE_ROOT}/registry/index.json`;
    fixture.index.registry.registries["@facet"] = fixture.index.registry.urlTemplate;
    assert.match(judge(fixture).errors.join("\n"), /registry-template/);
  });

  test("负例：registry 指向别的仓 → registry-origin（安装 URL 必须解析到本仓 main）", () => {
    const fixture = baseFixture();
    fixture.index.registry.urlTemplate = "https://raw.githubusercontent.com/someone/else/main/{name}.json";
    fixture.index.registry.registries["@facet"] = fixture.index.registry.urlTemplate;
    assert.match(judge(fixture).errors.join("\n"), /registry-origin/);
  });

  test("负例：preset 文件缺失 → preset-missing", () => {
    const fixture = baseFixture();
    fixture.preset = null;
    assert.match(judge(fixture).errors.join("\n"), /preset-missing/);
  });

  test("负例：preset 短码与文件 name 不一致 → preset-code", () => {
    const fixture = baseFixture();
    fixture.preset.name = "other";
    assert.match(judge(fixture).errors.join("\n"), /preset-code/);
  });

  test("负例：手改一处无关散文 → llms-drift 报行号（llms.txt 是派生物）", () => {
    const fixture = baseFixture();
    fixture.llmsText = fixture.llmsText.replace("## Checks", "## Checks (hand edited)");
    assert.match(judge(fixture).errors.join("\n"), /llms-drift: .*line \d+/);
  });

  test("registry 条目文件不在树上时如实报「URL 未验」而不是当它已可安装", () => {
    const fixture = baseFixture({ itemFileExists: () => false });
    const { errors, unverified } = judge(fixture);
    assert.deepEqual(errors, []);
    assert.equal(unverified.filter((line) => line.includes("install URL is unverified")).length, 10);
  });

  test("负例：registry 条目文件都在树上时不产生未验项", () => {
    assert.deepEqual(judge(baseFixture()).unverified, []);
  });

  test("负例：llms.txt 不存在 → llms-missing", () => {
    const fixture = baseFixture();
    fixture.llmsText = null;
    assert.match(judge(fixture).errors.join("\n"), /^llms-missing: /m);
  });
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (invokedDirectly) {
  // `--self-test` (or `node --test` on this file) drives the negatives; a plain
  // run is the judgement itself.
  if (process.argv.includes("--self-test") || process.env.NODE_TEST_CONTEXT !== undefined) {
    selfTest();
  } else {
    const write = process.argv.includes("--write");
    let real = loadRealModel();
    if (write) {
      const { errors, unverified, model } = discoveryModel(real);
      if (errors.length > 0) {
        console.error(`✗ agent discovery 红（${errors.length}）——拒绝写 llms.txt:`);
        for (const error of errors) console.error(`  - ${error}`);
        process.exit(1);
      }
      writeFileSync(LLMS_PATH, renderLlms(model));
      console.log(`llms.txt written: ${model.rows.length} components, contract version ${model.version}`);
      for (const line of unverified) console.warn(`! 未验到：${line}`);
      real = loadRealModel();
    }
    const { errors, unverified } = judge(real);
    if (errors.length > 0) {
      console.error(`✗ agent discovery 红（${errors.length}）:`);
      for (const error of errors) console.error(`  - ${error}`);
      process.exit(1);
    }
    console.log(
      `✓ agent discovery 绿：${real.index.components.length} 组件 ↔ ${real.registryIndex.items.length} registry item；llms.txt 逐字段一致（契约版本 ${real.index.version}）`,
    );
    for (const line of unverified) console.warn(`! 未验到：${line}`);
  }
}
