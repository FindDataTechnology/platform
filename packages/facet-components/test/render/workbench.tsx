/**
 * Workbench render fixture — one spec, two host shells.
 *
 * `?host=facet` / `?host=yizuo` switch only the host chrome around `<Workbench>`; the
 * workbench subtree is the same component fed the same spec and data, which is what
 * `scripts/workbench-parity.mjs` compares. `?scheme=dark` flips the colour scheme.
 * `?state=error|empty` forces every provider widget into that tri-state (proof that
 * failures render as states, never as zeros).
 */

import { createRoot } from "react-dom/client";
import { Workbench } from "../../src/workbench/index.tsx";
import seriousText from "../../spec/examples/serious-text-board.json";
import investment from "../../spec/examples/investment-research-board.json";
import knowledge from "../../spec/examples/knowledge-board.json";

const params = new URLSearchParams(location.search);
const host = params.get("host") === "yizuo" ? "yizuo" : "facet";
const specKey = params.get("spec") ?? "serious-text-board";
const forcedState = params.get("state"); // "error" | "empty" | null
const scheme = params.get("scheme");

if (scheme === "dark") document.documentElement.style.colorScheme = "dark";

const specs: Record<string, unknown> = {
  "serious-text-board": seriousText,
  "investment-research-board": investment,
  "knowledge-board": knowledge,
};
const spec = specs[specKey] ?? seriousText;

const DATA: Record<string, unknown> = {
  "case-count": { value: 128, trend: { dir: "up", pct: 4.2 }, sparkline: [92, 101, 96, 118, 121, 128] },
  "statute-validity": {
    rows: [
      { id: "s1", statute: "民法典第1165条", status: "有效", checkedAt: "2026-12-29" },
      { id: "s2", statute: "民法典第1191条", status: "有效", checkedAt: "2026-12-29" },
      { id: "s3", statute: "合同法第52条", status: "已废止", checkedAt: "2026-12-28" },
    ],
  },
  "citation-check": [
    { name: "引证覆盖", status: "healthy", detail: "98%" },
    { name: "来源可溯", status: "healthy", detail: "96%" },
    { name: "时点一致", status: "degraded", detail: "2 处待核" },
  ],
  "citation-graph": {
    nodes: [
      { id: "a", label: "民法典" },
      { id: "b", label: "侵权责任编" },
      { id: "c", label: "第1165条" },
    ],
    edges: [
      { from: "a", to: "b", label: "包含" },
      { from: "b", to: "c", label: "包含" },
    ],
  },
  "review-timeline": [
    { time: "09:12", title: "检索完成", detail: "命中 128 条", tone: "ok" },
    { time: "09:15", title: "效力核验", detail: "3 条已废止", tone: "warn" },
    { time: "09:20", title: "引证核验", detail: "2 条待复核", tone: "neutral" },
  ],
  "bench-logs": [
    { time: "09:00", level: "INFO", message: "batch=2026-12-30-01 started" },
    { time: "09:02", level: "INFO", message: "retrieved 128 cases" },
    { time: "09:05", level: "WARN", message: "2 citations need review" },
  ],
  "escalate-form": { statute: "民法典第1165条" },
  "source-total": { value: 42 },
  "source-coverage": {},
  "source-recent": [
    { time: "12-29", title: "央行公告", tone: "ok" },
    { time: "12-29", title: "交易所统计", tone: "neutral" },
  ],
  "risk-metrics": { value: "11.4%", trend: { dir: "down", pct: 0.6 } },
  exposure: {},
  rebalance: {
    rows: [
      { id: "r1", asset: "权益", target: "42%", delta: "-4%" },
      { id: "r2", asset: "债券", target: "36%", delta: "+5%" },
    ],
  },
  events: [
    { name: "利率决议", status: "pending" },
    { name: " CPI 发布", status: "done" },
  ],
  entities: {
    rows: [
      { id: "e1", name: "民法典", type: "law" },
      { id: "e2", name: "第1165条", type: "article" },
    ],
  },
  relations: { nodes: [{ id: "1", label: "民法典" }, { id: "2", label: "第1165条" }], edges: [{ from: "1", to: "2" }] },
  "pass-rate": { value: "92%" },
  batches: [{ time: "09:00", level: "INFO", message: "batch 01: 92/100" }],
  "gw-health": [{ name: "catalog", status: "healthy" }, { name: "routes", status: "healthy" }],
};

const PROVENANCE: Record<string, unknown> = {};
for (const id of ["citation-check", "review-timeline", "bench-logs", "source-recent", "events", "gw-health", "source-total", "risk-metrics", "statute-validity"]) {
  PROVENANCE[id] = {
    sources: [{ id: "upstream", label: "样本来源：" + id }, { id: "job", label: "采样任务 job-2026-12-30" }],
    sampledAt: "2026-12-30T12:00:00.000Z",
  };
}

const STATES: Record<string, unknown> = {};
if (forcedState === "error") {
  for (const id of ["citation-check", "review-timeline", "bench-logs", "source-recent", "events", "gw-health"]) {
    STATES[id] = { error: { reason: "上游 502：ability op 暂不可用", code: "UPSTREAM_DOWN" } };
  }
  STATES["source-coverage"] = { error: "图表数据源超时" };
}
if (forcedState === "empty") {
  for (const id of ["citation-check", "review-timeline", "bench-logs", "source-recent", "events", "gw-health"]) {
    STATES[id] = { empty: { reason: "该时间窗口内无记录" } };
  }
}

const ABILITIES = [
  "legal-research",
  "review-table-provenance",
  "ontology-entity-query",
  "bench-eval-query",
  "info-source-dashboard",
  "portfolio-risk-management",
  "event-and-expectation-tracking",
  "facet-gateway-operations",
];

function HostChrome({ children }: { children: React.ReactNode }) {
  return (
    <div data-host={host} style={{ minHeight: "100vh", background: "var(--background, #fff)", color: "var(--foreground, inherit)" }}>
      <nav data-host-nav={host} style={{ padding: "10px 20px", borderBottom: "1px solid var(--fc-color-border, #e5e7eb)", fontSize: 13 }}>
        {host === "facet" ? "FACET 控制台 · 工作台" : "壹座 Base · 应用"}
      </nav>
      <main style={{ padding: 20 }}>{children}</main>
    </div>
  );
}

const root = createRoot(document.getElementById("root")!);
root.render(
  <HostChrome>
    <Workbench
      spec={spec as never}
      abilities={ABILITIES}
      data={DATA}
      states={STATES as never}
      provenance={PROVENANCE as never}
      onAction={(action) => {
        (window as unknown as { __workbenchActions?: unknown[] }).__workbenchActions ??= [];
        (window as unknown as { __workbenchActions: unknown[] }).__workbenchActions.push(action);
      }}
      onUnsupported={(info) => {
        (window as unknown as { __workbenchUnsupported?: unknown[] }).__workbenchUnsupported ??= [];
        (window as unknown as { __workbenchUnsupported: unknown[] }).__workbenchUnsupported.push(info);
      }}
    />
  </HostChrome>
);
