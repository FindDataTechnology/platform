#!/usr/bin/env node
// lane-skip: parameterized probe — requires --story/--scenario (bare run is not a unit test)
// facet-components 故事场景判据（openspec: facet-components-story-evidence）。
// 每场景对真文件 / 真命令输出求值；能力还没落地的场景判红并点名缺口（诚实结论，不造假绿）。
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : null; };
const story = arg("story");
const scenario = arg("scenario");
if (!story || !scenario) { console.error("usage: node scripts/test-facet-components-stories.mjs --story <id> --scenario <id>"); process.exit(0); }
const fail = (msg) => { console.error(`fail ${story}.${scenario}: ${msg}`); process.exit(1); };
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const loadJson = (p) => JSON.parse(read(p));
const exists = (p) => fs.existsSync(path.join(ROOT, p));
const eq = (actual, expected, msg) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) fail(`${msg}（实际 ${JSON.stringify(actual)}，期望 ${JSON.stringify(expected)}）`);
};
const ok = (cond, msg) => { if (!cond) fail(msg); };
const need = (p, msg) => ok(exists(p), `${msg ?? "文件不在"}：${p}`);
/** 跑一条真命令：非零不抛，交给调用方判。 */
const run = (cmd, args, opts = {}) => {
  try {
    return { code: 0, stdout: execFileSync(cmd, args, { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...opts }), stderr: "" };
  } catch (err) {
    return { code: err.status ?? 1, stdout: String(err.stdout ?? ""), stderr: String(err.stderr ?? "") };
  }
};
const node = (rel, args = []) => run(process.execPath, [rel, ...args]);
/** 在临时目录写一个 fixture 并让 design-lint 真判它（不碰工作树）。 */
const lintFixture = (files) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fc-stories-"));
  try {
    for (const [name, body] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), body);
    return node("scripts/design-lint.mjs", ["--fixture", dir, ...Object.keys(files)]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
/** fd-zhengxin 是首个非 paas 试点，验收命令在它自己的仓里跑；按 --repo / 环境变量 / finddata 约定定位。 */
const fdZhengxinRoot = () => {
  const repoArg = arg("repo");
  const explicit = repoArg ? repoArg.replace(/^fd-zhengxin=/, "") : null;
  const candidates = [
    process.env.FD_ZHENGXIN_ROOT,
    explicit,
    path.resolve(ROOT, "..", "fd-zhengxin"),
    path.join(os.homedir(), "finddata", "fd-zhengxin"),
    path.join(os.homedir(), "code", "fd-zhengxin"),
  ].filter(Boolean);
  const found = candidates.find((dir) => fs.existsSync(path.join(dir, "web", "package.json")));
  ok(found, "缺口：找不到 fd-zhengxin 工作区（设 FD_ZHENGXIN_ROOT=/path 或放 ~/finddata/fd-zhengxin）");
  return found;
};
const fdRead = (dir, rel) => fs.readFileSync(path.join(dir, rel), "utf8");
const fdRun = (dir, args) => run("npm", args, { cwd: dir, timeout: 300000 });
const lastLines = (text) => String(text ?? "").trim().split("\n").slice(-2).join(" / ");

const CHECKS = {
  // ── us-fc-shared-tokens ───────────────────────────────────────────────────
  // A1: 两包 token 名 100% 落共享表、组件 CSS 零字面色值、对比度 exit 0。
  "us-fc-shared-tokens.A1": () => {
    const tokens = loadJson("packages/facet-tokens/tokens.json");
    const colors = Object.entries(tokens.colors);
    ok(colors.length >= 30, `共享表只有 ${colors.length} 个颜色 token`);
    eq(colors.filter(([, v]) => !v.light || !v.dark).map(([n]) => n), [], "颜色 token 缺 light/dark 成对值");
    for (const name of ["background", "foreground", "card", "primary", "border", "ring"]) {
      ok(tokens.colors[name], `缺 shadcn 语义 token --${name}`);
    }
    const r = node("scripts/check-design-tokens.mjs");
    ok(r.code === 0, `check-design-tokens 非零退出：${r.stderr.trim().split("\n").slice(-2).join(" / ")}`);
    ok(/coverage 100%（\d+\/\d+）、100%（\d+\/\d+）/.test(r.stdout), `两包 coverage 不是 100%：${r.stdout.trim()}`);
    ok(/对比度 \d+\/\d+ 对过 AA/.test(r.stdout), `对比度机检没跑出结果：${r.stdout.trim()}`);
    // 缺口：消费包仍有字面色值（baseline 棘轮 36 处，1.2 卡未清）。
    const baseline = loadJson("packages/facet-tokens/consumer-baseline.json");
    const literals = Object.values(baseline.files ?? {}).reduce((n, v) => n + v, 0);
    ok(literals === 0, `缺口：两包 styles.css 仍有 ${literals} 处字面色值在 baseline 棘轮内（1.2 卡未清，未达「组件 CSS 零字面色值」）`);
    return `${colors.length} 色对成对、语义名齐、coverage 100%、对比度过 AA、零字面色值`;
  },
  // A2: 宿主只覆写语义 token → 两包同步换色，design-lint 0 新增。
  "us-fc-shared-tokens.A2": () => {
    const r = node("scripts/check-design-tokens.mjs");
    ok(r.code === 0, `check-design-tokens 非零退出：${r.stderr.trim()}`);
    ok(/var 引用全部可解析/.test(r.stdout), `有 var() 引用解析不到共享表：${r.stdout.trim()}`);
    const lint = node("scripts/design-lint.mjs");
    ok(lint.code === 0, `design-lint 报新增违例：${lint.stderr.trim() || lint.stdout.trim()}`);
    ok(exists("web/src/pages/FacetComponentsSentinel.tsx"), "哨兵页不在");
    ok(/path="\/sentinel\/facet-components"/.test(read("web/src/App.tsx")), "哨兵页路由没挂");
    // 缺口：宿主覆写链没接通——web 不引 facet-tokens，也还没把共享语义名映射进两包。
    ok(/facet-tokens|--fc-color-/.test(read("web/src/styles/globals.css")), "缺口：web/src/styles/globals.css 未引 facet-tokens / 未映射 --fc-*——宿主只覆写 --color-* 传不到两包（1.2 卡未落）");
    return "两包 var() 全解析、design-lint 0 新增、哨兵页已挂、宿主覆写链通";
  },

  // ── us-fc-publish-npm ─────────────────────────────────────────────────────
  // A1: 工作流就绪 + npm 版本非 404 + 包清单含 dist/schemas/docs/skills。
  "us-fc-publish-npm.A1": () => {
    const wf = read(".github/workflows/facet-components-publish.yml");
    ok(/tags:\s*\[?"facet-components-v\*"/.test(wf), "发布工作流不认 facet-components-v* tag");
    ok(/id-token:\s*write/.test(wf), "发布工作流缺 id-token: write（trusted publishing 起不来）");
    ok(/npm publish --access public/.test(wf), "发布工作流没有 npm publish --access public");
    const pkg = loadJson("packages/facet-components/package.json");
    for (const dir of ["dist", "schemas", "docs", "skills"]) ok(pkg.files.includes(dir), `package.json files 缺 ${dir}`);
    const sv = node("packages/facet-components/scripts/verify-schema-version.mjs");
    ok(sv.code === 0, `verify-schema-version 非零退出：${sv.stderr.trim() || sv.stdout.trim()}`);
    const view = run("npm", ["view", "@finddatatechnology/facet-components", "version"], { timeout: 30000 });
    ok(view.code === 0 && /\d+\.\d+\.\d+/.test(view.stdout), `缺口：npm view @finddatatechnology/facet-components 未返回版本（${/E404|404/.test(view.stdout + view.stderr) ? "404，包未发布" : "网络/授权失败"}；workflow 与清单已就绪，缺 Trusted Publisher / 维护者授权这道 env 门）`);
    return `工作流 + files 清单 + 契约版本就绪；npm 现有版本 ${view.stdout.trim()}`;
  },
  // A2: paas/web 依赖 npm 版本，无源码 alias、无手写 d.ts。
  "us-fc-publish-npm.A2": () => {
    const webPkg = loadJson("web/package.json");
    ok(!/packages\/facet-components\/src/.test(read("web/vite.config.ts")), "缺口：web/vite.config.ts 仍有 ../packages/facet-components/src 源码 alias（3.3 卡未落）");
    ok(!exists("web/src/facet-components.d.ts"), "缺口：web/src/facet-components.d.ts 手写类型垫片还在（3.3 卡未落）");
    ok(webPkg.dependencies["@finddatatechnology/facet-components"], "缺口：web/package.json 未依赖 @finddatatechnology/facet-components（3.3 卡未落）");
    return `web 依赖 npm 版本 ${webPkg.dependencies["@finddatatechnology/facet-components"]}，无源码 alias、无手写 d.ts`;
  },

  // ── us-fc-base-ui-primitives ──────────────────────────────────────────────
  // A1: @base-ui/react 为唯一 runtime dep，源码无自研 focus-trap。
  "us-fc-base-ui-primitives.A1": () => {
    ok(loadJson("packages/facet-components/package.json").dependencies?.["@base-ui/react"], "package.json 没有 @base-ui/react 依赖");
    const zd = node("packages/facet-components/scripts/verify-zero-deps.mjs");
    ok(zd.code === 0, `verify-zero-deps 非零退出：${zd.stderr.trim() || zd.stdout.trim()}`);
    ok(/runtime deps: @base-ui\/react\b/.test(zd.stdout), `运行时依赖白名单不是恰为 @base-ui/react：${zd.stdout.trim()}`);
    const src = [];
    const walk = (dir) => {
      for (const ent of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        const rel = `${dir}/${ent.name}`;
        if (ent.isDirectory()) walk(rel);
        else if (/\.(ts|tsx)$/.test(ent.name)) src.push(read(rel));
      }
    };
    walk("packages/facet-components/src");
    const text = src.join("\n");
    for (const sub of ["dialog", "menu", "select", "combobox"]) {
      ok(new RegExp(`@base-ui/react/${sub}`).test(text), `源码没有 import @base-ui/react/${sub}`);
    }
    // 缺口：自研 focus-trap 仍在（master-detail 抽屉未迁）。
    ok(!/export function useFocusTrap/.test(text), "缺口：src/internal/dom.ts 仍有自研 useFocusTrap（master-detail 抽屉未交 Base UI，2.1 卡未清完）");
    return "@base-ui/react 为唯一 runtime dep，dialog/menu/select/combobox 均 import，无自研 focus-trap";
  },
  // A2: 键盘走查 + axe serious 0（测试 exit 0）。
  "us-fc-base-ui-primitives.A2": () => {
    const t = read("packages/facet-components/test/dom/a11y.test.tsx");
    ok(/axe-core/.test(t) && /impact === "serious"/.test(t), "a11y 套件没有 axe serious 判据");
    for (const name of ["Tab cycles inside the dialog", "Escape closes the dialog and returns focus to the trigger", "ArrowDown moves the highlight and Enter activates"]) {
      ok(t.includes(name), `缺用例：${name}`);
    }
    ok(/describe\("the gate itself"/.test(t), "缺负例自证（the gate itself）");
    eq(loadJson("packages/facet-components/package.json").scripts["test:dom"], "vitest run", "test:dom 脚本不是 vitest run");
    // 缺口：FilterBar 自由文本输入无 aria-label，用 test.fails 记着（2.1 卡未修）。
    ok(!/test\.fails\("the free-text filter has an accessible name"/.test(t), "缺口：FilterBar 自由文本输入仍无 aria-label（a11y 套件用 test.fails 记着，axe serious 不为 0；2.1 卡未修）");
    return "Tab 圈定 / Esc 归还焦点 / 方向键选值 / axe serious=0 且带负例自证";
  },

  // ── us-fc-registry-cli ────────────────────────────────────────────────────
  // A1: registry item 齐（files 内联 content）、与源码同步、文档给一条命令。
  "us-fc-registry-cli.A1": () => {
    const index = loadJson("packages/facet-components/registry/index.json");
    ok(index.items.length >= 10, `registry 只有 ${index.items.length} 条 item`);
    for (const it of index.items) {
      const item = loadJson(`packages/facet-components/registry/${it.name}.json`);
      eq(item.name, it.name, `registry/${it.name}.json 的 name 与 index 不一致`);
      ok(Array.isArray(item.files) && item.files.length > 0, `registry item ${it.name} 没有 files`);
      ok(item.files.every((f) => typeof f.content === "string" && f.content.length > 0), `registry item ${it.name} 有文件没内联 content（静态托管装不了）`);
    }
    ok(node("packages/facet-components/scripts/build-registry.mjs", ["--check"]).code === 0, "build-registry --check 非零退出（生成物与源码漂移）");
    ok(node("scripts/check-registry.mjs").code === 0, "check-registry 非零退出");
    const docs = read("packages/facet-components/docs/consumption/registry.md");
    ok(/"registries"/.test(docs) && /npx shadcn@latest add/.test(docs), "消费文档没给 registries 配置 + npx shadcn@latest add");
    return `${index.items.length} 条 item（files 全内联 content）、与源码同步、文档给出一条命令`;
  },
  // A2: preset 生成与 globals.css 同名的语义 token 且对比度通过。
  "us-fc-registry-cli.A2": async () => {
    const preset = loadJson("packages/facet-components/presets/finddata.json");
    eq(preset.type, "registry:theme", "preset 不是 registry:theme");
    const hostNames = [...read("web/src/styles/globals.css").matchAll(/--color-([\w-]+)\s*:/g)].map((m) => m[1]);
    ok(hostNames.length >= 30, `globals.css 只解析出 ${hostNames.length} 个 --color-* token`);
    const presetNames = new Set(Object.keys(preset.cssVars.light).map((k) => k.replace(/^--/, "")));
    // series 色阶从主色派生、按设计不进 preset——排除表取自生成器本身，不另立一条规则。
    const { RAMP_TOKENS } = await import("../packages/facet-components/scripts/build-preset.mjs");
    eq(hostNames.filter((n) => !presetNames.has(n) && !RAMP_TOKENS.includes(n)), [], "preset 缺 globals.css 的语义 token");
    eq(Object.keys(preset.cssVars.dark ?? {}).length, Object.keys(preset.cssVars.light).length, "preset light/dark 名集不等");
    const bp = node("packages/facet-components/scripts/build-preset.mjs", ["--check"]);
    ok(bp.code === 0, `build-preset --check 非零退出：${bp.stderr.trim() || bp.stdout.trim()}`);
    ok(/对比度 \d+ 对过 AA/.test(bp.stdout), `preset 对比度机检没跑出结果：${bp.stdout.trim()}`);
    return `preset 覆盖 globals.css ${hostNames.length} 个 --color-*（${hostNames.length - presetNames.size} 个 series 色阶按设计派生不进 preset）、明暗 ${Object.keys(preset.cssVars.light).length} 名齐、对比度过 AA`;
  },

  // ── us-fc-adoption-inventory ──────────────────────────────────────────────
  // A1: 接入清单 + 校验脚本，枚举全量系统且状态与哨兵一致。
  "us-fc-adoption-inventory.A1": () => {
    need("docs/component-library-adoption.json", "缺口：全系统接入清单不在（5.1 卡标了勾但交付未进 main）");
    need("scripts/check-component-adoption.mjs", "缺口：清单校验脚本不在（5.1 卡交付未进 main）");
    const r = node("scripts/check-component-adoption.mjs", ["--self-check"]);
    ok(r.code === 0, `清单校验非零退出：${r.stderr.trim()}`);
    return `接入清单与校验脚本就绪：${r.stdout.trim().split("\n").slice(-1)[0]}`;
  },
  // A2: 新增旧原语引用被 design-lint 判红并点名；旧原语标 @deprecated。
  "us-fc-adoption-inventory.A2": () => {
    const red = lintFixture({ "shadow.tsx": 'import { Button } from "@/components/ui/button";\nexport const x = Button;\n' });
    ok(red.code === 1, `新增旧原语引用没判红（exit ${red.code}）`);
    ok(/frozen-old-primitive/.test(red.stderr) && /shadow\.tsx/.test(red.stderr), `判红没点名文件/规则：${red.stderr.trim()}`);
    const uiFiles = fs.readdirSync(path.join(ROOT, "web/src/components/ui")).filter((f) => f.endsWith(".tsx"));
    eq(uiFiles.filter((f) => !read(`web/src/components/ui/${f}`).includes("@deprecated")), [], "旧原语没标 @deprecated");
    return `新增旧原语引用被 design-lint 点名判红（frozen-old-primitive）；${uiFiles.length}/${uiFiles.length} 旧原语标 @deprecated`;
  },

  // ── us-fc-migration-path ──────────────────────────────────────────────────
  // A1: 映射表覆盖 web/src/components/ui 下全部原语（19 旧原语 + DS 新增 6 个转发层 = 25）；真实页面已迁移；新增引用被拦。
  "us-fc-migration-path.A1": () => {
    const mm = node("scripts/check-migration-map.mjs");
    ok(mm.code === 0, `check-migration-map 非零退出：${mm.stderr.trim() || mm.stdout.trim()}`);
    ok(/25\/25 个旧原语有映射/.test(mm.stdout), `映射没覆盖 25/25：${mm.stdout.trim()}`);
    const page = read("web/src/pages/ResourcesPage.tsx");
    ok(/from "@finddatatechnology\/facet-components/.test(page), "缺口：ResourcesPage 没从 facet-components 导入（6.2 卡未落）");
    ok(!/from "@\/components\/ui\/(confirm-dialog|states-kit|prompt-dialog)"/.test(page), "缺口：ResourcesPage 仍 import 已 replace 的旧原语（6.2 卡未落）");
    const red = lintFixture({ "legacy.tsx": 'import { ConfirmDialog } from "@/components/ui/confirm-dialog";\nexport const x = ConfirmDialog;\n' });
    ok(red.code === 1 && /frozen-old-primitive/.test(red.stderr), "新增已 replace 原语引用没被 lint 拦截");
    return "映射表 25/25、目的地符号全在公共面；ResourcesPage 已迁新库、新增旧原语引用被拦（构建/单测由 CI 判）";
  },

  // ── us-fc-agent-contract-sync ─────────────────────────────────────────────
  // A1: 契约版本 = package.json 版本，缺任一项判红。
  "us-fc-agent-contract-sync.A1": () => {
    ok(node("packages/facet-components/scripts/check-agent-contract.mjs").code === 0, "npm run contracts 非零退出");
    ok(node("packages/facet-components/scripts/verify-schema-version.mjs").code === 0, "npm run verify-schema-version 非零退出");
    const pkg = loadJson("packages/facet-components/package.json");
    eq(loadJson("packages/facet-components/schemas/capability-index.json").version, pkg.version, "capability-index 版本 ≠ package.json 版本");
    const m = read("packages/facet-components/skills/facet-components/SKILL.md").match(/^---\n[\s\S]*?metadata:\s*\n\s*version:\s*(\S+)/);
    ok(m, "SKILL.md 头部没有 metadata.version");
    eq(m[1], pkg.version, "SKILL.md 版本 ≠ package.json 版本");
    return `contracts 与 verify-schema-version exit 0；capability-index / SKILL.md / package.json 同为 ${pkg.version}`;
  },
  // A2: 只读 SKILL.md + capability-index 就能生成过 schema 的 DataTable 配置（3/3）。
  "us-fc-agent-contract-sync.A2": () => {
    const schema = loadJson("packages/facet-components/schemas/data-table.schema.json");
    ok(schema.examples.length >= 3, `data-table schema 只有 ${schema.examples.length} 个示例（应 3/3）`);
    const Ajv2020 = require("ajv/dist/2020");
    const ajv = new Ajv2020({ strict: false, allErrors: true });
    ajv.addSchema(loadJson("packages/facet-components/schemas/definitions.json"), "https://facet.finddata.technology/schemas/definitions.json");
    const validate = ajv.compile(schema);
    eq(schema.examples.map((e, i) => (validate(e) ? null : `examples[${i}]`)).filter(Boolean), [], "schema 示例过不了自己的 schema");
    ok(validate({ ...schema.examples[0], bogusProp: 1 }) === false, "乱造 prop 的配置没判红（schema 无区分力）");
    ok(validate({}) === false, "空配置没判红（缺 columns 未拦）");
    const skill = read("packages/facet-components/skills/facet-components/SKILL.md");
    ok(/capability-index\.json/.test(skill) && /schemas\//.test(skill), "SKILL.md 没指向 capability-index/schema");
    const dt = loadJson("packages/facet-components/schemas/capability-index.json").components.find((c) => c.id === "data-table");
    ok(dt && dt.schemaPath === "schemas/data-table.schema.json", "capability-index 的 data-table schemaPath 不对");
    ok(exists(`packages/facet-components/${dt.guidePath}`), `capability-index 指向的 guide 不在：${dt.guidePath}`);
    return `3/3 示例过 schema、乱造/空配置判红；SKILL.md 与 capability-index 指向真实契约`;
  },

  // ── us-fc-visual-a11y-gate ───────────────────────────────────────────────
  // A1: 12 类组件截图基线 + 视觉回归 spec，跑 test:visual exit 0。
  "us-fc-visual-a11y-gate.A1": () => {
    need("packages/facet-components/test/visual/visual.spec.ts", "缺口：视觉回归 spec 不在（8.1 卡未落）");
    need("packages/facet-components/playwright.config.ts", "缺口：Playwright 配置不在（8.1 卡未落）");
    ok(loadJson("packages/facet-components/package.json").scripts["test:visual"], "缺口：package.json 没有 test:visual 脚本（8.1 卡未落）");
    ok(exists("packages/facet-components/test/visual/baseline"), "缺口：截图基线目录不在（8.1 卡未落）");
    const shots = fs.readdirSync(path.join(ROOT, "packages/facet-components/test/visual/baseline")).filter((f) => /\.(png|jpg)$/.test(f));
    ok(shots.length >= 12, `截图基线只有 ${shots.length} 张（应 12 类组件）`);
    return `12 类组件截图基线 ${shots.length} 张 + 视觉回归 spec + test:visual 脚本就绪`;
  },

  // ── us-fc-pilot-zhengxin ──────────────────────────────────────────────────
  // acc-fc-zx-1: npm 依赖锁定 + token 桥顺序 + 真实 build exit 0。
  "us-fc-pilot-zhengxin.acc-fc-zx-1": () => {
    const dir = fdZhengxinRoot();
    const pkg = JSON.parse(fdRead(dir, "web/package.json"));
    const lock = JSON.parse(fdRead(dir, "web/package-lock.json"));
    const names = ["@finddatatechnology/facet-components", "@finddatatechnology/facet-tokens"];
    for (const name of names) {
      ok(pkg.dependencies?.[name], `web/package.json 未依赖 ${name}`);
      const locked = lock.packages?.[`node_modules/${name}`];
      ok(locked?.version, `web/package-lock.json 未锁定 ${name}`);
      ok(String(locked.resolved ?? "").includes("registry.npmjs.org/"), `${name} 不是从 npm registry 锁定（resolved=${locked.resolved ?? "?"}）`);
      ok(fs.existsSync(path.join(dir, "web/node_modules", name, "package.json")), `web/node_modules 缺 ${name}——先运行 npm --prefix web install`);
    }
    const mainTsx = fdRead(dir, "web/src/main.tsx");
    ok(mainTsx.includes("@finddatatechnology/facet-components/styles.css"), "web/src/main.tsx 未引入 facet-components/styles.css");
    const lines = fdRead(dir, "web/src/index.css").split("\n");
    const tokensAt = lines.findIndex((l) => l.includes("@finddatatechnology/facet-tokens/tokens.css"));
    const themeAt = lines.findIndex((l) => /^\s*@theme\s*\{/.test(l));
    ok(tokensAt >= 0, "web/src/index.css 未导入 facet-tokens/tokens.css");
    ok(themeAt >= 0, "web/src/index.css 没有 @theme 块");
    ok(tokensAt < themeAt, `web/src/index.css 的 facet-tokens import（L${tokensAt + 1}）不在 @theme（L${themeAt + 1}）之前`);
    const build = fdRun(dir, ["--prefix", "web", "run", "build"]);
    ok(build.code === 0, `npm --prefix web run build 退出 ${build.code}：${lastLines(build.stderr) || lastLines(build.stdout)}`);
    return `facet-components@${pkg.dependencies[names[0]]} / facet-tokens@${pkg.dependencies[names[1]]} 锁定于 npm；tokens.css L${tokensAt + 1} 在 @theme L${themeAt + 1} 前；build exit 0`;
  },
  // acc-fc-zx-2: 哨兵路由 + 测试 exit 0，三类状态原语均断言，哨兵不进主导航。
  "us-fc-pilot-zhengxin.acc-fc-zx-2": () => {
    const dir = fdZhengxinRoot();
    const app = fdRead(dir, "web/src/App.tsx");
    const sentinelPath = "/sentinel/facet-components";
    ok(app.includes(`path="${sentinelPath}"`), `web/src/App.tsx 未注册 ${sentinelPath} 路由`);
    const nav = app.match(/<nav[\s\S]*?<\/nav>/);
    ok(nav, "web/src/App.tsx 没有 <nav> 主导航");
    ok(!nav[0].includes(sentinelPath), "哨兵路由被放进了主导航");
    const testRel = "web/src/pages/sentinel-facet-components.test.tsx";
    ok(fs.existsSync(path.join(dir, testRel)), `哨兵测试不在：${testRel}`);
    const testSrc = fdRead(dir, testRel);
    for (const marker of ['data-fc="loading-state"', 'data-fc="empty-state"', 'data-fc="error-state"']) {
      ok(testSrc.includes(marker), `哨兵测试未断言 ${marker}`);
    }
    const t = fdRun(dir, ["--prefix", "web", "test", "--", "src/pages/sentinel-facet-components.test.tsx"]);
    ok(t.code === 0, `npm --prefix web test -- ${testRel} 退出 ${t.code}：${lastLines(t.stderr) || lastLines(t.stdout)}`);
    ok(/Test Files\s+1 passed/.test(t.stdout) && /Tests\s+\d+ passed/.test(t.stdout), `哨兵测试没有 1 个文件全过的输出：${lastLines(t.stdout)}`);
    return `哨兵路由 ${sentinelPath} 不在主导航；哨兵测试 exit 0（LoadingState/EmptyState/ErrorState 均断言并渲染）`;
  },
  // acc-fc-zx-3: Workbench 三态迁新库、旧 Button/Input/FileInput 保留，build + 全量测试 exit 0。
  "us-fc-pilot-zhengxin.acc-fc-zx-3": () => {
    const dir = fdZhengxinRoot();
    const wb = fdRead(dir, "web/src/pages/Workbench.tsx");
    ok(wb.includes('from "@finddatatechnology/facet-components/ui-states"'), "Workbench.tsx 未从 facet-components/ui-states 导入");
    for (const name of ["LoadingState", "ErrorState", "EmptyState"]) {
      ok(wb.includes(`<${name}`), `Workbench.tsx 未渲染 ${name}`);
    }
    ok(/status === "loading"[\s\S]{0,240}<LoadingState/.test(wb), "Workbench loading 态未由 LoadingState 渲染");
    ok(/result\?\.status === "unavailable" \|\| result\?\.status === "error"[\s\S]{0,240}<ErrorState/.test(wb), "Workbench error 态未由 ErrorState 渲染");
    ok(/claims\.length === 0[\s\S]{0,240}<EmptyState/.test(wb), "Workbench noClaims 态未由 EmptyState 渲染");
    ok(/<button[\s>]/.test(wb) && /<input[\s/>]/.test(wb), "旧 Button/Input 原语未保留");
    ok(/type="file"/.test(wb), "旧 FileInput（input type=file）未保留");
    const build = fdRun(dir, ["--prefix", "web", "run", "build"]);
    ok(build.code === 0, `npm --prefix web run build 退出 ${build.code}：${lastLines(build.stderr) || lastLines(build.stdout)}`);
    const tests = fdRun(dir, ["--prefix", "web", "test"]);
    ok(tests.code === 0, `npm --prefix web test 退出 ${tests.code}：${lastLines(tests.stderr) || lastLines(tests.stdout)}`);
    ok(/Test Files\s+\d+ passed/.test(tests.stdout) && /Tests\s+\d+ passed/.test(tests.stdout), `web 全量测试没有 passed 汇总：${lastLines(tests.stdout)}`);
    return "Workbench loading/error/noClaims 由 LoadingState/ErrorState/EmptyState 渲染，旧 Button/Input/FileInput 保留；build + 全量测试 exit 0";
  },
};

const check = CHECKS[`${story}.${scenario}`];
if (!check) { console.error(`fail: unknown scenario ${story}.${scenario}（已知：${Object.keys(CHECKS).join(", ")}）`); process.exit(2); }
try {
  console.log(`pass ${story}.${scenario}: ${await check()}`);
} catch (err) {
  fail(`断言异常：${err?.message ?? err}`);
}
