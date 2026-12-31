// mobile-control-plane-tier2: 第二梯队控制面 —— 协议/隐私两页、能力详情两页、
// 三端分类与真实入站导航的判据回归。
//
// 三类必带负例（都在本文件里自证会判红）：
//   1. 503 ≠ 404：能力库没起来（503）与实例没有能力目录面（404）必须走不同分支，
//      丢掉 503 语义 → 判红；
//   2. 未知 abilityId：必须显示「未找到该能力」，不拿别的条目顶替；
//   3. 注册 ≠ 可达：app.config / CORE_ROUTES 里登记了不等于有真实入站导航，
//      控制面/资源页没有导航到它 → 判红。
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CORE_ROUTES, PAGES, scanSource } from "../scripts/verify-miniapp-zhiyu-pages.mjs";
import { parseAppRoutes, parseMiniappConfig } from "../scripts/mobile-parity-gate.mjs";
import {
  LEGAL_DOCS,
  legalFailureMessage,
  legalPageState,
  legalViewState,
  loadLegalDocument,
  normalizeLegalResponse,
} from "../miniapp/src/pages/legal/legal-doc.ts";
import {
  abilityStatus,
  findAbilityById,
  normalizeAbilityId,
  resolveAbilityDetail,
} from "../app/src/lib/ability-detail-model.ts";
import { APP_LEGAL_DOCS, legalDocEntry } from "../app/src/lib/legal-doc.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");

const MINIAPP_LEGAL_PAGES = ["miniapp/src/pages/legal/terms/index.tsx", "miniapp/src/pages/legal/privacy/index.tsx"];
const ABILITY_PAGES = ["miniapp/src/pages/ability-detail/index.tsx", "app/src/app/ability-detail.tsx"];

function triStateProblems(p, src) {
  const problems = [];
  if (!/data-page-state|pageState|notice|error/.test(src)) problems.push(`${p} 未区分三态`);
  if (p.includes("legal")) {
    if (!/terms|privacy/i.test(src)) problems.push(`${p} 未写条款正文`);
    if (/row\.updatedAt/.test(src)) problems.push(`${p} 上屏原始时间戳`);
  }
  return problems;
}

function abilityAuditProblems(p, src) {
  const problems = [];
  if (!/data-page-state|pageState|notice|error/.test(src)) problems.push(`${p} 未区分三态`);
  if (!/fetchAbilities/.test(src)) problems.push(`${p} 未走内核 fetchAbilities`);
  // 503 分支必须先于 404，且两个谓词都在（只看函数调用，不看 import 行）。
  const u = src.indexOf("isControlPlaneUnavailable(");
  const a = src.indexOf("isControlPlaneAbsent(");
  if (u < 0) problems.push(`${p} 未区分 503（缺 isControlPlaneUnavailable 分支）`);
  if (a < 0) problems.push(`${p} 未区分 404（缺 isControlPlaneAbsent 分支）`);
  if (u >= 0 && a >= 0 && a < u) problems.push(`${p} 404 分支抢在 503 前面`);
  if (!/未找到该能力|notFound|not_found/.test(src)) problems.push(`${p} 未知 abilityId 没有诚实失败态`);
  return problems;
}

test("协议/隐私正文与桌面同源，不编造条款；三态可判", () => {
  const web = JSON.parse(read("web/src/locales/zh-CN/common.json"));
  for (const kind of ["terms", "privacy"]) {
    assert.equal(LEGAL_DOCS[kind].title, web.legal[kind].title, `${kind} 标题与桌面不一致`);
    assert.equal(LEGAL_DOCS[kind].placeholder, web.legal[kind].placeholder, `${kind} 正文与桌面不一致`);
    assert.equal(legalViewState(LEGAL_DOCS[kind]), "ready");
  }
  assert.equal(legalViewState(null), "loading");
  assert.equal(legalPageState({ doc: null, failed: false }), "loading");
  assert.equal(legalPageState({ doc: null, failed: true }), "error");
  assert.equal(legalPageState({ doc: LEGAL_DOCS.terms, failed: true }), "error", "失败优先于已带正文");
  assert.equal(legalViewState({ ...LEGAL_DOCS.terms, placeholder: "   " }), "error", "空正文必须是 error 不是空白 ready");
  assert.match(legalFailureMessage("terms"), /读不到/);
  assert.match(legalFailureMessage("privacy"), /读不到/);
});

