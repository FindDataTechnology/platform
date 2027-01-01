// mobile-control-plane-tier1: 第一梯队控制面两页（/tide 与 /abilities/board）
// 的判据回归 —— 用真源码与真分类表，不抄一份规则。
//
// 这一波最容易出的三个错都是「看起来没问题」的静默错：
//   1. 页面注册了但没有任何入站导航 —— 发了却到不了，小程序构建期闸门会红；
//   2. 把原始 updatedAt 摆上屏 —— 台账里有 200ms 的行会显示成 1970；
//   3. 把 503（能力库没起来）当普通错误 —— 用户读成「这台机器没有能力」。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");

const PAGES = [
  "miniapp/src/pages/tide/index.tsx",
  "miniapp/src/pages/abilities-board/index.tsx",
  "app/src/app/tide.tsx",
  "app/src/app/abilities-board.tsx",
];

test("四个页面都存在且走内核归一化，不自己写解析", () => {
  for (const p of PAGES) {
    const src = read(p);
    assert.match(src, /normalizeTideBoard(Page)?|fetchAbilities|mobile-control-plane/, `${p} 未走内核`);
  }
});

test("原始 updatedAt 不上屏：tide 两页只用内核给的 updatedLabel", () => {
  for (const p of ["miniapp/src/pages/tide/index.tsx", "app/src/app/tide.tsx"]) {
    const src = read(p);
    assert.match(src, /row\.updatedLabel/, `${p} 没用 updatedLabel`);
    assert.doesNotMatch(src, /row\.updatedAt/, `${p} 把原始 updatedAt 摆上了屏`);
  }
});

test("状态与闸门词条经内核映射；不认识的词原样显示而不是猜", () => {
  for (const p of ["miniapp/src/pages/tide/index.tsx", "app/src/app/tide.tsx"]) {
    const src = read(p);
    assert.match(src, /tideBoardStatusKey/, `${p} 缺状态词条映射`);
    assert.match(src, /tideBoardVerdictKey/, `${p} 缺闸门词条映射`);
    // 映射失败必须有回退到原始词的路径（诚实），不能一律给一个「就绪」之类的词
    assert.match(src, /默认值|defaultValue|\?\?\s*row\.status|raw \|\|/, `${p} 没有回退到原始词`);
  }
});

test("能力组合页区分 503 与 404：能力库没起来 ≠ 没有能力", () => {
  for (const p of ["miniapp/src/pages/abilities-board/index.tsx", "app/src/app/abilities-board.tsx"]) {
    const src = read(p);
    assert.match(src, /isControlPlaneUnavailable/, `${p} 没区分 503`);
    assert.match(src, /isControlPlaneAbsent/, `${p} 没区分 404`);
  }
});

test("两页在两端都有真实入站导航（注册 ≠ 可达）", () => {
  const control = read("miniapp/src/pages/control/index.tsx");
  assert.ok(control.includes("/pages/tide/index"), "小程序控制面未指向 pages/tide/index");
  assert.ok(control.includes("/pages/abilities-board/index"), "小程序控制面未指向 pages/abilities-board/index");
  const resources = read("app/src/app/(tabs)/resources.tsx");
  assert.ok(resources.includes('"/tide"'), "原生资源页未指向 /tide");
  assert.ok(resources.includes('"/abilities-board"'), "原生资源页未指向 /abilities-board");
});

test("两端 app.config / 路由表注册了两页", () => {
  const cfg = read("miniapp/src/app.config.ts");
  assert.ok(cfg.includes("pages/tide/index") && cfg.includes("pages/abilities-board/index"), "小程序未注册两页");
  // expo-router 是文件路由：文件存在即注册，这里核的是返回父级表里有它们
  const back = read("packages/core/src/lib/mobile-back.ts");
  assert.ok(back.includes('"pages/tide/index": "pages/control/index"'), "小程序 tide 返回父级未登记");
  assert.ok(back.includes('tide: "control"'), "原生 tide 返回父级未登记");
  assert.ok(back.includes('"abilities-board": "control"'), "原生 abilities-board 返回父级未登记");
});

test("分类表把两条路由标成已有并给真实 ref（两端都要）", () => {
  const c = JSON.parse(read("scripts/mobile-parity-classification.json"));
  for (const route of ["/tide", "/abilities/board"]) {
    const e = c.entries.find((x) => x.web === route);
    assert.ok(e, `缺 ${route}`);
    assert.equal(e.miniapp.status, "已有", `${route} miniapp`);
    assert.equal(e.app.status, "已有", `${route} app`);
    assert.ok(e.miniapp.ref && e.app.ref, `${route} 缺 ref`);
  }
});

test("负例：把 updatedAt 换回来，上面第一条就会判红", () => {
  const src = read("miniapp/src/pages/tide/index.tsx").replace("row.updatedLabel", "row.updatedAt");
  assert.match(src, /row\.updatedAt/, "负例构造失败");
  assert.throws(() => {
    assert.doesNotMatch(src, /row\.updatedAt/);
  });
});
