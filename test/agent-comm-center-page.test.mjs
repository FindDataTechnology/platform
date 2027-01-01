// 交流中心页面测试（add-facet-comm-center 1.2）。
//
// 两层，都是「判据自己会红」的：
//   1) 纯逻辑：页面里的可测函数（查询拼装 / 地址归一 / due 文案 / refs 落点 / 动作门卫 /
//      列定义）在 node --test 里直接验证。web 无组件测试设施（无 vitest/testing-library），
//      范式同 memory-dashboard.test.mjs：把 .tsx 转译后装载（组件体在 import 期不执行），
//      react / facet-components 以 data: URL 桩替换，只借它的导出面。转译器用 esbuild
//      （vite 构建 web/ 用的同一件，且是本树里唯一真能转译的一件——见 before() 里的说明）。
//   2) 静态审计（A1/A2/A3/A4）：路由注册、导航入口、页面调哪个端点、四种入口是否在盘、
//      有没有新引 `@/components/ui/*`。审计函数接受「源码字符串」，所以每条都带一个
//      反例样本 —— 缺端点的页面、写死消息数组的页面必须报违规，否则判据是空转。

import { test, before } from "node:test";
import assert from "node:assert/strict";
import { registerHooks, createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PAGE_PATH = join(ROOT, "web/src/pages/CommCenterPage.tsx");
const APP_PATH = join(ROOT, "web/src/App.tsx");
const SIDEBAR_PATH = join(ROOT, "web/src/components/Sidebar.tsx");
const SURFACES_PATH = join(ROOT, "packages/core/src/lib/surfaces.ts");
const ZH_LOCALE_PATH = join(ROOT, "web/src/locales/zh-CN/common.json");

let mod;

before(async () => {
  // Transpiler: esbuild (the same engine vite builds web/ with), not typescript —
  // the workspace tree here resolves a `typescript` package that exposes only
  // `version` (no `transpileModule`), so the ts-based harness memory-dashboard
  // uses cannot load a page on this machine. esbuild ships with the web build.
  const requireFromWeb = createRequire(join(ROOT, "web/package.json"));
  const esbuild = requireFromWeb("esbuild");
  const CURATED = [
    "export default {};",
    "export const useCallback = () => () => {};",
    "export const useEffect = () => {};",
    "export const useMemo = () => () => {};",
    "export const useState = (init) => [init, () => {}];",
    "export const useTranslation = () => ({ t: (k, o) => o?.defaultValue ?? k, i18n: { exists: () => false } });",
    "export const jsx = () => null;",
    "export const jsxs = () => null;",
    "export const Fragment = () => null;",
    "export const EmptyState = () => null;",
    "export const FilterBar = () => null;",
    "export const LoadingState = () => null;",
    "export const MasterDetail = () => null;",
  ];
  const pageSrc = readFileSync(PAGE_PATH, "utf8");
  // Derive the fallback exports from the page's own imports: a component the page
  // adds later links against an inert `() => null` instead of breaking every case
  // with "does not provide an export named …". (Same lesson as memory-dashboard.)
  const imported = new Set();
  for (const match of pageSrc.matchAll(/import\s+(?:[\w$*]+\s*,?\s*)?(?:type\s+)?\{([^}]*)\}\s*from\s*["']([^"']+)["']/g)) {
    const [, names, specifier] = match;
    if (!stubbedSpecifier(specifier)) continue;
    for (const part of names.split(",")) {
      const name = part.trim().replace(/^type\s+/, "").split(/\s+as\s+/)[0].trim();
      if (name) imported.add(name);
    }
  }
  const curated = new Set(CURATED.map((line) => /export const ([\w$]+)/.exec(line)?.[1]).filter(Boolean));
  const fallbacks = [...imported].filter((name) => !curated.has(name)).sort();
  const STUB = "data:text/javascript," + encodeURIComponent(
    [...CURATED, ...fallbacks.map((name) => `export const ${name} = () => null;`)].join("\n"),
  );
  registerHooks({
    resolve(specifier, context, next) {
      if (stubbedSpecifier(specifier)) return { url: STUB, shortCircuit: true };
      return next(specifier, context);
    },
    load(url, context, next) {
      if (url.endsWith(".tsx") || url.endsWith(".ts")) {
        const src = readFileSync(new URL(url).pathname, "utf8");
        const out = esbuild.transformSync(src, {
          loader: "tsx",
          format: "esm",
          target: "es2022",
          jsx: "automatic",
          sourcefile: url,
        }).code;
        return { format: "module", source: out, shortCircuit: true };
      }
      return next(url, context);
    },
  });
  mod = await import(`file://${PAGE_PATH}`);
});

