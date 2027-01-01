import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { ActionMenu, BulkActionBar, ConfirmDialog, EmptyState, ErrorState, LoadingState } from "../../src/ui-states/index";
import { DataTable, type DataTableColumn } from "../../src/data-table/index";
import { FilterBar } from "../../src/filter-bar/index";
import { FormDialog } from "../../src/form-dialog/index";
import { MasterDetail } from "../../src/master-detail/index";
import { DashboardGrid, KPIRow } from "../../src/dashboard-grid/index";
import type { FormValues } from "../../src/form-dialog/validate";

type Row = { id: string; name: string; score: number };

const ROWS: Row[] = [
  { id: "1", name: "alpha", score: 30 },
  { id: "2", name: "beta", score: 20 },
];

const COLUMNS: DataTableColumn<Row>[] = [
  { key: "name", header: "名称", accessor: (row) => row.name, sortable: true },
  { key: "score", header: "分数", accessor: (row) => row.score, align: "right" },
];

/** A controllable matchMedia so a test can "resize" the viewport. */
function installMatchMedia(initial: boolean): { set(next: boolean): void; restore(): void } {
  const original = window.matchMedia;
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  let matches = initial;
  window.matchMedia = ((query: string) => ({
    get matches() {
      return matches;
    },
    media: query,
    onchange: null,
    addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => listeners.delete(listener),
    addListener: (listener: (event: MediaQueryListEvent) => void) => listeners.add(listener),
    removeListener: (listener: (event: MediaQueryListEvent) => void) => listeners.delete(listener),
    dispatchEvent: () => true,
  })) as unknown as typeof window.matchMedia;

  return {
    set(next) {
      matches = next;
      for (const listener of [...listeners]) listener({ matches: next, media: "" } as MediaQueryListEvent);
    },
    restore() {
      window.matchMedia = original;
      listeners.clear();
    },
  };
}

