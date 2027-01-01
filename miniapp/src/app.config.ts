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
    // 项目（S-mobile-shell-one-nav）：手机端「项目」主入口，只读。
    "pages/projects/index",
    // 控制面（S-mobile-control-plane）：Tide 轮次 + 能力目录，只读。不做成
    // tabBar 第五格——微信原生 tabBar 只放主入口，控制面是从「机器」页进的
    // 二级面，也不需要每次启动都拉一遍目标与能力清单。
    "pages/control/index",
    // 第一梯队控制面（mobile-control-plane-tier1）：把 /tide 与 /abilities/board
    // 做成可寻址的独立页，各自只做一件事——潮汐任务卡按状态筛选 + 按页取数，
    // 能力组合按域看声明与上线差额。仍是只读，写入面留在桌面端。
    "pages/tide/index",
    "pages/abilities-board/index",
    // 第二梯队（mobile-control-plane-tier2）：协议/隐私（商店审核要求可见）与
    // 能力详情页（按 abilityId 读同一份能力目录）。都是只读二级面，随主包走。
    "pages/legal/terms/index",
    "pages/legal/privacy/index",
    "pages/ability-detail/index",
  ],
  // 手机主入口固定四格（chat / projects / machines / inbox），顺序与
  // @platform/core 的 MOBILE_PRIMARY_SLUGS 一致，三端同一套（对账门
  // scripts/mobile-parity-gate.mjs 会核对落点确实注册在 pages 里）。
  //
  // 为什么在这里开原生 tabBar 而不是自绘：原生 tabBar 由微信自己占位，页面
  // 区域自动让出安全区与底栏高度——十二个主包页面不必各自补一段底部留白，
  // 也就没有「某一页忘了补、内容被底栏压住」这类只在真机上才看得见的问题。
  // 自绘的 custom tabBar 换不到这个保证，还要自己同步选中态。
  //
  // iconPath 刻意不填：这四格只用文字。微信的 iconPath 是可选项，缺省即纯文字
  // 按钮；填了就要维护 8 张 81px 位图，而它们和设计语言里的字形（对话/项目/
  // 机器/待办）并不一一对应，反而更容易画错。
  // 原生 tabBar 的颜色不能写死：写死的话系统深色模式下三格文字压在一整条暖白
  // 底栏上，是手机深色适配里最刺眼的一处。改成 `@…` 引用，由 theme.json 两半
  // 各给一套（浅色值逐字等于原来的写死值，观感不变）。
  tabBar: {
    color: "@tabBarColor",
    selectedColor: "@tabBarSelectedColor",
    backgroundColor: "@tabBarBackgroundColor",
    borderStyle: "@tabBarBorderStyle",
    list: [
      { pagePath: "pages/chat/index", text: "对话" },
      { pagePath: "pages/projects/index", text: "项目" },
      { pagePath: "pages/facet-work/index", text: "机器" },
      { pagePath: "pages/inbox/index", text: "待办" },
    ],
  },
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
  // 深色适配（S-mobile-locale-and-type A2）：`darkmode: true` 是微信的开关，
  // 打开后 WXSS 里的 @media (prefers-color-scheme: dark) 才会生效——本仓
  // app.css 顶部的 --mp-* 变量块就靠它换成深色半套。theme.json 再补上运行时
  // 由微信自己绘制、CSS 管不到的那几处（原生 tabBar 底色/文字色、下拉刷新文字）。
  darkmode: true,
  themeLocation: "theme.json",
});
