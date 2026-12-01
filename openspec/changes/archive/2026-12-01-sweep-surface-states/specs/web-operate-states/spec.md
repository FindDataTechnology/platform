## ADDED Requirements

### Requirement: 取数面 SHALL 全站经 StatesKit 呈现三态

所有取数工作面在加载、无数据、出错时 SHALL 经 `StatesKit`（Skeleton/SkeletonList/EmptyState/ErrorState）呈现同形骨架、带下一步的解释性空态、可重试错误态；MUST NOT 以裸「加载中…」灰字、裸「暂无」或空白占位呈现。

#### Scenario: 加载同形

- **WHEN** 某取数面正在加载
- **THEN** 渲染与真实内容同形的 Skeleton，而非一行「加载中…」

#### Scenario: 空态给出路

- **WHEN** 某取数面数据为空
- **THEN** 呈现原因与可执行下一步，而非裸「暂无」

### Requirement: 懒载 SHALL NOT 使用 fallback={null}

懒载组件/抽屉的 `Suspense` 回退 SHALL 呈现同形 Skeleton，MUST NOT 为 `null` 造成加载期留白。

#### Scenario: 懒抽屉不留白

- **WHEN** 舰队页懒载抽屉打开且其 chunk 仍在加载
- **THEN** 呈现同形 Skeleton 占位，而非空白
