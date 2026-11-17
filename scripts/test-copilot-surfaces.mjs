// 萬星副驾挂载判定的单元测试（unify-yizuo-copilot-surface 1.1/1.2）。
//
// 判定必须是纯函数：它决定「本路由有没有原生对话入口」，而原生对话入口的
// 挂载点由 CopilotDockTrigger 定义——两处口径漂移会让某一面同时出现两个
// 对话入口，或者一个都没有。
//
// 跑法：node --test scripts/test-copilot-surfaces.mjs
// （Node ≥22 的类型剥离直接加载 .ts，不需要先编译。）
import test from "node:test";
import assert from "node:assert/strict";

const { shouldMountWanxingCopilot } = await import(
  "../web/src/lib/copilotSurfaces.ts"
);

test("有原生对话入口的面：萬星退场", () => {
  for (const path of [
    "/chat",
    "/chat/abc",
    "/zhiyu",
    "/zhiyu/room-1",
    "/boards/facet",
    "/fleets",
    "/fleets/f1",
    "/packs",
    "/login",
  ]) {
    assert.equal(shouldMountWanxingCopilot(path), false, path);
  }
});

test("市场 tab 退场，其它 tab 保留", () => {
  assert.equal(shouldMountWanxingCopilot("/agents"), false);
  assert.equal(shouldMountWanxingCopilot("/agents", "?tab=market"), false);
  assert.equal(shouldMountWanxingCopilot("/agents", "?tab=agents"), false);
  assert.equal(shouldMountWanxingCopilot("/agents", "?tab=skills"), true);
  assert.equal(shouldMountWanxingCopilot("/agents", "?tab=apps"), true);
});

test("配置类面无对话入口：萬星保留", () => {
  for (const path of [
    "/",
    "/knowledge",
    "/memory",
    "/apps",
    "/settings/general",
    "/teams/directory",
    "/machines",
    "/tasks",
    "/dashboard",
  ]) {
    assert.equal(shouldMountWanxingCopilot(path), true, path);
  }
});

test("前缀不误伤：/chatroom 之类不是 /chat", () => {
  assert.equal(shouldMountWanxingCopilot("/chatroom"), true);
  assert.equal(shouldMountWanxingCopilot("/fleetship"), true);
});
