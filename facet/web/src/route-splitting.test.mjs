// facet 壳层路由按需加载（surface budget: facetHost）回归判据。
//
// 2027-01-01：facet/web 的入口 chunk 曾是 764.9KB gzip（预算 760KB，CI 红）——
// App.tsx 把 30+ 个路由视图全部静态 import，首屏在画任何东西之前就要下载
// 整个产品（workbench / chat / infra / studio / fleets / docs…）。
// 现在每个路由视图都是 lazy(() => import(...))，入口只留壳层，Suspense 边界
// 给一行加载态；⌘K 检索面板与对话窗只在打开时加载（关闭态本来返回 null）。
//
// 本判据不跑浏览器、不 build：直接读 App.tsx 源码钉住"哪些模块不许再被静态
// import"（防回退），并对抽出来的 team-console-path.ts 做纯函数表测试。
//
// Run: node --test facet/web/src/route-splitting.test.mjs
import assert from "node:assert/strict";
import { test, describe } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { slugFromPath } from "./team-console-path.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = readFileSync(path.join(HERE, "App.tsx"), "utf8");

/** 这些模块只许经 lazy(() => import(...)) 进入入口 chunk。 */
const LAZY_ONLY = [
  "./CurateView",
  "./DocsView",
  "./DomainsView",
  "./DomainDetailView",
  "./ObjectDocsView",
  "./FleetsView",
  "./ExposeView",
  "./RbacView",
  "./WorkbenchView",
  "./WorkbenchSpecView",
  "./BoardWorkbenchView",
  "./InfraView",
  "./PackWorkbenchView",
  "./HomeView",
  "./HumanBoardView",
  "./EntryView",
  "./CatalogView",
  "./MineView",
  "./MyPacksPanel",
  "./StudioView",
  "./SettingsView",
  "./TeamConsoleView",
  "./LegalView",
  "./ConversationTranscript",
  "./ChatEntryView",
  "@platform/core/shared/components/packs/PackMarketView",
  "@platform/core/shared/components/packs/PackDetailPage",
  "@platform/core/shared/components/domain/AbilityCatalogView",
  "@platform/core/shared/components/domain/AbilityPortfolioBoard",
  "@platform/core/shared/components/domain/AbilityDetailView",
  "@platform/core/shared/components/search/GlobalFindPalette",
  "@platform/core/shared/pages/CommCenterPage",
];

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

describe("facet/web entry code-splitting", () => {
  test("no route view module is statically imported into the entry chunk", () => {
    for (const spec of LAZY_ONLY) {
      // static value import: `import { … } from "<spec>"` / `import X from "<spec>"` (type-only erased)
      const staticRe = new RegExp(`^import\\s+(?!type\\b)[^\\n]*from\\s+"${escapeRe(spec)}"`, "m");
      assert.equal(staticRe.test(APP), false, `${spec} must be loaded via lazy(() => import("${spec}"))`);
      // dynamic import must exist for it (otherwise the view is dead / renamed)
      const dynRe = new RegExp(`import\\("${escapeRe(spec)}"\\)`);
      assert.equal(dynRe.test(APP), true, `${spec} must be referenced by a lazy dynamic import`);
    }
  });

  test("shell keeps one Suspense boundary with a named loading state", () => {
    assert.match(APP, /import\s*\{[^}]*\bSuspense\b[^}]*\blazy\b[^}]*\}\s*from\s*"react"/);
    assert.match(APP, /<Suspense[\s\S]*?data-testid="facet-view-loading"/);
    assert.match(APP, /<Suspense[\s\S]*?>\s*\{?[\s\S]*?<\/ErrorBoundary>/);
    const lazyCount = (APP.match(/\blazy\(\(\)\s*=>/g) ?? []).length;
    // ObjectDocsView.tsx exports two views (list + detail) → one extra lazy() over LAZY_ONLY.
    assert.ok(lazyCount >= LAZY_ONLY.length + 1, `expected >= ${LAZY_ONLY.length + 1} lazy() declarations, saw ${lazyCount}`);
  });

  test("overlays load only when opened (no eager chunk on a closed shell)", () => {
    assert.match(APP, /\{chatTarget !== null && \(\s*<Suspense fallback=\{null\}>\s*<ConversationWindow/);
    assert.match(APP, /\{workbenchChatContext !== null && \(\s*<Suspense fallback=\{null\}>\s*<ConversationWindow/);
    assert.match(APP, /\{findOpen && \(\s*<Suspense fallback=\{null\}>\s*<GlobalFindPalette/);
    // closed-state early return in both overlays is what makes conditional mounting safe
    const palette = readFileSync(path.join(HERE, "..", "..", "..", "packages", "core", "src", "shared", "components", "search", "GlobalFindPalette.tsx"), "utf8");
    assert.match(palette, /if \(!open\) return null;/);
    const transcript = readFileSync(path.join(HERE, "ConversationTranscript.tsx"), "utf8");
    assert.match(transcript, /if \(!open\) return null;/);
  });
});

describe("team-console-path slugFromPath", () => {
  test("matches only the path-addressed /t/<slug> share link", () => {
    assert.equal(slugFromPath("/t/acme"), "acme");
    assert.equal(slugFromPath("/t/acme/"), "acme");
    assert.equal(slugFromPath("/t/a%20b"), "a b");
    assert.equal(slugFromPath("/"), null);
    assert.equal(slugFromPath("/t/"), null);
    assert.equal(slugFromPath("/t/a/b"), null);
    assert.equal(slugFromPath("/x/t/acme"), null);
    assert.equal(slugFromPath("/t/acme?view=1"), null);
  });
});