describe("ui states", () => {
  test("EmptyState renders copy and fires the primary action", () => {
    const onClick = vi.fn();
    render(<EmptyState title="还没有资源" description="新建一个开始" action={{ label: "新建", onClick }} />);
    expect(screen.getByText("还没有资源")).toBeTruthy();
    expect(screen.getByText("新建一个开始")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  test("LoadingState is announced and renders skeletons", () => {
    const { container } = render(<LoadingState type="table" rows={3} columns={2} />);
    expect(screen.getByRole("status")).toBeTruthy();
    expect(container.querySelectorAll('[data-fc="skeleton-block"]').length).toBeGreaterThanOrEqual(6);
  });

  test("ErrorState shows code and retries", () => {
    const onRetry = vi.fn();
    render(<ErrorState message="加载失败" code={500} onRetry={onRetry} />);
    expect(screen.getByRole("alert").textContent).toContain("加载失败");
    expect(screen.getByText("500")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /重试/ }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  test("ConfirmDialog confirms, and cancels on Escape once the confirm has settled", async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <ConfirmDialog
        open
        title="删除这条记录？"
        description="不可撤销"
        confirmLabel="删除"
        variant="destructive"
        onConfirm={onConfirm}
        onCancel={onCancel}
      />
    );
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);

    // The confirm button stays `pending` until the promise settles, and a
    // destructive dialog must not be dismissible mid-save — so Escape is only
    // honoured after the button is back.
    await vi.waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "删除" }).hasAttribute("disabled")).toBe(false)
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  test("ActionMenu opens from the keyboard and activates the highlighted item", async () => {
    // Base UI owns menu keyboard handling since task 2.1, and it reads the
    // pressed key off the focused element — a synthetic `keydown` fired at the
    // popup node by hand never reaches that path, so this drives real keys.
    const user = userEvent.setup();
    const onEdit = vi.fn();
    render(
      <ActionMenu<Row>
        label="更多操作"
        trigger={<span>⋯</span>}
        items={[
          { label: "编辑", onClick: onEdit },
          { label: "删除", variant: "destructive", onClick: () => undefined },
        ]}
      />
    );
    const trigger = screen.getByRole("button", { name: "更多操作" });
    trigger.focus();
    await user.keyboard("{ArrowDown}");
    expect(await screen.findByRole("menu")).toBeTruthy();
    await user.keyboard("{Enter}");
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  test("ActionMenu asks for confirmation before a destructive action", () => {
    const onDelete = vi.fn();
    render(
      <ActionMenu<Row>
        label="更多操作"
        trigger={<span>⋯</span>}
        items={[{ label: "删除", variant: "destructive", confirm: true, onClick: onDelete }]}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "更多操作" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /删除/ }));
    expect(onDelete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认" }));
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  test("BulkActionBar reports the count and clears selection", () => {
    const onClear = vi.fn();
    const onArchive = vi.fn();
    render(
      <BulkActionBar<Row>
        selectedCount={2}
        selectedIds={["1", "2"]}
        selectedRows={ROWS}
        items={[{ label: "归档", onClick: onArchive }]}
        onClearSelection={onClear}
      />
    );
    expect(screen.getByRole("region", { name: "已选择 2 项" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "归档" }));
    expect(onArchive).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "取消选择" }));
    expect(onClear).toHaveBeenCalledTimes(1);
  });
});

describe("DataTable", () => {
  test("renders rows, sorts, selects and pages", () => {
    const onSortChange = vi.fn();
    const onSelectionChange = vi.fn();
    const onPageChange = vi.fn();
    render(
      <DataTable<Row>
        columns={COLUMNS}
        data={ROWS}
        rowKey={(row) => row.id}
        sorting={{ sortKey: null, sortDirection: null, onSortChange }}
        onSelectionChange={onSelectionChange}
        pagination={{ page: 1, pageSize: 20, total: 40, onPageChange }}
        testId="t"
      />
    );
    expect(screen.getByText("alpha")).toBeTruthy();
    expect(screen.getByText("beta")).toBeTruthy();

    fireEvent.click(screen.getByRole("columnheader", { name: /名称/ }));
    expect(onSortChange).toHaveBeenCalledWith("name", "asc");

    fireEvent.click(screen.getByRole("checkbox", { name: "全选本页" }));
    expect(onSelectionChange).toHaveBeenCalledWith(["1", "2"], ROWS);

    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    expect(onPageChange).toHaveBeenCalledWith(2, 20);
  });

  test("shows empty and error states in place of rows", () => {
    const { rerender } = render(
      <DataTable<Row> columns={COLUMNS} data={[]} rowKey={(row) => row.id} emptyState={{ title: "暂无记录" }} />
    );
    expect(screen.getByText("暂无记录")).toBeTruthy();

    rerender(
      <DataTable<Row> columns={COLUMNS} data={[]} rowKey={(row) => row.id} error={{ message: "网络错误" }} />
    );
    expect(screen.getByRole("alert").textContent).toContain("网络错误");
  });

  test("keyboard: arrows move the active row, Space selects, Enter opens actions", () => {
    const onSelectionChange = vi.fn();
    render(
      <DataTable<Row>
        columns={COLUMNS}
        data={ROWS}
        rowKey={(row) => row.id}
        onSelectionChange={onSelectionChange}
        rowActions={[{ label: "编辑", onClick: () => undefined }]}
        testId="kbd"
      />
    );
    const body = screen.getByTestId("kbd-row-0").parentElement as HTMLElement;
    fireEvent.keyDown(body, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByTestId("kbd-row-0"));
    fireEvent.keyDown(body, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByTestId("kbd-row-1"));
    fireEvent.keyDown(body, { key: " " });
    expect(onSelectionChange).toHaveBeenCalledWith(["2"], [ROWS[1]]);
    fireEvent.keyDown(body, { key: "Enter" });
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.keyDown(body, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  test("virtualised mode renders only the window", () => {
    const many = Array.from({ length: 500 }, (_, index) => ({
      id: String(index),
      name: `row-${index}`,
      score: index,
    }));
    const { container } = render(
      <DataTable<Row> columns={COLUMNS} data={many} rowKey={(row) => row.id} virtualized rowHeight={40} maxHeight={400} />
    );
    const rendered = container.querySelectorAll("tbody tr[role='row']");
    expect(rendered.length).toBeGreaterThan(0);
    expect(rendered.length).toBeLessThan(50);
    expect(screen.queryByText("row-499")).toBeNull();
  });
});

describe("FilterBar", () => {
  test("debounces text input", () => {
    vi.useFakeTimers();
    try {
      const onChange = vi.fn();
      render(
        <FilterBar
          urlSync={false}
          debounceMs={200}
          filters={[{ key: "q", label: "搜索", type: "text", testId: "f-q" }]}
          value={{ q: "" }}
          onChange={onChange}
        />
      );
      fireEvent.change(screen.getByTestId("f-q"), { target: { value: "abc" } });
      expect(onChange).not.toHaveBeenCalled();
      vi.advanceTimersByTime(250);
      expect(onChange).toHaveBeenCalledWith({ q: "abc" });
    } finally {
      vi.useRealTimers();
    }
  });

  test("selects commit immediately through the keyboard", async () => {
    // Since task 2.1 the select is a Base UI Select (trigger + listbox), not a
    // native `<select>`: there is no `change` event to fire, so the test drives
    // it the way a keyboard user does.
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <FilterBar
        urlSync={false}
        filters={[
          { key: "q", label: "搜索", type: "text", testId: "f-q" },
          {
            key: "status",
            label: "状态",
            type: "select",
            defaultValue: "all",
            options: [
              { label: "启用", value: "active" },
              { label: "停用", value: "disabled" },
            ],
            testId: "f-status",
          },
        ]}
        value={{ q: "abc", status: "all" }}
        onChange={onChange}
      />
    );

    await user.click(screen.getByTestId("f-status"));
    await screen.findByRole("listbox");
    // 全部 is highlighted first, 启用 second.
    await user.keyboard("{ArrowDown}");
    await user.keyboard("{ArrowDown}");
    await user.keyboard("{Enter}");

    await vi.waitFor(() => expect(onChange).toHaveBeenCalledWith({ q: "abc", status: "active" }));
  });

  test("renders one removable pill per active filter", () => {
    const onChange = vi.fn();
    render(
      <FilterBar
        urlSync={false}
        filters={[
          { key: "q", label: "搜索", type: "text" },
          {
            key: "status",
            label: "状态",
            type: "select",
            defaultValue: "all",
            options: [{ label: "启用", value: "active" }],
          },
        ]}
        value={{ q: "abc", status: "active" }}
        onChange={onChange}
      />
    );
    expect(screen.getByText("abc")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "移除 abc" }));
    expect(onChange).toHaveBeenCalledWith({ q: undefined, status: "active" });
  });
});

describe("FormDialog", () => {
  test("blocks submit on invalid input and passes the coerced payload", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const onCancel = vi.fn();
    const fields = [
      { key: "name", label: "名称", type: "text" as const, required: true },
      { key: "port", label: "端口", type: "number" as const },
    ];
    render(
      <FormDialog open title="新建密钥" fields={fields} onSubmit={onSubmit} onCancel={onCancel} testId="fd" />,
    );

    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(screen.getByText("名称不能为空")).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText(/名称/), { target: { value: "prod" } });
    fireEvent.change(screen.getByLabelText(/端口/), { target: { value: "8080" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await vi.waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith({ name: "prod", port: 8080 });
    });
  });

  test("reset restores initial values", () => {
    render(
      <FormDialog
        open
        title="编辑"
        fields={[{ key: "name", label: "名称", type: "text" }]}
        initialValues={{ name: "before" }}
        showReset
        onSubmit={() => undefined}
        onCancel={() => undefined}
      />
    );
    fireEvent.change(screen.getByLabelText(/名称/), { target: { value: "after" } });
    fireEvent.click(screen.getByRole("button", { name: "重置" }));
    expect((screen.getByLabelText(/名称/) as HTMLInputElement).value).toBe("before");
  });
});

