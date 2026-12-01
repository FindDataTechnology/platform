# Tasks

## 1. 页面三态

- [ ] 1.1 `DocumentsPage`：加载/空/错 → StatesKit（列表同形）
- [ ] 1.2 `MemoryPage`：同上
- [ ] 1.3 `DomainsPage` / `DomainDetailPage`：最小同形 Skeleton + 空/错态

## 2. 懒载留白

- [ ] 2.1 `FleetsPage` 两处 `Suspense fallback={null}` → 同形 Skeleton（列表/抽屉）

## 3. 验证

- [ ] 3.1 `tsc`/`biome` 通过；受影响单文件红绿
- [ ] 3.2 ego 真机：各面加载时同形骨架、空态有出路、错误可重试；无 fallback={null}
