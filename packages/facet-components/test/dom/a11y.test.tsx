import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axe from "axe-core";
import { useState } from "react";
import { describe, expect, test, vi } from "vitest";
import { FilterBar } from "../../src/filter-bar/index";
import { FormDialog } from "../../src/form-dialog/index";
import { ActionMenu } from "../../src/ui-states/index";

/**
 * Accessibility contract for the three interactive surfaces of task 2.2:
 * `FormDialog`, `ActionMenu` and `FilterBar`'s select filter.
 *
 * Since `component-library-base-ui` (design D2) medium, focus containment, `Esc`
 * and focus return are owned by `@base-ui/react`, so these tests assert
 * *observable behaviour* — where focus lands, what a key press does, how the
 * trigger is named — never a Base UI internal. `axe` closes the loop: whatever
 * the primitive gets wrong in markup shows up as a serious violation.
 *
 * Two jsdom limits are handled explicitly instead of being papered over:
 *  - jsdom does not run Base UI's initial-focus step (a real browser moves focus
 *    into the dialog on open), so the Tab tests place focus inside first and
 *    then prove it cannot leave.
 *  - jsdom has no layout and no canvas, so axe can only ever return
 *    `incomplete` for `color-contrast`. Contrast is gated separately by
 *    `node scripts/test-design-tokens.mjs` against the token pairs.
 */

const AXE_OPTIONS: axe.RunOptions = {
  rules: {
    "color-contrast": { enabled: false },
    // The surfaces mount into a bare `document.body` here, so there is no page
    // landmark to sit inside.
    region: { enabled: false },
  },
};

async function seriousViolations(node: Element): Promise<axe.Result[]> {
  const results = await axe.run(node, AXE_OPTIONS);
  return [...results.violations, ...results.incomplete].filter(
    (violation) => violation.impact === "serious" || violation.impact === "critical"
  );
}

/** Everything tabbable inside `root`, in DOM order — the ring a modal holds. */
function focusables(root: Element): HTMLElement[] {
  return Array.from(
    root.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((element) => element.getAttribute("aria-hidden") !== "true");
}

const FIELDS = [
  { key: "name", label: "名称", type: "text" as const, required: true },
  { key: "port", label: "端口", type: "number" as const },
];

/** A page-owned trigger plus the dialog it opens — the real open/close flow. */
function DialogHarness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        打开表单
      </button>
      {open ? (
        <FormDialog open title="新建密钥" fields={FIELDS} onSubmit={() => undefined} onCancel={() => setOpen(false)} />
      ) : null}
    </>
  );
}

describe("the gate itself", () => {
  test("reports a nameless control as serious — the axe half can go red", async () => {
    const { container } = render(<input type="text" />);
    const ids = (await seriousViolations(container)).map((violation) => violation.id);
    expect(ids).toContain("label");
  });

  test("does not report a labelled control — the axe half is not always red", async () => {
    const { container } = render(
      <label>
        名称
        <input type="text" />
      </label>
    );
    expect(await seriousViolations(container)).toEqual([]);
  });
});

describe("FormDialog accessibility", () => {
  test("Tab cycles inside the dialog and the page behind it is hidden from assistive tech", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <FormDialog open title="新建密钥" fields={FIELDS} onSubmit={() => undefined} onCancel={() => undefined} />
    );
    const dialog = screen.getByRole("dialog", { name: "新建密钥" });
    const ring = focusables(dialog);
    // Name, port, close, cancel, save.
    expect(ring.length).toBe(5);

    // A browser puts focus in the dialog on open; jsdom skips that step.
    ring[0]?.focus();

    for (let step = 0; step < ring.length * 2 + 1; step += 1) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    for (let step = 0; step < ring.length * 2 + 1; step += 1) {
      await user.tab({ shift: true });
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    void container;
  });

  test("Escape closes the dialog and returns focus to the trigger", async () => {
    const user = userEvent.setup();
    render(<DialogHarness />);

    const trigger = screen.getByRole("button", { name: "打开表单" });
    await user.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "新建密钥" });
    // Stand in for the browser's initial focus so `Esc` is pressed from inside.
    focusables(dialog)[0]?.focus();

    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });

  test("the title names the dialog and every field is reachable by its label", () => {
    render(<FormDialog open title="新建密钥" fields={FIELDS} onSubmit={() => undefined} onCancel={() => undefined} />);
    const dialog = screen.getByRole("dialog", { name: "新建密钥" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(screen.getByLabelText(/名称/).tagName).toBe("INPUT");
    expect(screen.getByLabelText(/端口/).tagName).toBe("INPUT");
  });

  test("axe finds no serious violation inside the dialog", () => {
    render(
      <FormDialog
        open
        title="新建密钥"
        description="创建一个新的访问密钥"
        fields={FIELDS}
        onSubmit={() => undefined}
        onCancel={() => undefined}
      />
    );
    const dialog = screen.getByRole("dialog", { name: "新建密钥" });
    return seriousViolations(dialog).then((violations) => expect(violations).toEqual([]));
  });
});