describe("MasterDetail", () => {
  const rows: Row[] = [
    { id: "1", name: "alpha", score: 30 },
    { id: "2", name: "beta", score: 20 },
  ];

  test("selects a row, renders detail content and closes it", () => {
    render(
      <MasterDetail<Row>
        rowKey={(row) => row.id}
        syncUrl={false}
        detailMode="side"
        testId="md"
        listConfig={{ columns: COLUMNS, data: rows }}
        detailTitle={(row) => row?.name}
        detailContent={(row, { close }) => (
          <div>
            <span>详情：{row?.name}</span>
            <button type="button" onClick={close}>
              关闭详情
            </button>
          </div>
        )}
      />
    );
    fireEvent.click(screen.getByTestId("md-list-row-0"));
    expect(screen.getByText("详情：alpha")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "关闭详情" }));
    expect(screen.queryByText("详情：alpha")).toBeNull();
  });

  test("creates and deletes through the composed dialogs", async () => {
    const onCreate = vi.fn().mockResolvedValue({ id: "3", name: "gamma", score: 1 });
    const onDelete = vi.fn().mockResolvedValue(undefined);
    render(
      <MasterDetail<Row>
        rowKey={(row) => row.id}
        syncUrl={false}
        detailMode="side"
        testId="md"
        listConfig={{ columns: COLUMNS, data: rows }}
        formFields={[{ key: "name", label: "名称", type: "text", required: true }]}
        onCreate={onCreate}
        onDelete={onDelete}
        createLabel="新建"
        deleteLabel="删除"
      />
    );

    fireEvent.click(screen.getAllByRole("button", { name: "新建" })[0] as HTMLElement);
    const dialog = screen.getByRole("dialog", { name: "新建" });
    fireEvent.change(within(dialog).getByLabelText(/名称/), { target: { value: "gamma" } });
    fireEvent.click(within(dialog).getByTestId("md-form-submit"));
    await vi.waitFor(() => expect(onCreate).toHaveBeenCalled());

    fireEvent.click(screen.getByTestId("md-list-row-0"));
    fireEvent.click(screen.getByTestId("md-delete"));
    const confirm = screen.getByRole("alertdialog");
    fireEvent.click(within(confirm).getByRole("button", { name: "删除" }));
    await vi.waitFor(() => expect(onDelete).toHaveBeenCalledWith("1"));
  });

  test("switches side/drawer at the breakpoint and keeps the selection", () => {
    // Task 7.2, verified here instead of Playwright: jsdom cannot lay out, but the
    // component's only viewport input is matchMedia, so flipping it exercises the
    // same branch a resize would.
    const media = installMatchMedia(true);
    try {
      render(
        <MasterDetail<Row>
          rowKey={(row) => row.id}
          syncUrl={false}
          detailMode="auto"
          breakpoint={1024}
          testId="md"
          listConfig={{ columns: COLUMNS, data: rows }}
          detailContent={(row) => <span>详情：{row?.name}</span>}
        />
      );

      const root = screen.getByTestId("md");
      expect(root.getAttribute("data-mode")).toBe("side");
      expect(screen.queryByRole("dialog", { name: "详情" })).toBeNull();

      fireEvent.click(screen.getByTestId("md-list-row-0"));
      expect(screen.getByText("详情：alpha")).toBeTruthy();

      act(() => media.set(false));
      expect(root.getAttribute("data-mode")).toBe("drawer");
      const drawer = screen.getByRole("dialog", { name: "详情" });
      expect(within(drawer).getByText("详情：alpha")).toBeTruthy();

      act(() => media.set(true));
      expect(root.getAttribute("data-mode")).toBe("side");
      expect(screen.queryByRole("dialog", { name: "详情" })).toBeNull();
      expect(screen.getByText("详情：alpha")).toBeTruthy();
    } finally {
      media.restore();
    }
  });
});

