/**
 * 行为层适配器（v0.2）：行为全部来自 Zag 的状态机，这一层只做「建机器 + 铺 props + 按 api 渲染」。
 *
 * 不做的事：不自己实现键盘模型、不算焦点顺序、不拼 aria 组合、不管定位算法。
 * 换框架时把本文件换成对应 adapter（@zag-js/react 等），machine 与契约层不动。
 */
import * as zagDialog from "@zag-js/dialog";
import * as zagCombobox from "@zag-js/combobox";
import * as zagDatePicker from "@zag-js/date-picker";
import { VanillaMachine, normalizeProps, spreadProps } from "@zag-js/vanilla";
import { ListCollection } from "@zag-js/collection";
import { parseDate } from "@internationalized/date";

const q = (root, sel) => root.querySelector(sel);
const qa = (root, sel) => Array.from(root.querySelectorAll(sel));
const part = (name) => `[data-part="${name}"]`;

function mountParts(pairs) {
  const out = [];
  for (const [el, props] of pairs) if (el && props) out.push(spreadProps(el, props));
  return out;
}

/* ============ Dialog：@zag-js/dialog ============ */
function mountDialog(root) {
  const trigger = q(root, part("trigger"));
  const backdrop = q(root, part("backdrop"));
  const positioner = q(root, part("positioner"));
  const content = q(root, part("content"));
  if (!content) return null;

  const machine = new VanillaMachine(zagDialog.machine, {
    id: root.id || undefined,
    role: "dialog",
    modal: true,
    preventScroll: true,
    restoreFocus: true,
  });

  const render = () => {
    const api = zagDialog.connect(machine.service, normalizeProps);
    mountParts([
      [trigger, api.getTriggerProps()],
      [backdrop, api.getBackdropProps()],
      [positioner, api.getPositionerProps()],
      [content, api.getContentProps()],
      [q(root, part("title")), api.getTitleProps()],
      [q(root, part("description")), api.getDescriptionProps()],
      [q(root, part("closeTrigger")), api.getCloseTriggerProps()],
    ]);
    root.dataset.state = api.open ? "open" : "closed";
  };

  machine.start();
  machine.subscribe(render);
  render();

  return {
    render,
    open: () => machine.send({ type: "OPEN" }),
    close: () => machine.send({ type: "CLOSE" }),
  };
}

/* ============ Select：@zag-js/combobox（readonly = select-only 组合框） ============ */
function mountSelect(root) {
  const input = q(root, part("input"));
  const trigger = q(root, part("trigger"));
  const positioner = q(root, part("positioner"));
  const content = q(root, part("content"));
  if (!input || !content) return null;

  const nodes = qa(root, part("item"));
  const items = nodes.map((li) => ({
    label: (q(li, part("itemText")) || li).textContent.trim(),
    value: li.dataset.value || li.textContent.trim(),
  }));
  const collection = new ListCollection({ items });
  const initial = root.dataset.value;

  const machine = new VanillaMachine(zagCombobox.machine, {
    id: root.id || undefined,
    collection,
    readonly: true,
    inputBehavior: "none",
    defaultValue: initial ? [initial] : [],
    positioning: {
      placement: "bottom-start",
      sameWidth: true,
      gutter: 4,
      // 锚点用整条控件，不用那颗 5px 宽的箭头按钮
      getAnchorElement: () => q(root, part("control")),
    },
    onValueChange: ({ value }) => {
      root.dataset.value = value[0] ?? "";
    },
  });

  let isOpen = false;
  const render = () => {
    const api = zagCombobox.connect(machine.service, normalizeProps);
    isOpen = api.open;
    mountParts([
      [input, api.getInputProps()],
      [trigger, api.getTriggerProps()],
      [positioner, api.getPositionerProps()],
      [content, api.getContentProps()],
    ]);
    api.collection.items.forEach((item, i) => {
      const li = nodes[i];
      if (!li) return;
      mountParts([
        [li, api.getItemProps({ item })],
        [q(li, part("itemText")), api.getItemTextProps({ item })],
        [q(li, part("itemIndicator")), api.getItemIndicatorProps({ item })],
      ]);
    });
    const selected = api.value;
    input.value = collection.items
      .filter((it) => selected.includes(it.value))
      .map((it) => it.label)
      .join(", ");
    root.dataset.state = api.open ? "open" : "closed";
  };

  machine.start();
  machine.subscribe(render);
  render();

  // 点整条控件就展开：只认那颗箭头按钮是 2010 年的交互。antd 版点输入框也会展开，
  // 两套实现必须在这个最基础的 affordance 上一致（一致性验收 A3 就是查这个）。
  const control = q(root, part("control"));
  if (control) {
    control.addEventListener("click", (e) => {
      if (trigger && trigger.contains(e.target)) return; // 箭头自己会 toggle
      if (!isOpen) machine.send({ type: "OPEN" });
    });
  }

  return { render, open: () => machine.send({ type: "OPEN" }), close: () => machine.send({ type: "CLOSE" }) };
}