function stubbedSpecifier(specifier) {
  return (
    specifier === "react" ||
    specifier.startsWith("react/") ||
    specifier === "react-i18next" ||
    (specifier.startsWith("@") && specifier.includes("facet-components"))
  );
}

/* ── 1) 查询拼装：四种入口各自的过滤，空值不过滤 ───────────────────────────── */

test("buildMessagesQuery: 收件箱=按地址过滤，缺省 limit=50，不带 overdue/q", () => {
  const q = mod.buildMessagesQuery({ view: "inbox", address: " role:tide-steward " });
  assert.deepEqual(q, { to: "role:tide-steward", limit: "50" });
});

test("buildMessagesQuery: 主题地址裸 id 补成 topic:，缺省给告警流", () => {
  assert.equal(mod.buildMessagesQuery({ view: "topic", address: "ops.alerts" }).to, "topic:ops.alerts");
  assert.equal(mod.buildMessagesQuery({ view: "topic", address: "topic:ops.builds" }).to, "topic:ops.builds");
  assert.equal(mod.buildMessagesQuery({ view: "topic" }).to, mod.DEFAULT_TOPIC_ADDRESS);
});

test("buildMessagesQuery: 欠账=overdue=1（义务判在服务端），地址可选", () => {
  assert.deepEqual(mod.buildMessagesQuery({ view: "overdue" }), { overdue: "1", limit: "50" });
  assert.deepEqual(mod.buildMessagesQuery({ view: "overdue", address: "user:owner" }), {
    to: "user:owner",
    overdue: "1",
    limit: "50",
  });
});

test("buildMessagesQuery: 搜索透传 q，state=all 等于不过滤、具体 state 透传", () => {
  assert.deepEqual(mod.buildMessagesQuery({ view: "search", q: " 卡点 " }), { q: "卡点", limit: "50" });
  assert.deepEqual(mod.buildMessagesQuery({ view: "inbox", state: "all" }), { limit: "50" });
  assert.deepEqual(mod.buildMessagesQuery({ view: "inbox", state: "open" }), { state: "open", limit: "50" });
});

test("buildMessagesQuery: 未知视图落回收件箱（不是静默「全部」）；非法 limit 回缺省", () => {
  assert.deepEqual(mod.buildMessagesQuery({ view: "whatever", address: "agent:x" }), { to: "agent:x", limit: "50" });
  assert.equal(mod.buildMessagesQuery({ limit: -3 }).limit, "50");
  assert.equal(mod.buildMessagesQuery({ limit: "12" }).limit, "12");
});

test("queryString: 无参数给空串（不留裸 ?），值做 URL 编码", () => {
  assert.equal(mod.queryString({}), "");
  assert.equal(mod.queryString(mod.buildMessagesQuery({ view: "inbox", address: "role:tide-steward" })),
    "?to=role%3Atide-steward&limit=50");
});

/* ── 2) 端点：A2 的判据锚点 ───────────────────────────────────────────────── */

test("messagesUrl / messageUrl / messageActionUrl: 全部落在 /api/agent-messages", () => {
  assert.equal(
    mod.messagesUrl("", { view: "inbox", address: "role:tide-steward" }),
    "/api/agent-messages?to=role%3Atide-steward&limit=50",
  );
  assert.equal(mod.messagesUrl(""), "/api/agent-messages?limit=50");
  assert.equal(mod.messageUrl("", "amsg_1"), `${mod.MESSAGES_ENDPOINT}/amsg_1`);
  assert.equal(mod.messageActionUrl("", "amsg_1", "ack"), `${mod.MESSAGES_ENDPOINT}/amsg_1/ack`);
  assert.equal(mod.messageActionUrl("", "amsg_1", "resolve"), `${mod.MESSAGES_ENDPOINT}/amsg_1/resolve`);
  assert.equal(mod.messageActionUrl("", "amsg_1", "reply"), `${mod.MESSAGES_ENDPOINT}/amsg_1/reply`);
  assert.equal(mod.messageUrl("/base", "a/b"), "/base/api/agent-messages/a%2Fb");
});

test("messageActionUrl: 未知动作直接抛（不静默打错端点）", () => {
  assert.throws(() => mod.messageActionUrl("", "x", "delete"), /unknown action/);
});

/* ── 3) due / 时间戳文案 ─────────────────────────────────────────────────── */

