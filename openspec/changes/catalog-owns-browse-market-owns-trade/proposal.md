# Proposal

## Why

素材目录（`#/catalog`）与智能体市场（`#/packs`）**都列出同一批 141 个 pack**，但两者能做的事深度不同，
而访客看到的只是"两个都叫智能体的列表"：

```
  #/catalog 的「智能体」页签            #/packs 智能体市场
  --------------------------------    --------------------------------
  列表 + 搜索                          826 行 PackMarketView
  卡片（标题/描述/角标）                · 详情弹窗：完整 manifest、每个技能正文、
  「查看 →」跳到 #/packs                  版本历史、关系态、已装版本对比
                                        · 订阅（写）
                                        · 安装（按宿主形态）
```

**这不是重复，是同一物种的两个深度**——但没有任何东西说清它们的分工，于是：

- 从目录页点一个 pack，被**甩到另一个页面**，丢失了刚才的浏览位置；
- 想"先看看这个包里有什么"的人，必须先跳转才能看到详情；
- 两个入口都叫「智能体」，却不知道哪个是"看看"、哪个是"装"。

## What Changes

- **目录页接管"只读详情"**：`#/catalog` 的 pack 卡片点开 `PackDetailDialog`
  （`installSurface={false}`），就地看 manifest、技能正文、版本历史——**不离开目录页**。
  这复用的是同一份组件（它已经为 facet 这类宿主设计过 `installSurface` / `onRequireLogin` 开关），
  不是第二套实现。
- **市场保留全部交易**：`#/packs` 的订阅、安装、已装版本对比、部署绑定一律不动。
  目录页的详情弹窗在结尾给一个「在智能体市场订阅 →」的出口。
- **命名收敛**：目录页的 pack 栏目标签用 **「功能集」**（`pack` 物种的正式名，与
  `entryPlaza.materials.species.pack.title` 一致），**不再叫「智能体」**——那个词留给
  智能体市场（交易面）与万星分身（运行面）。一个词指一件事。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `facet-platform`: 新增「浏览与交易分属两个视图」的要求——目录页负责找与看（只读），
  智能体市场负责订阅与安装（写）。同时把 pack 的两处命名收敛：「功能集」指目录页里的物种，
  「智能体市场」指交易面，两者不共用「智能体」二字。

## Impact

- **前端**：`CatalogView.tsx`（pack 卡片接 `PackDetailDialog`）、五语的
  `catalog.species.pack` 标签改为「功能集」。
- **复用**：`web/src/components/packs/PackDetailDialog.tsx` 已在 facet 可用
  （`PackMarketView` 就是它的宿主），**不新建组件**。
- **不受影响**：`#/packs` 的全部交易流程、`PackMarketView`、订阅/安装/部署绑定、
  其余五个物种的目录行为。
- **风险**：详情弹窗会在 facet 上发 `/api/packs/{id}` 读请求——这是既有的匿名可读面
  （`anonymousRead: true`），不引入新权限。若某 pack 详情读失败，弹窗显示错误，不影响列表。
