import assert from "node:assert/strict";
import { test } from "node:test";
import {
  formatSelectedCount,
  nextMenuIndex,
  resolveConfirmConfig,
  visibleActions,
} from "../../src/ui-states/index";
import type { ActionItem } from "../../src/internal/types";

test("nextMenuIndex wraps at both ends and handles Home/End", () => {
  assert.equal(nextMenuIndex(0, 0, "ArrowDown"), -1);
  assert.equal(nextMenuIndex(-1, 3, "ArrowDown"), 0);
  assert.equal(nextMenuIndex(2, 3, "ArrowDown"), 0);
  assert.equal(nextMenuIndex(-1, 3, "ArrowUp"), 2);
  assert.equal(nextMenuIndex(0, 3, "ArrowUp"), 2);
  assert.equal(nextMenuIndex(1, 3, "Home"), 0);
  assert.equal(nextMenuIndex(1, 3, "End"), 2);
  assert.equal(nextMenuIndex(1, 3, "Tab"), 1);
});

test("resolveConfirmConfig expands `confirm: true` into copy", () => {
  const config = resolveConfirmConfig({ label: "删除" });
  assert.equal(config, null);
  assert.equal(resolveConfirmConfig({ label: "删除", confirm: false }), null);

  const expanded = resolveConfirmConfig({ label: "删除", confirm: true });
  assert.equal(expanded?.title, "确定要删除吗？");
  assert.equal(expanded?.confirmLabel, "确认");
  assert.equal(expanded?.cancelLabel, "取消");
  assert.ok(expanded?.description);
});

test("resolveConfirmConfig keeps caller copy and does not mutate it", () => {
  const custom = resolveConfirmConfig({
    label: "归档",
    confirm: { title: "归档这条记录？", confirmLabel: "归档", description: "可恢复" },
  });
  assert.equal(custom?.title, "归档这条记录？");
  assert.equal(custom?.confirmLabel, "归档");
  assert.equal(custom?.description, "可恢复");
  assert.equal(custom?.cancelLabel, "取消", "missing fields fall back");
});

test("formatSelectedCount uses the host template when provided", () => {
  assert.equal(formatSelectedCount(3), "已选择 3 项");
  assert.equal(formatSelectedCount(0), "已选择 0 项");
  assert.equal(formatSelectedCount(2, (count) => `${count} selected`), "2 selected");
});

test("visibleActions drops items hidden for the row and keys the rest", () => {
  type Row = { id: string; locked: boolean };
  const items: ActionItem<Row>[] = [
    { label: "编辑", onClick: () => undefined },
    { label: "解锁", key: "unlock", onClick: () => undefined, hidden: (row) => !row?.locked },
    { label: "删除", onClick: () => undefined, hidden: () => false },
  ];
  const visible = visibleActions(items, { id: "1", locked: false });
  assert.deepEqual(visible.map((item) => item.label), ["编辑", "删除"]);
  assert.equal(visible[0]?.key, "0:编辑");
  assert.equal(visible[1]?.key, "2:删除");

  assert.deepEqual(
    visibleActions(items, { id: "1", locked: true }).map((item) => item.key),
    ["0:编辑", "unlock", "2:删除"]
  );
});
