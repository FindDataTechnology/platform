# Spec Delta

## Purpose

把模拟交易纳入线看板名单，并写明它属于「粘令牌」型凭据而不是「设备配对」型——后者没有账号维度，
放在同一句里会让人以为模拟交易也需要配对。

## ADDED Requirements

### Requirement: 模拟交易是第五条有看板的线

「已接入的产品线各有一块看板」这一名单 SHALL 包含模拟交易（`/boards/paper-trading`）。该线的凭据
形态是**用户粘贴一枚长命令牌**（`fdt_`），SHALL 与设备配对型（谦面）与 PKCE 型（柏讯/识律）在
文案上区分开，但看板的凭据态规则（未连接不读私有数据、401 清凭据）与其它线一致。

#### Scenario: 模拟交易看板出现在名单里

- **WHEN** 检查「有看板的线」名单
- **THEN** 其中包含 `paper-trading`
- **AND THEN** 应用中心有对应卡片，连接凭据后卡片提供进入该看板的入口

## MODIFIED Requirements

### Requirement: 每条已接入产品线有一块线看板

壹座 SHALL 为每条已接入的**外部**产品线提供一块线看板，路由为 `/boards/:line`。已接入的五条线 SHALL 覆盖谦面（facet）、萬星（wanxing）、柏讯（wire）、识律（lex）与模拟交易（paper-trading）。壹座（base）是宿主自身而非外部产品线，MUST NOT 提供 `/boards/base` 看板；对该地址的请求按未知 line 处理，且降级文案 SHALL 说明「本线由宿主自身承载」而非「尚未接入」。未知或未接入的 line SHALL 渲染诚实降级（说明该线尚未接入并提供原站链接），MUST NOT 渲染空看板或伪造数据。

#### Scenario: 打开谦面看板

- **WHEN** 用户访问 `/boards/facet`
- **THEN** 渲染谦面看板，含该线标题、原站链接与至少一个数据块

#### Scenario: 打开识律看板

- **WHEN** 用户访问 `/boards/lex`
- **THEN** 渲染识律看板，四块分属概览、我的凭据、套件、账单四个页签

#### Scenario: 打开模拟交易看板

- **WHEN** 用户访问 `/boards/paper-trading`
- **THEN** 渲染模拟交易看板，含概览、持仓、订单、策略运行四块

#### Scenario: 宿主线不设看板

- **WHEN** 用户访问 `/boards/base`
- **THEN** 页面说明壹座是宿主自身、不设线看板，并给出继续使用的入口，不渲染任何数据块

#### Scenario: 未知 line

- **WHEN** 用户访问 `/boards/unknown-line`
- **THEN** 页面显示该线尚未接入并提供原站链接，不渲染任何数据块