const NOW = new Date(2026, 11, 24, 10, 0, 0).getTime();

test("formatDuration: 分/时/天三档，分钟以下不装精确", () => {
  assert.equal(mod.formatDuration(30_000), "不到 1 分钟");
  assert.equal(mod.formatDuration(5 * 60_000), "5 分钟");
  assert.equal(mod.formatDuration(3 * 3600_000), "3 小时");
  assert.equal(mod.formatDuration(72 * 3600_000), "3 天");
  assert.equal(mod.formatDuration("nope"), "");
});

test("formatDue: 无期限是 —，逾期说已逾期，未到期说还剩", () => {
  assert.equal(mod.formatDue(null, NOW), "—");
  assert.equal(mod.formatDue(0, NOW), "—");
  assert.equal(mod.formatDue("x", NOW), "—");
  assert.equal(mod.formatDue(NOW - 2 * 3600_000, NOW), "已逾期 2 小时");
  assert.equal(mod.formatDue(NOW + 45 * 60_000, NOW), "剩 45 分钟");
});

test("formatStamp: 本地时区 MM-DD HH:mm，无效值 —", () => {
  const ts = new Date(2026, 11, 24, 9, 5, 0).getTime();
  assert.equal(mod.formatStamp(ts), "12-24 09:05");
  assert.equal(mod.formatStamp(0), "—");
  assert.equal(mod.formatStamp(undefined), "—");
});

/* ── 4) refs 落点：有真实过滤入口才给链接 ─────────────────────────────────── */

test("refTarget: change: → /tide 的 change 过滤（本仓真有的落点）", () => {
  const r = mod.refTarget("change:add-facet-comm-center");
  assert.equal(r.kind, "change");
  assert.equal(r.id, "add-facet-comm-center");
  assert.equal(r.href, "/tide?change=add-facet-comm-center");
});

test("refTarget: url 原样、task:/sha: 不编造链接", () => {
  assert.equal(mod.refTarget("https://x.test/y").href, "https://x.test/y");
  assert.deepEqual(mod.refTarget("task:bl-add--1.2"), { kind: "task", id: "bl-add--1.2", label: "task:bl-add--1.2", href: null });
  assert.equal(mod.refTarget("sha:1228c1c86f").href, null);
  assert.equal(mod.refTarget(""), null);
  assert.equal(mod.refTarget("nocolon").href, null);
});

test("refTargets: 数组/单值/空 都归一，重复与空串不进入渲染", () => {
  const out = mod.refTargets(["change:c1", "change:c1", "", null, "delivery:m1"]);
  assert.deepEqual(out.map((r) => r.label), ["change:c1", "change:c1", "delivery:m1"]);
  assert.deepEqual(mod.refTargets("change:c1").map((r) => r.label), ["change:c1"]);
  assert.deepEqual(mod.refTargets(undefined), []);
});

test("formatAddr: { kind, id } 对象与已拍平字符串都渲染成 kind:id（不出现 [object Object]）", () => {
  assert.equal(mod.formatAddr({ kind: "role", id: "tide-worker" }), "role:tide-worker");
  assert.equal(mod.formatAddr("role:tide-steward"), "role:tide-steward");
  assert.equal(mod.formatAddr({ kind: "role" }), "role");
  assert.equal(mod.formatAddr({ id: "x" }), "x");
  assert.equal(mod.formatAddr(null), "");
  assert.equal(mod.formatAddr(undefined), "");
});

/* ── 5) 动作门卫：与账本状态机同口径 ─────────────────────────────────────── */

test("canAck/canResolve/canReply 对齐 lib/agent-message.js 的 TRANSITIONS", () => {
  assert.equal(mod.canAck("open"), true);
  assert.equal(mod.canAck("acked"), false);
  assert.equal(mod.canResolve("open"), true);
  assert.equal(mod.canResolve("acked"), true);
  assert.equal(mod.canResolve("answered"), true);
  assert.equal(mod.canResolve("resolved"), false);
  assert.equal(mod.canResolve("expired"), false);
  assert.equal(mod.canReply("open"), true);
  // 负例：acked / answered 的父消息不能再 reply（后端 canTransition(...,"answered") 为 false → 409）
  assert.equal(mod.canReply("acked"), false);
  assert.equal(mod.canReply("answered"), false);
  assert.equal(mod.canReply("resolved"), false);
  assert.equal(mod.canReply("expired"), false);
  assert.deepEqual([...mod.TERMINAL_STATES], ["resolved", "expired"]);
});