/* ============ DatePicker：@zag-js/date-picker ============ */
function mountDatePicker(root) {
  const input = q(root, part("input"));
  const trigger = q(root, part("trigger"));
  const positioner = q(root, part("positioner"));
  const content = q(root, part("content"));
  const body = q(root, part("tableBody"));
  const title = q(root, part("viewTrigger")) || q(root, ".ds-calendar__title");
  if (!input || !content || !body) return null;

  const initial = root.dataset.value;
  let current = initial ? [parseDate(initial)] : [];

  const machine = new VanillaMachine(zagDatePicker.machine, {
    id: root.id || undefined,
    selectionMode: "single",
    closeOnSelect: true,
    locale: "zh-CN",
    timeZone: "Asia/Shanghai",
    placeholder: "选择日期",
    value: initial ? [parseDate(initial)] : [],
    positioning: {
      placement: "bottom-end",
      gutter: 4,
      getAnchorElement: () => q(root, part("control")),
    },
    onValueChange: ({ value }) => {
      // 只有「在日历面板里动过手」才认这次变更。Zag 在弹层 OPEN 时会顺带发一次以今天为值的
      // 变更（不是用户意图），照单全收会把「已选 12-15」在重开时悄悄改成「今天」，
      // 输入框和 aria-selected 一起漂移。受控 + 拒绝非用户变更，是唯一稳的写法。
      if (!userActing) {
        if (JSON.stringify(value.map(String)) !== JSON.stringify(current.map(String))) {
          machine.updateProps({ value: current });
        }
        return;
      }
      current = value;
      root.dataset.value = value[0] ? value[0].toString() : "";
      input.value = root.dataset.value;   // 展示文本跟着机器给的日期走
    },
  });

  let isOpen = false;
  // 「这一次弹出里用户动过手」：面板内 pointer/key 交互置真，面板一关就复位。
  // 不用微任务清标记 —— Zag 的 onValueChange 可能晚于一次微任务到达，早清会把真选择也拒掉。
  let userActing = false;
  let wasOpen = false;
  const markActing = () => { userActing = true; };
  const render = () => {
    const api = zagDatePicker.connect(machine.service, normalizeProps);
    isOpen = api.open;
    if (api.open && !wasOpen) userActing = false;  // 每次「刚弹出」时清标记；关闭的瞬间不能清（选完即关，值变更紧跟着来）
    wasOpen = api.open;
    mountParts([
      [input, api.getInputProps()],
      [trigger, api.getTriggerProps()],
      [positioner, api.getPositionerProps()],
      [content, api.getContentProps()],
      [q(root, part("view")), api.getViewProps()],
      [q(root, part("viewControl")), api.getViewControlProps()],
      [q(root, part("prevTrigger")), api.getPrevTriggerProps()],
      [q(root, part("nextTrigger")), api.getNextTriggerProps()],
      [q(root, part("table")), api.getTableProps()],
      [q(root, part("tableHeader")), api.getTableHeaderProps()],
    ]);
    if (title) title.textContent = api.visibleRangeText?.formatted ?? "";

    const rows = api.weeks.map((week) => {
      const tr = document.createElement("tr");
      spreadProps(tr, api.getTableRowProps());
      for (const date of week) {
        const td = document.createElement("td");
        spreadProps(td, api.getDayTableCellProps({ value: date }));
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ds-calendar__day";
        btn.textContent = String(date.day);
        spreadProps(btn, api.getDayTableCellTriggerProps({ value: date }));
        td.appendChild(btn);
        tr.appendChild(td);
      }
      return tr;
    });
    body.replaceChildren(...rows);

    // Zag 在状态迁移里就把焦点放到目标日期格上，我们的重建会把那个节点换掉，
    // 所以重建后把焦点补回机器标记的格子（[data-focus]），只在这一刻接管。
    const focusTarget = body.querySelector("[data-focus]");
    if (root.dataset.state === "open" && focusTarget && !content.contains(document.activeElement)) {
      focusTarget.focus();
    }

    if (!root.dataset.value && api.value?.[0]) root.dataset.value = api.value[0].toString();
    input.value = root.dataset.value || "";
    root.dataset.state = api.open ? "open" : "closed";
  };

  // 监听挂在 positioner 上：日历表格是 content 的兄弟节点，不在 content 里面。
  const panel = positioner || content;
  panel.addEventListener("pointerdown", markActing, true);
  panel.addEventListener("keydown", markActing, true);

  machine.start();
  machine.subscribe(render);
  render();

  const control = q(root, part("control"));
  if (control) {
    control.addEventListener("click", (e) => {
      if (trigger && trigger.contains(e.target)) return;
      if (!isOpen) machine.send({ type: "OPEN" });
    });
  }

  return { render, open: () => machine.send({ type: "OPEN" }), close: () => machine.send({ type: "CLOSE" }) };
}

