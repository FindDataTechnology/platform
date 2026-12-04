# Proposal

## Why

`supply-studio` spec（`openspec/specs/supply-studio/spec.md:174-178`）明写：「装进工作台试用」SHALL 把当前草稿或已发布版本带到运行域（壹座）**完成安装并开启一次对话**，试用与否以「已试用 vN」呈现。跨域这条链今天没做到：

- Studio 侧确实发出带意图的深链：`web/src/lib/trialHandoff.ts:37` 拼 `/packs?deployCastPack=<id>&trial=1`；铸造部署深链还带版本 `web/src/pages/AgentStudioPage.tsx:654` 的 `&v=<castPackVersion>`。
- 运行域只消费 `deployCastPack`：`web/src/App.tsx:386-389` 登录后把 query 透传到 `/agents`，`web/src/pages/AgentMarketPage.tsx:109` 只读 `deployCastPack`，`:212` 传给 `PackMarketView` 的 `initialDetailId`；`PackMarketView.tsx:177-181` 随即打开详情页。`AgentPackDetailPage` 只取 `useParams().packId`，不读 searchParams。
- 全 `web/src` **没有任何 `trial` 参数消费者**，也**没有 `v` 消费者**：跨域「试用」只落到详情页，既不自动安装、也不开对话；`v` 被丢，详情页展示最新版而非铸造那一版。

后果：创作者主线「铸造→试用」在跨域形态少了最后一步，spec 承诺的「已试用 vN」状态永不产生；域内（`PackDraftsView` subscribe→install→onOpenChat）能自动试用，跨域不能，两条路行为不一致。

## What Changes

- 运行域消费 `trial` 与 `v`：详情宿主（`AgentPackDetailPage` / `AgentMarketPage`）读取 `trial=1` 与 `v`，把版本一并带到详情与安装路径（`installPack(packId, version)` 已支持指定版本）。
- 跨域试用走与域内同款承接：订阅→安装指定版本→打开对话，并在成功后记录/呈现「已试用 vN」（按 spec：不影响发布闸判据、不渲染质量结论）。
- 若确实无法自动完成（如未登录、交易未开放），SHALL 诚实降级为说明文案，而不是静默停在详情页假装已试用。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现既有 `supply-studio` 的「装进工作台试用」需求，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `web/src/pages/AgentMarketPage.tsx`、`web/src/pages/AgentPackDetailPage.tsx`、`web/src/components/packs/PackMarketView.tsx`、`web/src/components/packs/PackDetailPage.tsx`（版本承接）。
- 复用 `web/src/lib/trialHandoff.ts` 与域内 `PackDraftsView` 的 subscribe→install→openChat 路径。
- 影响人群：从谦面 Studio 铸造后点「试用」的创作者。

**Non-goals**：不在供给域执行包内技能/工具；不把「已试用」当质量结论；不改发布闸。