/* ── 6) 列定义：A3 的 form/state/priority/from→to/due/occurrences/refs ─────── */

test("buildColumns: 七列齐（含 refs）、顺序稳定，未知 form 原样露出（不缩成中性标签）", () => {
  const cols = mod.buildColumns(NOW);
  assert.deepEqual(cols.map((c) => c.key), ["form", "state", "priority", "title", "route", "due", "refs"]);
  assert.equal(mod.formLabel("request"), "请办");
  assert.equal(mod.formLabel("brand_new_form"), "brand_new_form");
  assert.equal(mod.stateLabel("acked"), "已认领");
  assert.equal(mod.stateLabel("mystery"), "mystery");
  assert.equal(mod.priorityLabel("urgent"), "紧急");
  assert.equal(mod.formLabel(""), "—");
});

test("buildColumns: 每列 render 可调用（不抛），due 文案跟着 now 走，refs 列渲染全部 refs", () => {
  const cols = mod.buildColumns(NOW);
  const row = { id: "amsg_1", form: "request", state: "open", priority: "high", title: "卡点", dueAt: NOW - 30_000, occurrences: 2, refs: ["change:add-facet-comm-center", "sha:abc123"] };
  for (const col of cols) {
    if (typeof col.render === "function") col.render(row, { index: 0, column: col });
    else assert.ok(col.key);
  }
  const refsCol = cols.find((c) => c.key === "refs");
  assert.ok(refsCol, "buildColumns must include a refs column (spec: 列表区 MUST 展示 refs)");
  assert.ok(typeof refsCol.render === "function");
  // render 结果在测试桩里是 null（jsx 被替换成空函数），所以落点用页面源码断言：
  // refs 列必须走 refTargets(row.refs) 渲染真实 refs，而不是留空。
  const pageSrc = readFileSync(PAGE_PATH, "utf8");
  assert.ok(/key:\s*"refs"/.test(pageSrc));
  assert.ok(/refTargets\(row\.refs\)/.test(pageSrc));
  assert.equal(mod.formatDue(row.dueAt, NOW), "已逾期 不到 1 分钟");
  assert.equal(mod.formatDue(NOW - 60_000, NOW), "已逾期 1 分钟");
});

/* ── 7) 静态审计（含反例，证明判据会红）──────────────────────────────────── */