describe("Dashboard", () => {
  test("KPIRow renders values, trends and sparklines", () => {
    const { container } = render(
      <KPIRow
        testId="kpi"
        metrics={[
          { key: "keys", label: "密钥数", value: 128, trend: { dir: "up", pct: 12 }, sparkline: [1, 3, 2, 5] },
          { key: "errors", label: "错误率", value: "0.4%", trend: { dir: "down", pct: 3 } },
        ]}
      />
    );
    expect(screen.getByText("密钥数")).toBeTruthy();
    expect(screen.getByTestId("kpi-keys").textContent).toContain("128");
    expect(screen.getByText("12%")).toBeTruthy();
    expect(container.querySelectorAll("svg path").length).toBeGreaterThan(1);
  });

  test("DashboardGrid renders widgets with states and syncs the period to the URL", () => {
    const onPeriodChange = vi.fn();
    render(
      <DashboardGrid
        testId="dash"
        periodSelector
        periodSyncUrl
        onPeriodChange={onPeriodChange}
        widgets={[
          { id: "traffic", title: "流量", component: <div>chart-body</div> },
          { id: "errors", title: "错误", loading: true, component: <div /> },
          { id: "empty", title: "空", component: <div />, empty: true },
        ]}
      />
    );
    expect(screen.getByText("chart-body")).toBeTruthy();
    expect(screen.getAllByRole("status").length).toBeGreaterThan(0);
    expect(screen.getByText("暂无数据")).toBeTruthy();

    fireEvent.click(screen.getByTestId("dash-period-this-month"));
    expect(onPeriodChange).toHaveBeenCalledWith("this-month", expect.any(Object));
    expect(window.location.search).toContain("period=this-month");
  });

  test("widget render props receive refresh and period", () => {
    const received: Array<{ token: number; hasPeriod: boolean }> = [];
    render(
      <DashboardGrid
        period="today"
        widgets={[
          {
            id: "w",
            title: "W",
            component: ({ token, period }) => {
              received.push({ token, hasPeriod: Boolean(period?.start) });
              return <div>body-{token}</div>;
            },
          },
        ]}
      />
    );
    expect(received[0]).toEqual({ token: 0, hasPeriod: true });
    fireEvent.click(screen.getByRole("button", { name: "刷新" }));
    expect(received[received.length - 1]?.token).toBe(1);
  });
});

describe("form payload typing", () => {
  test("FormValues allows primitive maps", () => {
    const values: FormValues = { name: "x", port: 1, tls: true };
    expect(values.port).toBe(1);
  });
});