describe("ActionMenu accessibility", () => {
  const items = () => [
    { label: "编辑", onClick: vi.fn() },
    { label: "复制", onClick: vi.fn() },
    { label: "删除", variant: "destructive" as const, onClick: vi.fn() },
  ];

  test("ArrowDown moves the highlight and Enter activates the highlighted item", async () => {
    const user = userEvent.setup();
    const [edit, copy] = items();
    const remove = { label: "删除", variant: "destructive" as const, onClick: vi.fn() };
    render(<ActionMenu label="更多操作" items={[edit, copy, remove]} />);

    const trigger = screen.getByRole("button", { name: "更多操作" });
    expect(trigger.getAttribute("aria-haspopup")).toBe("menu");

    await user.click(trigger);
    await screen.findByRole("menu");

    await user.keyboard("{ArrowDown}");
    await user.keyboard("{Enter}");

    expect(edit.onClick).toHaveBeenCalledTimes(1);
    expect(copy.onClick).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  test("Escape closes the menu and returns focus to the trigger", async () => {
    const user = userEvent.setup();
    render(<ActionMenu label="更多操作" items={items()} />);

    const trigger = screen.getByRole("button", { name: "更多操作" });
    await user.click(trigger);
    await screen.findByRole("menu");

    await user.keyboard("{Escape}");

    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });

  test("the menu is named and its entries are menuitems", async () => {
    const user = userEvent.setup();
    render(<ActionMenu label="更多操作" items={items()} />);
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    const menu = await screen.findByRole("menu");
    expect(menu.getAttribute("aria-label")).toBe("更多操作");
    expect(within(menu).getAllByRole("menuitem")).toHaveLength(3);
  });

  test("axe finds no serious violation with the menu open", async () => {
    const user = userEvent.setup();
    render(<ActionMenu label="更多操作" items={items()} />);
    await user.click(screen.getByRole("button", { name: "更多操作" }));
    const menu = await screen.findByRole("menu");
    expect(await seriousViolations(menu)).toEqual([]);
  });
});

describe("FilterBar accessibility", () => {
  const selectFilter = {
    key: "status",
    label: "状态",
    type: "select" as const,
    defaultValue: "all",
    options: [
      { label: "启用", value: "active" },
      { label: "停用", value: "disabled" },
    ],
    testId: "f-status",
  };

  test("ArrowDown moves through the options and Enter commits the highlighted one", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<FilterBar urlSync={false} filters={[selectFilter]} value={{ status: "all" }} onChange={onChange} />);

    await user.click(screen.getByTestId("f-status"));
    const listbox = await screen.findByRole("listbox");
    expect(within(listbox).getAllByRole("option").length).toBe(3); // 全部 + 启用 + 停用

    // First ArrowDown lands on the selected placeholder ("全部"), the second on 启用.
    await user.keyboard("{ArrowDown}");
    await user.keyboard("{ArrowDown}");
    await user.keyboard("{Enter}");

    await waitFor(() => expect(onChange).toHaveBeenCalledWith({ status: "active" }));
  });

  test("the select trigger is a combobox named by the filter label", () => {
    render(<FilterBar urlSync={false} filters={[selectFilter]} value={{ status: "all" }} onChange={() => undefined} />);
    const trigger = screen.getByRole("combobox", { name: "状态" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });

  test("axe finds no serious violation", async () => {
    const { container } = render(
      <>
        <FilterBar urlSync={false} filters={[selectFilter]} value={{ status: "all" }} onChange={() => undefined} />
        <FilterBar
          urlSync={false}
          filters={[{ key: "q", label: "搜索", type: "text", placeholder: "搜索名称", testId: "f-q" }]}
          value={{ q: "" }}
          onChange={() => undefined}
        />
      </>
    );
    expect(await seriousViolations(container)).toEqual([]);
  });

  /**
   * Known gap, deliberately encoded as an inverted test: the free-text filter
   * renders a bare `<input>` with no `aria-label`/`<label>`, so axe reports a
   * `label` violation (impact: critical) whenever the filter bar has no
   * placeholder. The fix is one attribute in `src/filter-bar/index.tsx`, which
   * task 2.1 owns and this card may not touch. Once that line lands this test
   * fails ("expected to fail but passed") — delete the `.fails` then.
   */
  test.fails("the free-text filter has an accessible name", async () => {
    const { container } = render(
      <FilterBar
        urlSync={false}
        filters={[{ key: "q", label: "搜索", type: "text", testId: "f-q" }]}
        value={{ q: "" }}
        onChange={() => undefined}
      />
    );
    const results = await axe.run(container, AXE_OPTIONS);
    expect(results.violations.filter((violation) => violation.id === "label")).toEqual([]);
  });
});
