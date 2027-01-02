// FACET 可见面 IA 重排（2027-01-02）单源契约回归：
//   - 使用面四门（工作台/对话/能力/方案），控制台六项（tide/infra/expose/rbac/credentials/comm）；
//   - 旧 hash（catalog/objects/studio/fleets/mcp）有兼容跳转，不产生死链；
//   - 五语 locale 无 dotted 字面 key，方案/能力域/运行观测/Tide 构建等改名已落到嵌套键；
//   - 能力域与建设看板只认版本化注册表的已发布 Ability，不再用 73 条领域声明冒充已发布；
//   - #/chat 默认只呈现对话，Harness/模型/工作目录/经典 dsh 入口收进「执行设置」。
//
// 运行：node scripts/test-facet-surface-ia.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const nav = read("facet/web/src/nav-model.ts");
const app = read("facet/web/src/App.tsx");
const domains = read("facet/web/src/DomainsView.tsx");
const board = read("packages/core/src/shared/components/domain/AbilityPortfolioBoard.tsx");
const chat = read("facet/web/src/AcpChatView.tsx");
const chatFlat = chat.replace(/\s+/g, " ");

// 1) 主行四门 + 控制台六项
const primary = nav.match(/export function primaryNav[\s\S]*?\n}/)?.[0] ?? "";
assert.match(primary, /const chat = entry\("chat", "nav\.chat", "#\/chat"\);/);
assert.match(primary, /const abilities = entry\("abilities", "facetNav\.abilities", "#\/abilities"/);
assert.match(primary, /const solutions = entry\("packs", "facetNav\.solutions", "#\/packs"/);
assert.match(primary, /if \(!signedIn\) return \[chat, abilities, solutions\];/);
assert.match(primary, /return \[\s*entry\("home", "facetShell\.entries\.home", HOME_HASH\),\s*chat,\s*abilities,\s*solutions,\s*\];/);
assert.equal((primary.match(/entry\("home"/g) ?? []).length, 1, "主行只有一个工作台入口");
const consoleFn = nav.match(/export function consoleNav[\s\S]*?\n}/)?.[0] ?? "";
assert.match(consoleFn, /return \[\s*entry\("tide"[\s\S]*?entry\("infra"[\s\S]*?entry\("expose"[\s\S]*?entry\("rbac"[\s\S]*?entry\("credentials"[\s\S]*?entry\("comm"[\s\S]*?\];/);
assert.equal((consoleFn.match(/entry\("/g) ?? []).length, 6, "控制台菜单应有 6 项（含凭据）");
for (const gone of ["studio", "fleets", "mine", "settings"]) {
  assert.equal(new RegExp(`entry\\("${gone}"`).test(consoleFn), false, `控制台不应再有 ${gone} 入口`);
}
// 个人页不点亮主行/控制台
assert.equal(/mine:\s*"tide"|curate:\s*"rbac"|settings:\s*"tide"/.test(nav), false, "个人页不点亮控制台");

// 2) 旧入口兼容跳转
for (const [from, to] of [
  ['path === "#/catalog"', '#/abilities'],
  ['path === "#/objects"', '#/packs'],
  ['path === "#/studio"', '#/tide'],
  ['path === "#/fleets"', '#/tide'],
]) {
  assert.ok(app.includes(from), `App.tsx 缺少旧路由判定 ${from}`);
  assert.ok(app.includes(`next = "${to}"`), `App.tsx 缺少跳转目标 ${to}`);
}
assert.match(app, /hash = canonicalHash\(hash\);/);
assert.match(app, /window\.location\.hash = canonical;/);
assert.equal(app.includes('chars="谦"'), false, "品牌字标不残留旧字");

// 3) 五语 locale：无 dotted 字面 key，改名落到真正的嵌套键
const locs = ["zh-CN", "en", "ja", "fr", "es"];
const expectEntries = {
  "zh-CN": ["方案市场", "能力域", "Tide 构建", "运行观测", "我的方案"],
  en: ["Solution market", "Ability domains", "Tide build", "Runtime observability", "My solutions"],
  ja: ["ソリューション市場", "能力ドメイン", "Tide ビルド", "実行観測", "マイソリューション"],
  fr: ["Marché des solutions", "Domaines de capacités", "Construction Tide", "Observabilité d’exécution", "Mes solutions"],
  es: ["Mercado de soluciones", "Dominios de capacidades", "Construcción Tide", "Observabilidad de ejecución", "Mis soluciones"],
};
for (const loc of locs) {
  const j = JSON.parse(read(`packages/core/src/shared/locales/${loc}/common.json`));
  for (const sec of ["facetNav", "facetShell", "facetHome", "facetDomains"]) {
    for (const key of Object.keys(j[sec] ?? {})) {
      assert.equal(key.includes("."), false, `${loc}.${sec} 存在 dotted 字面 key: ${key}`);
    }
  }
  const e = j.facetShell.entries;
  const got = [e.packs, e.domains, e.tide, e.infra, e.mypacks];
  assert.deepEqual(got, expectEntries[loc], `${loc} 方案/能力域/Tide/运行观测/我的方案 文案不对`);
  assert.equal(j.facetShell.account.mypacks, expectEntries[loc][4], `${loc} 账号菜单我的方案`);
  assert.equal(j.facetHome.actions.packs, expectEntries[loc][0], `${loc} 首页方案入口`);
  assert.ok(j.facetNav.solutions, `${loc} 缺 facetNav.solutions`);
}

// 4) 能力口径：首页/DomainsView 并行拉 /api/abilities；建设看板不拿 73 当已发布
const home = read("facet/web/src/HomeView.tsx");
assert.match(home, /readFace<unknown>\("\/api\/abilities"/);
assert.match(home, /published: published\.ok \? \(published\.data as never\) : null/);
assert.match(domains, /fetch\("\/api\/abilities"\)/);
assert.match(domains, /publishedIds/);
assert.match(domains, /publishedTotal/);
assert.equal(domains.includes("#/objects"), false, "能力域不再把用户引向旧 objects 入口");
assert.match(domains, /domain-packs-link/);
assert.match(domains, /蓝图声明 \$\{abilityTotal\} 条（规划口径，非已发布）/);
assert.equal(/\/ \{summary\.abilitiesDeclared\}/.test(board), false, "建设看板 KPI 不再显示 45 / 73");
assert.ok(board.includes("只作规划缺口，不计入已发布"));

// 5) 对话使用面：执行设置默认折叠
assert.match(chat, /const \[advancedOpen, setAdvancedOpen\] = useState\(false\);/);
assert.ok(chatFlat.includes('{advancedOpen && ( <div className="flex min-w-0 max-w-full items-center gap-1">'), "Harness/模型选择器应在 advancedOpen 内");
assert.ok(chatFlat.includes('{advancedOpen && ( <div className="flex h-9 shrink-0 items-center gap-2 border-b border-border/70 bg-card/70 px-3">'), "工作目录条应在 advancedOpen 内");
assert.match(chat, /advancedOpen && \(\s*<div[^>]*data-testid="acp-welcome-current"/);
assert.match(chat, /advancedOpen && \(\s*<div[^>]*data-testid="acp-harness-cards"/);
assert.match(chat, /data-testid="acp-advanced-toggle"/);
assert.match(chat, /data-testid="acp-advanced-sidebar"[\s\S]*?data-testid="acp-open-classic"/);
assert.equal(chat.includes("选一个 Harness，描述你要完成的事"), false, "欢迎语不再先讲 Harness");
assert.equal(chat.includes("多 Harness · 按工作区"), false, "侧栏不再以多 Harness 为标题");

console.log("PASS facet surface IA: 4 primary doors, legacy redirects, 5 locales, 45-published counts, collapsed chat execution settings");
