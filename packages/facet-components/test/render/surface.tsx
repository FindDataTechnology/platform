/**
 * Surface render fixture — one spec, one page.
 *
 * Not a demo of the wealth domain: it exists to prove that a workbench spec produces a
 * whole page (header, actions, KPI row with sparklines, a chart pair, a table, prose) and
 * that a spec bound to an unregistered ability renders an honest error state instead of a
 * half-drawn page. Screenshot it in both colour schemes; the token layer is what fails
 * first when it is incomplete (missing `--fc-widget-*` used to render borderless panels).
 */

import { createRoot } from "react-dom/client";
import { Surface } from "../../src/surface/surface.tsx";

if (new URLSearchParams(location.search).get("scheme") === "dark") {
  document.documentElement.style.colorScheme = "dark";
}

const months = ["1月", "2月", "3月", "4月", "5月", "6月"];

const wealthSpec = {
  id: "domain-workbench:wealth",
  kind: "workbench" as const,
  title: "财富管理 · 组合总览",
  subtitle: "同一份 spec，三端渲染；每个数据 widget 都绑到 ability，没有手写查询",
  kpis: [
    { label: "AUM", value: "74 万", trend: { dir: "up", pct: 6.2 }, sparkline: [32, 41, 38, 52, 61, 74] },
    { label: "净流入", value: "12.4 万", trend: { dir: "up", pct: 3.1 }, sparkline: [18, 22, 27, 24, 33, 39] },
    { label: "回撤", value: "1.8%", trend: { dir: "down", pct: 0.4 } },
    { label: "覆盖标的", value: "128", trend: { dir: "neutral" } },
  ],
  actions: [
    { id: "recompute", label: "重算组合", ability: "wealth.portfolio", op: "recompute", variant: "primary" as const },
    { id: "export", label: "导出快照", ability: "wealth.portfolio", op: "export" },
  ],
  widgets: [
    {
      id: "trend",
      kind: "chart" as const,
      title: "AUM / 净流入 趋势",
      span: { col: 2 },
      source: { ability: "wealth.portfolio", op: "series", params: { metric: "aum" } },
      chart: {
        type: "line",
        categories: months,
        series: [
          { name: "AUM", data: [32, 41, 38, 52, 61, 74] },
          { name: "净流入", data: [18, 22, 27, 24, 33, 39] },
        ],
        smooth: true,
        showLegend: true,
        height: 220,
      },
    },
    {
      id: "allocation",
      kind: "chart" as const,
      title: "资产配置",
      span: { col: 1 },
      source: { ability: "wealth.portfolio", op: "allocation" },
      chart: {
        type: "pie",
        data: [
          { name: "现金", value: 42 },
          { name: "债券", value: 28 },
          { name: "权益", value: 19 },
          { name: "另类", value: 11 },
        ],
        height: 220,
      },
    },
    {
      id: "holdings",
      kind: "table" as const,
      title: "持仓明细",
      span: { col: 2 },
      source: { ability: "wealth.holdings", op: "list" },
      columns: [
        { key: "name", header: "标的" },
        { key: "bucket", header: "分类" },
        { key: "weight", header: "权重", align: "right" as const },
        { key: "pnl", header: "浮动盈亏", align: "right" as const },
      ],
      rows: [
        { id: "a", name: "现金管理", bucket: "现金", weight: "42.0%", pnl: "+0.8%" },
        { id: "b", name: "中短债组合", bucket: "债券", weight: "28.0%", pnl: "+1.2%" },
        { id: "c", name: "沪深 300 增强", bucket: "权益", weight: "19.0%", pnl: "-2.4%" },
        { id: "d", name: "CTA 另类", bucket: "另类", weight: "11.0%", pnl: "+3.6%" },
      ],
      rowKey: "id",
    },
    {
      id: "note",
      kind: "text" as const,
      span: { col: 1 },
      text: "口径：当月最后一个交易日收盘估值；权重按市值占比，未做汇率折算。数据全部经由 ability 出口，页面里没有任何手写查询。",
    },
  ],
};

const brokenSpec = {
  id: "domain-workbench:broken",
  kind: "workbench" as const,
  title: "场景：绑定到未注册 ability 的 spec",
  widgets: [
    {
      id: "trend",
      kind: "chart" as const,
      source: { ability: "wealth.unregistered", op: "series" },
      chart: { type: "line", categories: months, series: [{ name: "x", data: [1, 2, 3, 4, 5, 6] }] },
    },
  ],
};

function App() {
  return (
    <div style={{ padding: 24, background: "var(--background)", minHeight: "100vh" }}>
      <Surface spec={wealthSpec} abilities={["wealth.portfolio", "wealth.holdings"]} onAction={(a) => console.log("action", a.id)} />
      <div style={{ marginTop: 32, borderTop: "1px dashed var(--fc-color-border)", paddingTop: 24 }}>
        <Surface spec={brokenSpec as never} abilities={["wealth.portfolio"]} />
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
