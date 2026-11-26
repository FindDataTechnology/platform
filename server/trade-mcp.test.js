// 交易台 MCP：谁能当委托人。
//
// 这是「替谁花钱」的边界：写错不会有报错，只会让一笔订单挂到错误的人名下。
// 一份 mcp.json 服务一个 cell，所以部署级 TRADE_ACTOR 不能当默认值 ——
// 那样所有用户都会以自己的名义替第一个用户花钱。

import test from "node:test";
import assert from "node:assert/strict";
import { actorFromEnv } from "./trade-mcp.js";

test("优先用部署级 TRADE_ACTOR", () => {
  assert.equal(actorFromEnv({ TRADE_ACTOR: "ops@x", CELL_USER_EMAIL: "u@x" }), "ops@x");
});

test("没有 TRADE_ACTOR 时回落 cell 自己的用户", () => {
  assert.equal(actorFromEnv({ CELL_USER_EMAIL: "u@x" }), "u@x");
});

test("两个都没有就是空串（调用方据此不出票，而不是随便挑一个）", () => {
  assert.equal(actorFromEnv({}), "");
});

test("空白值当没有", () => {
  assert.equal(actorFromEnv({ TRADE_ACTOR: "   ", CELL_USER_EMAIL: "u@x" }), "u@x");
});
