// biome-ignore-all lint/suspicious/noExplicitAny: 测试夹具：探针把适配器导出的组件按模块对象取用，模块形状由运行时的适配器决定，这里刻意留 any。
import { createRoot } from "react-dom/client";
import { Chart, Sparkline } from "../../src/adapters/echarts/index.ts";

if (new URLSearchParams(location.search).get("scheme") === "dark") {
  document.documentElement.style.colorScheme = "dark";
}

const logs: string[] = [];
(window as any).__logs = logs;
for (const level of ["warn", "error"] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => {
    logs.push(`${level}: ${args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")}`);
    original(...args);
  };
}

const months = ["1月", "2月", "3月", "4月", "5月", "6月"];
const ink = [32, 41, 38, 52, 61, 74];
const gold = [18, 22, 27, 24, 33, 39];

function Panel({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section style={{ border: "1px solid var(--fc-color-border)", borderRadius: 12, padding: 16, background: "var(--fc-color-surface)" }}>
      <h3 style={{ margin: "0 0 8px", fontSize: 14, color: "var(--fc-color-text)" }}>{title}</h3>
      {children}
    </section>
  );
}

function App() {
  return (
    <div style={{ padding: 24, display: "grid", gridTemplateColumns: "1fr 1fr", gap: 16, background: "var(--fc-color-canvas, var(--fc-color-surface))" }}>
      <Panel title="line · 双序列 + 图例">
        <Chart
          type="line"
          categories={months}
          series={[
            { name: "入账", data: ink },
            { name: "出账", data: gold },
          ]}
          smooth
          showLegend
          yName="万元"
          height={220}
          testId="chart-line"
        />
      </Panel>
      <Panel title="bar · 堆叠">
        <Chart
          type="bar"
          categories={months}
          series={[
            { name: "存量", data: ink },
            { name: "增量", data: gold },
          ]}
          stacked
          showLegend
          height={220}
          testId="chart-bar"
        />
      </Panel>
      <Panel title="pie · 占比">
        <Chart
          type="pie"
          data={[
            { name: "现金", value: 42 },
            { name: "债券", value: 28 },
            { name: "权益", value: 19 },
            { name: "另类", value: 11 },
          ]}
          height={220}
          testId="chart-pie"
        />
      </Panel>
      <Panel title="heatmap · 时段强度">
        <Chart
          type="heatmap"
          xCategories={["周一", "周二", "周三", "周四", "周五"]}
          yCategories={["早", "中", "晚"]}
          data={[
            [0, 0, 5], [1, 0, 9], [2, 0, 3], [3, 0, 7], [4, 0, 4],
            [0, 1, 12], [1, 1, 15], [2, 1, 8], [3, 1, 11], [4, 1, 6],
            [0, 2, 2], [1, 2, 4], [2, 2, 6], [3, 2, 3], [4, 2, 9],
          ]}
          height={220}
          testId="chart-heatmap"
        />
      </Panel>
      <Panel title="sparkline · KPI 内联（无图表引擎）">
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <Sparkline values={ink} width={120} height={28} />
          <span style={{ fontSize: 20, color: "var(--fc-color-text)" }}>74 万</span>
        </div>
        <div style={{ marginTop: 12 }}>
          <Sparkline values={[5, 5, 5, 5]} width={120} height={28} testId="spark-flat" />
        </div>
      </Panel>
      <Panel title="四态 · loading / empty / error / unregistered">
        <div style={{ display: "grid", gap: 10 }}>
          <Chart type="line" loading height={70} testId="state-loading" />
          <Chart type="line" empty="所选时段无数据" height={70} testId="state-empty" />
          <Chart type="line" error="上游 502" height={70} testId="state-error" />
          <Chart type={"radar" as any} data={[1, 2, 3]} height={70} testId="state-unregistered" />
        </div>
      </Panel>
      <Panel title="scatter · 注册表内第五类">
        <Chart
          type="scatter"
          categories={months}
          series={[{ name: "样本", data: [3, 9, 4, 12, 7, 15] }]}
          height={220}
          testId="chart-scatter"
        />
      </Panel>
      <Panel title="运行日志（console.warn/error 捕获）">
        <pre id="log" style={{ fontSize: 11, whiteSpace: "pre-wrap", margin: 0, color: "var(--fc-color-text-muted)" }}>
          {logs.length ? logs.join("\n") : "（暂无）"}
        </pre>
        <button
          onClick={() => {
            document.getElementById("log")!.textContent = logs.length ? logs.join("\n") : "（暂无）";
          }}
        >
          refresh log
        </button>
      </Panel>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(<App />);
setTimeout(() => {
  const log = document.getElementById("log");
  if (log) log.textContent = logs.length ? logs.join("\n") : "（暂无）";
  (document as any).__ready = true;
}, 2500);