test("正文端点不可用 → 诚实失败态，不回落空白", async () => {
  assert.equal(normalizeLegalResponse("terms", { ok: false, status: 503 }), null);
  assert.equal(normalizeLegalResponse("terms", { ok: true, status: 404 }), null);
  assert.equal(normalizeLegalResponse("terms", { ok: true, status: 200, body: { title: "用户协议", placeholder: "" } }), null);
  const fromServer = normalizeLegalResponse("terms", {
    ok: true,
    status: 200,
    body: { title: "用户协议", placeholder: "服务端下发正文" },
  });
  assert.ok(fromServer);
  assert.equal(fromServer.placeholder, "服务端下发正文");
  assert.equal(fromServer.sourceNote, LEGAL_DOCS.terms.sourceNote, "服务端没给说明时用同源小字");
  await assert.rejects(
    () => loadLegalDocument("privacy", async () => ({ ok: false, status: 503 })),
    /unavailable/,
    "端点不可用必须抛错进入失败态，不能返回空正文",
  );
  const bundled = await loadLegalDocument("terms");
  assert.equal(bundled.placeholder, LEGAL_DOCS.terms.placeholder);
});

test("协议/隐私两页：三态契约 / 不摆原始时间戳 / 负例判红", () => {
  for (const p of MINIAPP_LEGAL_PAGES) {
    const src = read(p);
    assert.deepEqual(triStateProblems(p, src), [], p);
    assert.ok(src.includes("data-page-state"), `${p} 缺 data-page-state`);
    assert.ok(src.includes("legalFailureMessage"), `${p} 失败态没走统一文案`);
  }
  const terms = read(MINIAPP_LEGAL_PAGES[0]);
  const stripped = terms.replace(/data-page-state/g, "data-x");
  assert.ok(
    triStateProblems(MINIAPP_LEGAL_PAGES[0], stripped).length > 0,
    "负例未判红：丢掉 data-page-state 后三态判据仍通过",
  );
  // 负例：把原始时间戳塞回来必须判红
  const withRaw = terms.replace("doc.placeholder", "row.updatedAt");
  assert.ok(triStateProblems(MINIAPP_LEGAL_PAGES[0], withRaw).length > 0, "负例未判红：原始 updatedAt 上屏仍通过");
});

test("能力详情纯模型：未知 id 是 missing，不拿别的条目顶替", () => {
  const rows = [
    { id: "finance.report", name: "财报", domain: "finance", stableVersion: "1.0.0", latestVersion: "1.1.0", deprecated: false },
    { id: "legal.contract", name: "合同", domain: "legal", stableVersion: null, latestVersion: null, deprecated: true },
  ];
  assert.equal(normalizeAbilityId("  finance.report "), "finance.report");
  assert.equal(normalizeAbilityId(undefined), "");
  assert.equal(findAbilityById(rows, "finance.report")?.id, "finance.report");
  assert.equal(findAbilityById(rows, "FINANCE.REPORT")?.id, "finance.report", "大小写不敏感");
  assert.equal(findAbilityById(rows, "nope"), null);
  assert.equal(findAbilityById(rows, ""), null);

  assert.equal(resolveAbilityDetail({ abilityId: "finance.report", rows: null }).state, "loading");
  const unknown = resolveAbilityDetail({ abilityId: "nope", rows });
  assert.equal(unknown.state, "missing");
  assert.equal(unknown.ability, null, "未知 id 不得返回任何能力对象");
  const ready = resolveAbilityDetail({
    abilityId: "finance.report",
    rows,
    groups: [{ domain: "finance", items: [rows[0], { ...rows[0], id: "finance.extra" }] }],
  });
  assert.equal(ready.state, "ready");
  assert.equal(ready.domain, "finance");
  assert.equal(ready.siblingCount, 1);

  assert.equal(abilityStatus(rows[0]), "in_use");
  assert.equal(abilityStatus(rows[1]), "deprecated");
  assert.equal(abilityStatus({ id: "x", name: "x", domain: null, stableVersion: null, latestVersion: null, deprecated: false }), "unknown");
});

test("负例（未知 id）：把诚实失败态换掉，判据必须判红", () => {
  for (const p of ABILITY_PAGES) {
    const src = read(p);
    assert.match(src, /fetchAbilities/, `${p} 没走内核 fetchAbilities`);
    const broken = p.endsWith("ability-detail.tsx") && p.startsWith("miniapp")
      ? src.replace(/未找到该能力/, "暂无数据")
      : src.replace("未找到该能力", "暂无数据");
    // 小程序页直接含字面量；原生页用 i18n key，注释里保留同一句契约说明。
    if (p.startsWith("miniapp")) {
      assert.ok(
        abilityAuditProblems(p, broken).length > 0,
        `${p} 负例未判红：未知 id 诚实失败态被换掉仍通过`,
      );
    }
  }
  const appDetail = read("app/src/app/ability-detail.tsx");
  assert.match(appDetail, /未找到该能力|notFound|not_found/, "原生详情页缺未知 id 契约说明");
  assert.ok(appDetail.includes('t("abilityDetail.missing"'), "原生详情页缺键 t(abilityDetail.missing)");
  const zh = JSON.parse(read("app/src/i18n/zh-CN.json"));
  assert.match(zh.abilityDetail.missing, /未找到该能力/);
});

