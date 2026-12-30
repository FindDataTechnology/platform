/**
 * Host chart fixture — proves both chart entry points share one engine.
 *
 * Left: `<Chart>` (a widget describes data, the adapter builds the option).
 * Right: `<ChartOption>` (a raw option object — what 壹座's `EChart` bridge now
 * delegates to, instead of owning its own echarts registration + dark theme).
 *
 * Screenshot in both colour schemes: the label colour (`applySeriesText`) and the
 * card frame are the two things that break first when tokens are incomplete.
 */

import { createRoot } from "react-dom/client";
import { Chart } from "../../src/adapters/echarts/chart.tsx";
import { ChartOption } from "../../src/adapters/echarts/option.tsx";

if (new URLSearchParams(location.search).get("scheme") === "dark") {
  document.documentElement.style.colorScheme = "dark";
}

const rawOption = {
  grid: { left: 40, right: 16, top: 28, bottom: 30 },
  tooltip: { trigger: "axis", formatter: "<b>stripped</b>" },
  xAxis: { type: "category", data: ["识律", "时论", "壹座", "万星"] },
  yAxis: { type: "value" },
  series: [{ type: "bar", name: "任务量", data: [82, 46, 128, 64] }],
};

function Row({ title, caption, children }: { title: string; caption: string; children: React.ReactNode }) {
  return (
    <section style={{ marginBottom: 28 }}>
      <h2 style={{ fontSize: 15, margin: "0 0 4px" }}>{title}</h2>
      <p style={{ fontSize: 12, margin: "0 0 10px", color: "var(--fc-color-text-muted)" }}>{caption}</p>
      <div
        style={{
          border: "1px solid var(--fc-color-border)",
          borderRadius: "var(--fc-radius)",
          background: "var(--fc-color-surface)",
          padding: "var(--fc-space-3)",
        }}
      >
        {children}
      </div>
    </section>
  );
}

function Page() {
  return (
    <main style={{ maxWidth: 1040, margin: "0 auto", padding: 32, fontFamily: "system-ui, sans-serif" }}>
      <h1 style={{ fontSize: 20, margin: "0 0 6px" }}>壹座图表接线 · 两个入口同一个引擎</h1>
      <p style={{ fontSize: 13, color: "var(--fc-color-text-muted)", margin: "0 0 24px" }}>
        组件来自 @finddatatechnology/facet-components；壹座只保留卡片外观与 data-testid。
      </p>
      <Row title="<Chart> · 规格化数据" caption="页面描述 type / categories / series，option 由适配器生成。">
        <Chart
          type="line"
          smooth
          height={200}
          categories={["00", "04", "08", "12", "16", "20"]}
          series={[{ name: "调用量", data: [120, 168, 141, 210, 260, 232] }]}
          testId="host-chart-spec"
        />
      </Row>
      <Row title="<ChartOption> · 原始 option" caption="模型产出 / 导入快照走这条；tooltip.formatter 在进引擎前被剥掉。">
        <ChartOption option={rawOption} height={200} testId="host-chart-option" />
      </Row>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(<Page />);
