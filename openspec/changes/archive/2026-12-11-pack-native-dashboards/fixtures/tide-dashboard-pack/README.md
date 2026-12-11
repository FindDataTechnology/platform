# tide-dashboard-pack — 首个 pack 原生 dashboard 的资产与夹具

这是 `pack-native-dashboards` 的验收夹具，同时是 **tide dashboard 的第一份真实产物**：
一个纯静态 SPA（KPI 行 / 波次泳道 / 真分页任务表 / pack 发现面），数据全部来自既有只读端点
（`/api/tide/overview`、`/api/tide/tasks`、`/api/mypacks`、`/api/marketplace/marketplace.json`）。

```
web-src/                源（手写，无构建链依赖：原生 ESM + CSS）
web/                    产物（= web-src 的拷贝；pack 分发是 tarball 语义，产物随包走）
manifest.fragment.json  由 build.mjs 生成：dashboard 段 + 内联 files（路径→文本）
build.mjs               拷贝 + 内联 + 校验 + --check 防漂移
core.test.mjs           纯逻辑单测（分页/KPI/gate 展开/pack 行/基址）
pack.test.mjs           段校验 → 落盘 → 真路由服务 → 卸载 404（ac-pnd-1/2）
```

## 为什么 assets 内联在 manifest 里

市场安装通道只交 manifest（`skill.files` 同款先例）：pack 能装上的东西必须在 manifest 里。
所以 `dashboard.files` 是路径→文本映射，落盘与托管都以它为准；`web/` 目录是同一份内容、给人和
`.yizpack` 打包看的。`build.mjs --check` 钉住两者不漂移。

## 复跑

```bash
cd openspec/changes/pack-native-dashboards/fixtures/tide-dashboard-pack
node build.mjs --check          # 产物与源一致
node --test core.test.mjs       # 12 tests：真分页（45 条 → 3 页，内容不同）+ KPI 口径
node --test pack.test.mjs       # 5 tests：manifest 校验绿 / 落盘 / 200+CSP / 卸载 404
```

## 三通道现状

| 通道 | 状态 | 证据 / 缺口 |
|---|---|---|
| ③ standalone | ✅ 机制可用 | `pack.test.mjs`：已装夹具 pack，`GET /api/pack-dashboard/<packId>/` → 200 + `CSP: sandbox allow-scripts`。浏览器真实渲染需起栈（本机无 node_modules，交 CI/真机） |
| ② facet 嵌入 | ⛔ 入口未接 | 托管路由已挂在 `facet/index.js`；facet web 的“打开看板”入口在 `facet/web/src`（不在本簇文件白名单内） |
| ① 壹座 external-service | ⛔ catalog 未加 | 壹座侧“打开看板”入口已落在 `web/src/components/packs/MyPacksView.tsx`（读已装 manifest 的 dashboard 段）；`agents.json` 的 external-service 条目不在白名单内 |

## 装进 tide-coding-fleet（跨仓，本簇未做）

`fleet-packs/tide/tide-coding-fleet/` 是**另一个仓**（`~/finddata/fleet-packs`），其 `manifest.json`
按 `tide-pack-build` 规范只能由 `tooling/cast_fleet_template.py` 派生，而该铸造器的转发键表
（`("console", "memory", "board", "acceptance", "monitoring")`）不含 `dashboard`。解除条件：

1. 铸造器转发键表加 `"dashboard"`（fleet-packs 仓，越界需调度岗批）；
2. `template.json` 增 `dashboard` 段（内容取本目录 `manifest.fragment.json` 的 `dashboard`）；
3. `python3 tooling/cast_fleet_template.py tide/tide-coding-fleet` 重铸 + `--check` 绿。

在此之前，本目录的夹具就是该段的唯一样本，`pack.test.mjs` 已证明它能过 pack 校验并被托管。