test("负例（503≠404）：丢掉 503 分支或把 404 抢前，判据必须判红", () => {
  for (const p of ABILITY_PAGES) {
    const src = read(p);
    assert.deepEqual(abilityAuditProblems(p, src), [], p);
    assert.match(src, /isControlPlaneUnavailable\(e\)/, `${p} 缺 503 分支`);
    assert.match(src, /isControlPlaneAbsent\(e\)/, `${p} 缺 404 分支`);
    const lost503 = src.replace("isControlPlaneUnavailable(e)", "isControlPlaneAbsent(e)");
    assert.ok(
      abilityAuditProblems(p, lost503).length > 0,
      `${p} 负例未判红：丢掉 503 语义仍通过`,
    );
  }
  // 两端的 503/404 文案各自不同（不是同一句话）
  const mini = read(ABILITY_PAGES[0]);
  assert.notEqual(
    /能力库还没起来/.test(mini) && /没有能力目录面/.test(mini),
    false,
    "小程序 503/404 提示必须区分开",
  );
  const app = read(ABILITY_PAGES[1]);
  assert.ok(app.includes('t("abilityDetail.unavailable")') && app.includes('t("abilityDetail.absent")'));
  const zh = JSON.parse(read("app/src/i18n/zh-CN.json"));
  assert.notEqual(zh.abilityDetail.unavailable, zh.abilityDetail.absent);
});

test("负例（注册≠可达）：页面登记齐全且有真实入站导航；拆掉入口即判红", () => {
  const cfg = read("miniapp/src/app.config.ts");
  const miniRoutes = parseMiniappConfig(cfg).pages;
  const appRoutes = parseAppRoutes(path.join(ROOT, "app/src/app"));
  for (const route of [
    "pages/legal/terms/index",
    "pages/legal/privacy/index",
    "pages/ability-detail/index",
  ]) {
    assert.ok(cfg.includes(route), `app.config 缺 ${route}`);
    assert.ok(miniRoutes.includes(route), `解析后的主包缺 ${route}`);
    assert.ok(CORE_ROUTES.includes(route), `verify 闸 CORE_ROUTES 缺 ${route}`);
    assert.ok(PAGES.includes(route), `verify 闸 PAGES 缺 ${route}`);
  }
  for (const route of ["/legal/terms", "/legal/privacy", "/ability-detail"]) {
    assert.ok(appRoutes.includes(route), `expo-router 路由表缺 ${route}`);
  }

  // 小程序：控制面必须有指向三页的真实导航（navigateTo url）。
  const controlSrc = read("miniapp/src/pages/control/index.tsx");
  const controlScan = scanSource("pages/control/index.tsx", controlSrc);
  const targets = new Set(controlScan.forward.map((e) => e.to.replace(/^\/+/, "")));
  for (const route of ["pages/legal/terms/index", "pages/legal/privacy/index", "pages/ability-detail/index"]) {
    assert.ok(targets.has(route), `控制面没有真实导航指向 ${route}`);
  }
  const noDetail = controlSrc.replace(/\/pages\/ability-detail\/index/g, "/pages/missing/index");
  const noDetailScan = scanSource("pages/control/index.tsx", noDetail);
  assert.ok(
    !noDetailScan.forward.some((e) => e.to.replace(/^\/+/, "") === "pages/ability-detail/index"),
    "负例构造失败",
  );
  assert.ok(
    !targets.has("pages/ability-detail/index") === false &&
      controlScan.forward.some((e) => e.to.includes("/pages/ability-detail/index")),
    "注册≠可达：ability-detail 必须有真实入站",
  );

  // 原生：资源页直达 ability-detail + 协议/隐私；能力组合页按 abilityId 下钻。
  const resources = read("app/src/app/(tabs)/resources.tsx");
  for (const literal of ['"/ability-detail"', '"/legal/terms"', '"/legal/privacy"']) {
    assert.ok(resources.includes(literal), `资源页缺真实入口 ${literal}`);
  }
  const noAbil = resources.replace('"/ability-detail"', '"/missing"');
  assert.ok(!noAbil.includes('"/ability-detail"'), "负例构造失败");
  const board = read("app/src/app/abilities-board.tsx");
  assert.match(board, /pathname:\s*"\/ability-detail"[^}]*abilityId/, "能力组合页没有按 abilityId 下钻");
  assert.match(board, /abilityId:\s*a\.id/, "能力组合页下钻没带真实 abilityId");

  // 返回落点两端都登记（栈空回父级）。
  const back = read("packages/core/src/lib/mobile-back.ts");
  assert.ok(back.includes('"pages/ability-detail/index": "pages/control/index"'));
  assert.ok(back.includes('"ability-detail": "control"'));
  assert.ok(back.includes('"pages/legal/terms/index": "pages/control/index"'));
  assert.ok(back.includes('"pages/legal/privacy/index": "pages/control/index"'));
  assert.ok(back.includes('"legal/terms": "resources"'));
  assert.ok(back.includes('"legal/privacy": "resources"'));
});

