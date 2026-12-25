import { createRoot } from "react-dom/client";
import "../../src/styles.css";
import "./demo.css";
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
} from "../../src/index";

type Row = { id: string; name: string; status: string; score: number };

const ROWS: Row[] = [
  { id: "1", name: "alpha", status: "运行中", score: 92 },
  { id: "2", name: "beta", status: "已停止", score: 74 },
  { id: "3", name: "gamma", status: "运行中", score: 61 },
];

const COLUMNS: DataTableColumn<Row>[] = [
  { key: "name", header: "名称", accessor: (row) => row.name, sortable: true },
  { key: "status", header: "状态", accessor: (row) => row.status },
  { key: "score", header: "分数", accessor: (row) => row.score, align: "right" },
];

function Demo({ name }: { name: string }) {
  switch (name) {
    case "DataTable":
      return (
        <DataTable<Row>
          columns={COLUMNS}
          data={ROWS}
          rowKey={(row) => row.id}
          pagination={{ page: 1, pageSize: 20, total: 40, onPageChange: () => undefined }}
          testId="visual-data-table"
        />
      );
    case "MasterDetail":
      return (
        <MasterDetail<Row>
          rowKey={(row) => row.id}
          syncUrl={false}
          detailMode="side"
          testId="visual-md"
          listConfig={{ columns: COLUMNS, data: ROWS }}
          detailTitle={(row) => row?.name}
          detailContent={(row) => (
            <div>
              <p>名称：{row?.name}</p>
              <p>状态：{row?.status}</p>
              <p>分数：{row?.score}</p>
            </div>
          )}
        />
      );
    case "FormDialog":
      return (
        <FormDialog
          open
          title="新建密钥"
          fields={[
            { key: "name", label: "名称", type: "text", required: true },
            { key: "port", label: "端口", type: "number" },
          ]}
          initialValues={{ name: "prod", port: 8080 }}
          onSubmit={() => Promise.resolve()}
          onCancel={() => undefined}
          testId="visual-form"
        />
      );
    case "FilterBar":
      return (
        <FilterBar
          urlSync={false}
          filters={[
            { key: "q", label: "搜索", type: "text", testId: "visual-q" },
            {
              key: "status",
              label: "状态",
              type: "select",
              defaultValue: "all",
              options: [
                { label: "全部", value: "all" },
                { label: "运行中", value: "active" },
                { label: "已停止", value: "stopped" },
              ],
              testId: "visual-status",
            },
          ]}
          value={{ q: "alpha", status: "all" }}
          onChange={() => undefined}
        />
      );
    case "DashboardGrid":
      return (
        <DashboardGrid
          testId="visual-dash"
          widgets={[
            {
              id: "traffic",
              title: "流量",
              component: (
                <div className="visual-chart" aria-hidden="true">
                  <span style={{ height: "40%" }} />
                  <span style={{ height: "70%" }} />
                  <span style={{ height: "55%" }} />
                  <span style={{ height: "90%" }} />
                </div>
              ),
            },
            { id: "errors", title: "错误", loading: true, component: <div /> },
            { id: "empty", title: "告警", component: <div />, empty: true },
          ]}
        />
      );
    case "KPIRow":
      return (
        <KPIRow
          testId="visual-kpi"
          metrics={[
            { key: "keys", label: "密钥数", value: 128, trend: { dir: "up", pct: 12 }, sparkline: [1, 3, 2, 5, 4, 7] },
            { key: "errors", label: "错误率", value: "0.4%", trend: { dir: "down", pct: 3 } },
            { key: "latency", label: "P95 延迟", value: "182ms", trend: { dir: "up", pct: 4 } },
          ]}
        />
      );
    case "EmptyState":
      return <EmptyState title="还没有资源" description="新建一个开始" action={{ label: "新建", onClick: () => undefined }} />;
    case "ErrorState":
      return <ErrorState message="加载失败" code={500} onRetry={() => undefined} />;
    case "LoadingState":
      return <LoadingState type="table" rows={3} columns={3} />;
    case "ConfirmDialog":
      return (
        <ConfirmDialog
          open
          title="删除这条记录？"
          description="删除后不可撤销。"
          confirmLabel="删除"
          variant="destructive"
          onConfirm={() => undefined}
          onCancel={() => undefined}
        />
      );
    case "ActionMenu":
      return (
        <ActionMenu<Row>
          label="更多操作"
          trigger={<span>⋯</span>}
          items={[
            { label: "编辑", onClick: () => undefined },
            { label: "复制", onClick: () => undefined },
            { label: "删除", variant: "destructive", onClick: () => undefined },
          ]}
        />
      );
    case "BulkActionBar":
      return (
        <BulkActionBar<Row>
          selectedCount={2}
          selectedIds={["1", "2"]}
          selectedRows={ROWS.slice(0, 2)}
          items={[
            { label: "归档", onClick: () => undefined },
            { label: "导出", onClick: () => undefined },
          ]}
          onClearSelection={() => undefined}
        />
      );
    default:
      return <div>unknown component: {name}</div>;
  }
}

const name = new URLSearchParams(window.location.search).get("component") ?? "DataTable";
const root = document.getElementById("root")!;
root.dataset.component = name;
createRoot(root).render(
  <div id="stage" data-visual={name}>
    <Demo name={name} />
  </div>
);