/* ============ 挂载 ============ */
const MOUNTERS = { dialog: mountDialog, select: mountSelect, datepicker: mountDatePicker };

function initAll(root) {
  const scope = root || document;
  qa(scope, "[data-behavior]").forEach((el) => {
    const mount = MOUNTERS[el.dataset.behavior];
    if (!mount || el.dataset.dsReady) return;
    el.dataset.dsReady = el.dataset.behavior;
    const ctrl = mount(el);
    if (ctrl) el.__dsCtrl = ctrl;
  });
}

function openDialog(id) {
  if (globalThis.__dsNoAutoInit) return null;   // 红对照下连懒挂载也不许发生
  const el = typeof id === "string" ? document.getElementById(id) : id;
  if (!el) return null;
  if (!el.dataset.dsReady) initAll(document);
  el.__dsCtrl?.open();
  return el;
}

/* 声明式开关：任意按钮可开/关某个弹层，不必成为 Zag 的 trigger part */
document.addEventListener("click", (e) => {
  const t = e.target;
  if (!t || !t.closest) return;
  const open = t.closest("[data-dialog-open]");
  if (open) openDialog(open.dataset.dialogOpen);
  const close = t.closest("[data-dialog-close]");
  if (close) close.closest("[data-behavior='dialog']")?.__dsCtrl?.close();
});

globalThis.DSBehavior = { initAll, openDialog, mountDialog, mountSelect, mountDatePicker };

// ?disable=1 关掉自动初始化，用于红对照（判据必须因此失败）
if (new URLSearchParams(location.search).get("disable") === "1") globalThis.__dsNoAutoInit = true;

const boot = () => {
  if (globalThis.__dsNoAutoInit) return;
  initAll(document);
};
if (document.readyState !== "loading") boot();
else document.addEventListener("DOMContentLoaded", boot);