test("分类表三路由两端=已有且 ref 都在真实清单里（不是编的）", () => {
  const c = JSON.parse(read("scripts/mobile-parity-classification.json"));
  const miniRoutes = parseMiniappConfig(read("miniapp/src/app.config.ts")).pages;
  const appRoutes = parseAppRoutes(path.join(ROOT, "app/src/app")).map((r) => r.replace(/^\/+/, ""));
  for (const web of ["/legal/terms", "/legal/privacy", "/abilities/:abilityId"]) {
    const e = c.entries.find((x) => x.web === web);
    assert.ok(e, `分类表缺 ${web}`);
    assert.equal(e.miniapp.status, "已有", `${web} miniapp`);
    assert.equal(e.app.status, "已有", `${web} app`);
    assert.ok(miniRoutes.includes(e.miniapp.ref), `${web} miniapp ref ${e.miniapp.ref} 不在页面清单`);
    assert.ok(appRoutes.includes(String(e.app.ref).replace(/^\/+/, "")), `${web} app ref ${e.app.ref} 不在路由表`);
  }
});

test("原生协议/隐私页与 i18n 键齐全（不留待补/空白）", () => {
  for (const kind of ["terms", "privacy"]) {
    const entry = legalDocEntry(kind);
    assert.equal(entry, APP_LEGAL_DOCS[kind]);
    assert.ok(existsSync(path.join(ROOT, `app/src/app${entry.route}.tsx`)), `缺原生页面 ${entry.route}`);
    const page = read(`app/src/app${entry.route}.tsx`);
    assert.ok(page.includes("useThemedStyles(makeStyles)"), `${entry.route} 没走主题（深色跟系统）`);
    assert.ok(page.includes("appSafeBack("), `${entry.route} 没走 appSafeBack`);
    for (const locale of ["zh-CN", "en"]) {
      const bundle = JSON.parse(read(`app/src/i18n/${locale}.json`));
      const leaf = (key) => key.split(".").reduce((acc, part) => acc?.[part], bundle);
      assert.ok(leaf(entry.titleKey), `${locale} 缺 ${entry.titleKey}`);
      assert.ok(leaf(entry.placeholderKey), `${locale} 缺 ${entry.placeholderKey}`);
      assert.ok(leaf("legal.back"), `${locale} 缺 legal.back`);
      for (const key of [
        "abilityDetail.title",
        "abilityDetail.unavailable",
        "abilityDetail.absent",
        "abilityDetail.failed",
        "abilityDetail.missing",
        "abilityDetail.pickTitle",
        "abilityDetail.version",
        "abilityDetail.domain",
        "abilityDetail.explain",
      ]) {
        assert.ok(leaf(key), `${locale} 缺 ${key}`);
      }
    }
  }
  // 原生能力详情页复用主题与返回适配器
  const detail = read("app/src/app/ability-detail.tsx");
  assert.ok(detail.includes("useThemedStyles(makeStyles)"), "原生能力详情未复用 useThemedStyles(makeStyles)");
  assert.ok(detail.includes("appSafeBack("), "原生能力详情未走 appSafeBack");
  assert.ok(detail.includes("groupAbilitiesByDomain"), "原生能力详情未用内核分组");
  const miniDetail = read("miniapp/src/pages/ability-detail/index.tsx");
  assert.ok(miniDetail.includes("groupAbilitiesByDomain"), "小程序能力详情未用内核分组");
  assert.ok(miniDetail.includes("abilityVersionLabel"), "小程序能力详情未用内核版本文本");
});
