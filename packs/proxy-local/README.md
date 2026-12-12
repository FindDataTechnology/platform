# proxy-local

本地 exec 适配器最小插件（openspec: `local-plugin-set` D2，蓝图 ac-lzd-1 的本地插件清单之一）。

## 它做什么

声明 `facetPlugin.provides.exec: ["local"]`，并在 entry 的 `registerAdapter` 里向宿主
注入一个**声明式** harness 工厂（本地直连、代理关闭）。它证明 exec 面能被真插件接通：

- 装后 `host.harnessNames()` 含 `local`，`harness.create("local")` 返回形状合法的适配器；
- 卸后 `local` 从名字表消失，`create("local")` 抛 `-32005`（宿主换成了拒答工厂）；
- 适配器的 `turn()` 结构性拒答（`PROXY_LOCAL_DECLARATIVE`）——它是声明，不是运行时。

## 声明形状的一个事实

`provides.exec` 的取值是**闭集** `["local", "k8s"]`（`lib/plugin-contribution-spec.js`
的 `FACET_EXEC_KINDS`）。本 change 的 tasks/design 写的是 `["spawn"]`，那是「spawn 形态
的本地适配器」的口语说法；宿主只收闭集值，而**适配器名**才是自由的那个（注册名必须 ∈
声明）。因此这里声明 `["local"]`，适配器名同为 `local`。

## 装

```bash
facet plugin add packs/proxy-local
facet plugin enable proxy-local   # exec 插件需要一个带 harness registry 的宿主；facet board 默认满足
```

## 为什么本地需要它

`ships-dark` 的代理注入（`FD_PROXY_FORWARDER`）在本地没有提供者池可用。这个插件就是
那条「关闭代理池、本地直连」的声明：不是功能缺失，是一个显式的形态选择。
