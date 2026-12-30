// <Workbench> 局部失败契约：未接线 widget 标「未接线 + ability id」，其余照常；
// 未知类型渲染 unsupported 并上报。纯函数侧 + 渲染层标记静态核对。

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateWorkbenchSpec, widgetBindingState, workbenchWidgets } from "../src/workbench/spec.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const workbenchSrc = fs.readFileSync(path.join(here, "../src/workbench/index.tsx"), "utf8");

const spec = {
  schema: "workbench-spec/1",
  id: "partial-board",
  title: "局部失败",
  groups: [
    {
      id: "g",
      widgets: [
        { id: "wired", type: "metric", ability: "known-ability", op: "known.op" },
        { id: "orphan", type: "metric", ability: "missing-ability", op: "missing.op" },
        { id: "legacy", type: "matrix", static: true },
      ],
    },
  ],
};

test("未接线：宿主目录缺 ability 时该 widget 为 unwired，其余仍 wired", () => {
  const widgets = workbenchWidgets(spec);
  assert.deepEqual(
    widgets.map((w) => [w.id, widgetBindingState(w.raw, ["known-ability"])]),
    [
      ["wired", "wired"],
      ["orphan", "unwired"],
      ["legacy", "static"],
    ]
  );
  // 无目录时全部按 wired（宿主选择不窄化）
  assert.equal(widgetBindingState(widgets[1].raw, undefined), "wired");
});

test("未接线：带目录校验时 ABILITY_NOT_IN_CATALOG 指向具体 widget，同时未知类型只是警告", () => {
  const result = validateWorkbenchSpec(spec, { abilities: ["known-ability"] });
  assert.equal(result.ok, false, "validateWorkbenchSpec 带目录时未接线是错误（保证报给用户）");
  assert.deepEqual(result.errors.map((e) => [e.code, e.path]), [["ABILITY_NOT_IN_CATALOG", "groups[0].widgets[1].ability"]]);
  assert.deepEqual(result.warnings.map((w) => w.code), ["WIDGET_TYPE_UNKNOWN"]);
});

test("<Workbench> 渲染层保留未接线与 unsupported 的可见标记和上报钩子", () => {
  assert.match(workbenchSrc, /data-workbench-unwired=/);
  assert.match(workbenchSrc, /未接线：/);
  assert.match(workbenchSrc, /data-workbench-unsupported=/);
  assert.match(workbenchSrc, /onUnsupported\?\./);
  // 未接线分支先于数据渲染，未知类型优先报 unsupported
  const indexUnsupported = workbenchSrc.indexOf("if (widgetUnsupported) return <Unsupported");
  const indexUnwired = workbenchSrc.indexOf('if (binding === "unwired") return <Unwired');
  assert.ok(indexUnsupported > 0 && indexUnwired > indexUnsupported, "unsupported 判定在 unwired 之前");
});