/** A1: App.tsx 注册 /comm 且 lazy 加载 CommCenterPage。 */
function auditRoute(src) {
  const violations = [];
  if (!/lazy\(\(\)\s*=>\s*import\("@\/pages\/CommCenterPage"\)/.test(src)) {
    violations.push("no-lazy-import");
  }
  if (!/<Route\s+path="\/comm"\s+element=\{<CommCenterPage\s*\/>\}/.test(src)) {
    violations.push("no-route");
  }
  return violations;
}

/** A1: 导航注册表有「交流中心」入口指向 /comm，Sidebar 从注册表渲染该成员。 */
function auditSidebarEntry(sidebarSrc, surfacesSrc, localeSrc) {
  const violations = [];
  // The registry entry is the single source of the /comm surface + testId.
  if (!surfacesSrc.includes('slug: "comm"')) violations.push("no-comm-target");
  if (!surfacesSrc.includes('testId: "nav-comm"')) violations.push("no-testid");
  if (!/"comm":\s*"交流中心"/.test(localeSrc)) violations.push("no-label");
  // Sidebar derives its route from the registry slug and renders registry entries.
  if (!sidebarSrc.includes("navRoute(e.slug)") || !sidebarSrc.includes("data-testid={n.testId}")) {
    violations.push("sidebar-not-registry-driven");
  }
  return violations;
}

/** A2/A3/A4: 页面调真端点、四种入口在盘、无假数据、无新旧的 ui/* 依赖。 */
function auditPage(src) {
  const violations = [];
  if (!src.includes('MESSAGES_ENDPOINT = "/api/agent-messages"')) violations.push("no-endpoint");
  if (!/fetch\(messagesUrl\(/.test(src)) violations.push("no-list-fetch");
  if (!/fetch\(messageUrl\(/.test(src)) violations.push("no-thread-fetch");
  for (const action of ["messageActionUrl("]) {
    if (!src.includes(action)) violations.push("no-action-url");
  }
  for (const label of ["收件箱", "主题", "欠账", "搜索"]) {
    if (!src.includes(label)) violations.push(`no-view:${label}`);
  }
  if (!/setMessages\(Array\.isArray\(body\.messages\)/.test(src)) violations.push("no-server-populated-list");
  if (/useState<AgentMessageRow\[\]>\(\s*\[\s*\{/.test(src)) violations.push("hardcoded-message-array");
  for (const old of ["@/components/ui/page-shell", "@/components/ui/button", "@/components/ui/states-kit"]) {
    if (src.includes(old)) violations.push(`frozen-old-primitive:${old}`);
  }
  return violations;
}

test("A1 路由：真 App.tsx 通过；没有 /comm 注册的样本必须红", () => {
  const real = readFileSync(APP_PATH, "utf8");
  assert.deepEqual(auditRoute(real), []);
  const withoutComm = real
    .replace(/const CommCenterPage[\s\S]*?\n\n/, "")
    .replace(/<Route path="\/comm"[\s\S]*?\/>\n/, "");
  assert.deepEqual(auditRoute(withoutComm), ["no-lazy-import", "no-route"]);
});

test("A1 导航：真注册表 + Sidebar 通过；缺入口的样本必须红", () => {
  const sidebar = readFileSync(SIDEBAR_PATH, "utf8");
  const surfaces = readFileSync(SURFACES_PATH, "utf8");
  const locale = readFileSync(ZH_LOCALE_PATH, "utf8");
  assert.deepEqual(auditSidebarEntry(sidebar, surfaces, locale), []);
  // Mutate the registry: drop the comm entry.
  const missing = surfaces.replace(/\{\s*container:\s*"nav",\s*slug:\s*"comm"[^\n]*\n/, "");
  const missingViolations = auditSidebarEntry(sidebar, missing, locale);
  assert.ok(missingViolations.includes("no-comm-target"));
  assert.ok(missingViolations.includes("no-testid"));
  // Mutate the label: "有一个入口但看不出它是什么".
  const renamed = locale.replaceAll(/"comm":\s*"交流中心"/g, '"comm": "通讯录"');
  assert.ok(auditSidebarEntry(sidebar, surfaces, renamed).includes("no-label"));
  // Mutate the target: testid kept but the registry testId changes.
  const mistargeted = surfaces.replace('testId: "nav-comm"', 'testId: "nav-community"');
  assert.ok(auditSidebarEntry(sidebar, mistargeted, locale).includes("no-testid"));
  // A sidebar that hardcodes its entry list instead of deriving routes from the registry is red.
  const hardcoded = sidebar.replace(/navRoute\(e\.slug\)/g, '"/comm"');
  assert.ok(auditSidebarEntry(hardcoded, surfaces, locale).includes("sidebar-not-registry-driven"));
});

test("A2/A3/A4 页面：真文件通过；假数据页面/缺端点页面必须红", () => {
  const real = readFileSync(PAGE_PATH, "utf8");
  assert.deepEqual(auditPage(real), []);

  const fake = [
    'const fake = "x";',
    "export function CommCenterPage() {",
    "  const [messages, setMessages] = useState<AgentMessageRow[]>([{ id: \"a\", title: \"收件箱 主题 欠账 搜索\" }]);",
    "  return null;",
    "}",
  ].join("\n");
  const fakeViolations = auditPage(fake);
  assert.ok(fakeViolations.includes("no-endpoint"), "缺 /api/agent-messages 必须红");
  assert.ok(fakeViolations.includes("hardcoded-message-array"), "写死消息数组必须红");
  assert.ok(fakeViolations.includes("no-server-populated-list"), "不经服务端 messages 必须红");

  const oldPrim = real.replace("import { useCallback", 'import "@/components/ui/page-shell";\nimport { useCallback');
  assert.ok(auditPage(oldPrim).some((v) => v.startsWith("frozen-old-primitive")));
});


test("refHref（facet #/comm 接线）：columns 与 ThreadPane 都收到同一 mapper，不再出现裸 ref.href 导致 hrefOf 未定义", () => {
  const pageSrc = readFileSync(PAGE_PATH, "utf8");
  assert.ok(/function ThreadPane\(\{[\s\S]*?refHref\?: RefHref;[\s\S]*?\}\)/.test(pageSrc));
  assert.ok(/<ThreadPane\s+message=\{row\}\s+onChanged=\{bumpRefresh\}\s+refHref=\{refHref\}/.test(pageSrc));
  assert.ok(!/href=\{ref\.href\}/.test(pageSrc), "refs 链接必须经 hrefOf() 映射（默认恒等，facet 传 #hash 改写）");
});
