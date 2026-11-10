# fix-deploy-response-scope-and-swallowed-rejection

## Why

**pack 部署这个接口每次调用都不返回响应**——不是慢，是永远不答。

`test-agent-serving.mjs` 的 5 条 deploy 用例（约 12% 的 unit 时长）长期失败，失败形态是
"挂住到测试器上限"，所以既没有断言信息也没有异常，读起来像"环境慢"。诊断把它拆成两层：

**第一层：一个 `ReferenceError`。** 部署处理器在构造响应体时引用 `deploymentBindings`：

```js
...(deploymentBindings ? { deploymentBindings: { … } } : {}),
```

而它是在**上面那个 `try` 块里**用 `let` 声明的（`gateway/packs.js:2532`），响应体却在
`try/catch` **之后**（`:2624`）——作用域越界，于是每次部署都在构造响应时抛：

```
ReferenceError: deploymentBindings is not defined
    at deployHandler (gateway/packs.js:2627:11)
```

**第二层（更要紧）：这个异常被吞掉了。** 路由注册是

```js
void withDeployLock(packId, () => deployHandler(req, res));
```

async 处理器的拒绝**没有交回 express**，而 `withDeployLock` 里还有一条
`next.catch(() => {})`。两者相加：处理器抛错 → 无人接收 → `res` 既不 `writeHead` 也不
`end` → **调用方永远等一个不会来的响应**。线上等价于"点部署，转圈到底，日志一片安静"。

这正是这 5 条用例挂了几个月、每次吃掉 unit 12% 时长却始终没有任何错误信息的原因：
**一个一行的拼写级错误，被"吞掉拒绝"放大成了静默挂起。**

## What Changes

1. `gateway/packs.js`：把 `let deploymentBindings = null;` 提到 `let out;` 旁边（函数作用域），
   删掉 `try` 块里那个同名声明。
2. `gateway/packs.js`：路由改成**不吞拒绝**——捕获后打印栈，并在响应未发出时回 502
   （带 `err.status` 时用它）。同类错误以后会以"部署失败 502"出现，而不是挂住。

## Capabilities

（无 —— 修的是作用域错误与错误传播路径，部署语义未变。）

## 非目标

- **不改部署成功路径的任何语义**：响应字段、`deploymentBindings` 的三段结构、锁的串行化
  都保持原样。
- **不动 `deployLocks` 的清理逻辑**：`settled` 仍是 `.catch(() => {})` 之后的链尾，
  锁不会因为这次改动而卡住。

## 验证

- `test-agent-serving.mjs`：修前 **5 条挂死（单条撞 60–90s 上限，整套 ~496s，4–5 红）**
  → 修后 **71/71 全绿，12–13 秒**，连跑 3 次一致。
- 相邻套件：`deployment-bindings` / `deployment-secrets` / `deployment-binding-descriptor` /
  `deploy-tenancy` **21/21 绿**；`packs-route-surface` / `catalog-agent-presets` /
  `agent-serving-asks` / `pack-usage` **22/22 绿**。
- 反证方式记录（下一轮别再重走）：把同一条用例搬出 `node:test` 用裸 node 跑，**同样挂住**
  ⇒ 不是测试运行器的问题；钩 `res.writeHead/write/end` 观察到**一次都没被调用** ⇒ 响应根本没开始写；
  临时把 `void withDeployLock(...)` 改成带 `catch` 打印，立刻现出那条 `ReferenceError` 的栈。
