// FacetComponentsSentinel.tsx — the paradigm-component sentinel page.
//
// Spec: facet-components 10.1. This page is not a product surface; it exists so
// one route exercises all six paradigms against realistic data and every theme
// variable, and so a broken release is visible in a browser instead of only in
// unit tests. Route: /sentinel/facet-components.
//
// Colors follow the shared token source (component-library-base-ui 1.2): the
// page paints with the host's Tailwind tokens (bg-background / text-foreground)
// while the facet-components below read --fc-* aliases bridged onto the same
// semantic tokens in web/src/styles/globals.css — overriding one --color-* token
// there re-themes the host chrome and both component packages together. The
// local button comes from the atom layer (@ds/atoms/button), not the frozen
// old web/src/components/ui primitives.

import { useMemo, useState } from "react";
import {
  ActionMenu,
  BulkActionBar,
  ConfirmDialog,
  DashboardGrid,
  DataTable,
  EmptyState,
  ErrorState,
  FilterBar,
  FormDialog,
  KPIRow,
  LoadingState,
  MasterDetail,
  type DataTableColumn,
  type FilterDef,
  type FilterValues,
} from "@finddatatechnology/facet-components";
import { Chart } from "@finddatatechnology/facet-components/adapters/echarts";
import { EChart } from "@/components/EChart";
import { Button } from "@ds/atoms/button";

interface Service {
  id: string;
  name: string;
  owner: string;
  status: "active" | "paused";
  latency: number;
}

const SERVICES: Service[] = [
  { id: "svc-1", name: "auth-gateway", owner: "林可", status: "active", latency: 42 },
  { id: "svc-2", name: "model-router", owner: "周野", status: "active", latency: 88 },
  { id: "svc-3", name: "billing-worker", owner: "陈澈", status: "paused", latency: 310 },
  { id: "svc-4", name: "trace-collector", owner: "林可", status: "active", latency: 65 },
];

const FILTERS: FilterDef[] = [
  { key: "q", label: "搜索", type: "text", placeholder: "服务名或负责人", testId: "sentinel-q" },
  {
    key: "status",
    label: "状态",
    type: "select",
    defaultValue: "all",
    options: [
      { label: "全部", value: "all" },
      { label: "运行中", value: "active" },
      { label: "已暂停", value: "paused" },
    ],
    testId: "sentinel-status",
  },
  { key: "latency", label: "P95 延迟", type: "number-range", advanced: true },
];

const COLUMNS: DataTableColumn<Service>[] = [
  { key: "name", header: "服务", sortable: true, mono: true },
  { key: "owner", header: "负责人" },
  { key: "status", header: "状态", align: "center" },
  { key: "latency", header: "P95 (ms)", align: "right", sortable: true },
];

