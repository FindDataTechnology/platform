// The mini-program's page registration (openspec:
// ship-miniprogram-inside-wechat-limit, D1/D2).
//
// WeChat caps ONE package at 2 MB. Before this change all 58 pages were
// registered in the single main package, so the business page sets
// (ue/se/sp/cp/ops/entry — 48 pages, the bulk of the TSX surface) rode along
// inside that budget and nothing in CI could see the ceiling at all. The split
// below is the shippable shape:
//   • main package: launch + core only — chat, login, bind-guide, share, cron,
//     resources, command, inbox, zhiyu. These are the pages the first screen
//     and the drawer need before any business surface is opened.
//   • one subpackage per business surface, root "pages/<surface>", pages listed
//     RELATIVE to that root (WeChat subPackage syntax). The route a page keeps
//     is still "pages/ue/home" — only its package changed.
// The split MUST stay identical to pagesets/registry.ts (one page set per
// surface); `scripts/verify-miniapp-zhiyu-pages.mjs` machine-checks that and
// `miniapp/src/pagesets/mounting.test.mjs` checks the registry ↔ app.config
// agreement.
//
// These are plain subpackages, NOT `independent: true`. WeChat's independent
// subpackages ("独立分包") cannot reference ANY main-package js / template /
// wxss / component, and every page-set page imports main-package code
// (components/PageHeader, pagesets/guard, lib/*). Marking them independent
// would compile and then fail on the phone with a missing-module page. The
// delivery requirement is "the subpackage can be fetched and rendered"; plain
// subpackages deliver that (and are what the 2 MB-per-package gate measures).
export default defineAppConfig({
  pages: [
    "pages/chat/index",
    "pages/login/index",
    "pages/bind-guide/index",
    "pages/share/index",
    "pages/cron/index",
    "pages/resources/index",
    "pages/command/index",
    // 待办（openspec: owner-inbox）：与 web / 原生客户端同一聚合端点。
    "pages/inbox/index",
    // 智语房间（openspec: add-zhiyu-mobile-clients 3.1）：两页静态注册，
    // 与 web 同一批端点、同一套游标语义；重交互不在移动端实现，改为一次性链接。
    "pages/zhiyu/list/index",
    "pages/zhiyu/room/index",
    // 多机开发（mobile-clients）：手机端控制面，走网关代理到 FACET。
    "pages/facet-work/index",
  ],
  // 业务页集的独立分包（add-erp-miniapp-pagesets 的六套页集；P1 UE、P2 SE+SP、
  // P3 CP，以及 restaurant.ops / agriculture.entry）。每套一个 root，pages 是
  // root 下的相对页名；跟 registry.ts 的 pages[] 一一对应（路径 = root + "/" +
  // 页名），mounting 闸与产物闸都按这条规则对账。分包只能被 navigateTo 拉取，
  // 页面仍按 D2 命名空间静态注册（永不动态装载）。
  subPackages: [
    {
      root: "pages/ue",
      pages: [
        "home",
        "product-search",
        "product-detail",
        "cart",
        "order-create",
        "order-list",
        "order-detail",
        "statement-confirm",
        "invoice-apply",
        "aftersale-apply",
        "aftersale-detail",
        "ai-assistant",
      ],
    },
    {
      root: "pages/se",
      pages: [
        "home",
        "customer-list",
        "customer-detail",
        "lead-visit",
        "order-proxy",
        "order-track",
        "aftersale-desk",
        "alert-inbox",
        "alert-handle",
        "invoice-audit",
        "statement-assist",
        "ai-assistant",
      ],
    },
    {
      root: "pages/sp",
      pages: [
        "home",
        "order-accept",
        "delivery-feedback",
        "arrival-notice",
        "reconciliation",
        "invoice-upload",
        "payment-view",
        "ai-assistant",
      ],
    },
    {
      root: "pages/cp",
      pages: [
        "home",
        "waybill-accept",
        "dock-reserve",
        "pickup-checkin",
        "pod-report",
        "track",
        "reconciliation",
        "ai-assistant",
      ],
    },
    {
      root: "pages/ops",
      pages: ["home", "recipes", "work-orders", "labor", "members"],
    },
    {
      root: "pages/entry",
      pages: ["home", "records", "batches"],
    },
  ],
  window: {
    backgroundTextStyle: "light",
    // Custom navigation on every page (layout P2 #5): the daylight world
    // draws its own top bar; the dark native bar (an Inverted Ink violation
    // and a double header on chat) is gone. Pages pad for the status bar and
    // reserve the capsule lane via lib/top-insets + PageHeader.
    navigationStyle: "custom",
    // Status bar glyphs stay dark on the light header/paper.
    navigationBarTextStyle: "black",
    navigationBarTitleText: "Platform",
  },
});