export function FacetComponentsSentinel() {
  const [filters, setFilters] = useState<FilterValues>({ status: "all" });
  const [selected, setSelected] = useState<string[]>([]);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [formOpen, setFormOpen] = useState(false);

  const rows = useMemo(() => {
    const q = String(filters.q ?? "").trim().toLowerCase();
    const status = String(filters.status ?? "all");
    return SERVICES.filter((service) => {
      if (status !== "all" && service.status !== status) return false;
      if (!q) return true;
      return service.name.toLowerCase().includes(q) || service.owner.includes(q);
    });
  }, [filters]);

  return (
    <div className="min-h-screen bg-background p-6 text-foreground" data-fc-theme="sentinel">
      <header className="mb-6">
        <h1 className="text-xl font-semibold">范式组件哨兵</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          DataTable / MasterDetail / FormDialog / FilterBar / KPIRow + DashboardGrid / UI states，全部由
          @finddatatechnology/facet-components 渲染。
        </p>
      </header>

      <section className="mb-8" data-sentinel="kpi">
        <KPIRow
          testId="sentinel-kpi"
          metrics={[
            { key: "services", label: "服务数", value: 42, trend: { dir: "up", pct: 4 }, sparkline: [30, 34, 33, 38, 42] },
            { key: "p95", label: "P95 延迟", value: 88, suffix: "ms", trend: { dir: "down", pct: 12 } },
            { key: "errors", label: "错误率", value: "0.42%", trend: { dir: "neutral" } },
            { key: "keys", label: "活跃密钥", value: 128, hint: "近 24 小时" },
          ]}
        />
      </section>

      <section className="mb-8" data-sentinel="dashboard">
        <DashboardGrid
          testId="sentinel-dashboard"
          periodSelector
          widgets={[
            {
              id: "traffic",
              title: "调用量",
              colSpan: 2,
              component: (
                <Chart
                  type="line"
                  smooth
                  height={160}
                  categories={["00", "04", "08", "12", "16", "20"]}
                  series={[{ name: "调用量", data: [120, 168, 141, 210, 260, 232] }]}
                  testId="sentinel-chart"
                />
              ),
            },
            { id: "alerts", title: "告警", component: <EmptyState title="没有未处理告警" size="sm" /> },
          ]}
        />
      </section>

      <section className="mb-8" data-sentinel="chart-option">
        <h2 className="mb-2 text-sm font-medium">原始 option（模型产出 / 导入快照走同一引擎）</h2>
        <EChart
          option={{
            grid: { left: 40, right: 16, top: 24, bottom: 28 },
            xAxis: { type: "category", data: ["识律", "时论", "壹座", "万星"] },
            yAxis: { type: "value" },
            series: [{ type: "bar", name: "任务量", data: [82, 46, 128, 64] }],
          }}
        />
      </section>

      <section className="mb-8" data-sentinel="table">
        <FilterBar
          testId="sentinel-filter"
          filters={FILTERS}
          value={filters}
          onChange={setFilters}
          storageKey="fc-sentinel:filters"
        />
        <div className="mt-3">
          <DataTable<Service>
            testId="sentinel-table"
            columns={COLUMNS}
            data={rows}
            rowKey={(row) => row.id}
            selectedIds={selected}
            onSelectionChange={(ids) => setSelected(ids)}
            emptyState={{ title: "没有匹配的服务", description: "调整筛选条件再试。" }}
            rowActions={[
              { label: "查看", onClick: () => undefined },
              { label: "删除", variant: "destructive", confirm: true, onClick: () => setConfirmOpen(true) },
            ]}
            pagination={{ page: 1, pageSize: 20, total: rows.length, onPageChange: () => undefined }}
          />
        </div>
        {selected.length > 0 ? (
          <BulkActionBar<Service>
            testId="sentinel-bulk"
            selectedCount={selected.length}
            selectedIds={selected}
            selectedRows={rows.filter((row) => selected.includes(row.id))}
            items={[
              { label: "导出", onClick: () => undefined },
              { label: "归档", confirm: true, onClick: () => setConfirmOpen(true) },
            ]}
            onClearSelection={() => setSelected([])}
          />
        ) : null}
      </section>

      <section className="mb-8" data-sentinel="master-detail">
        <MasterDetail<Service>
          testId="sentinel-md"
          rowKey={(row) => row.id}
          syncUrl={false}
          detailMode="side"
          listConfig={{ columns: COLUMNS, data: SERVICES }}
          detailTitle={(row) => row?.name ?? "未选择"}
          detailContent={(row) =>
            row ? (
              <dl className="grid grid-cols-2 gap-2 text-sm">
                <dt className="text-muted-foreground">负责人</dt>
                <dd>{row.owner}</dd>
                <dt className="text-muted-foreground">状态</dt>
                <dd>{row.status}</dd>
                <dt className="text-muted-foreground">P95</dt>
                <dd>{row.latency} ms</dd>
              </dl>
            ) : (
              <EmptyState title="选择左侧一行查看详情" size="sm" />
            )
          }
          formFields={[
            { key: "name", label: "服务名", type: "text", required: true },
            { key: "owner", label: "负责人", type: "text" },
          ]}
          onCreate={(values) => ({ id: `svc-${Date.now()}`, name: String(values.name), owner: String(values.owner ?? ""), status: "active", latency: 0 })}
          onUpdate={(id, values) => ({ id, name: String(values.name), owner: String(values.owner ?? ""), status: "active", latency: 0 })}
          onDelete={() => undefined}
        />
      </section>

      <section className="mb-8 flex flex-wrap items-center gap-3" data-sentinel="states">
        <Button variant="bare" type="button" className="rounded-md border border-border px-3 py-1.5 text-sm" onClick={() => setFormOpen(true)}>
          打开 FormDialog
        </Button>
        <ActionMenu<Service>
          label="行操作"
          items={[
            { label: "编辑", onClick: () => undefined },
            { label: "删除", variant: "destructive", confirm: true, onClick: () => setConfirmOpen(true) },
          ]}
        />
        <Button variant="bare" type="button" className="rounded-md border border-border px-3 py-1.5 text-sm" onClick={() => setConfirmOpen(true)}>
          打开 ConfirmDialog
        </Button>
      </section>

      <section className="grid gap-4 md:grid-cols-2" data-sentinel="state-gallery">
        <EmptyState title="还没有数据集" description="导入一个 CSV 开始。" action={{ label: "导入", onClick: () => undefined }} />
        <LoadingState type="card" rows={2} />
        <ErrorState message="加载失败，请重试" code={503} onRetry={() => undefined} />
      </section>

      <FormDialog
        open={formOpen}
        title="新建服务"
        testId="sentinel-form"
        fields={[
          { key: "name", label: "服务名", type: "text", required: true, placeholder: "auth-gateway" },
          { key: "owner", label: "负责人", type: "text" },
          { key: "notes", label: "备注", type: "textarea", help: "可选" },
        ]}
        onSubmit={() => setFormOpen(false)}
        onCancel={() => setFormOpen(false)}
      />

      <ConfirmDialog
        open={confirmOpen}
        title="确认删除？"
        description="此操作不可撤销。"
        confirmLabel="删除"
        variant="destructive"
        onConfirm={() => setConfirmOpen(false)}
        onCancel={() => setConfirmOpen(false)}
      />
    </div>
  );
}

export default FacetComponentsSentinel;
