---
stories:
  - us-fm-anonymous-browse
  - us-fm-install-from-listing
---

# Proposal: facet-market-story-evidence-batch2

## Stories

- us-fm-anonymous-browse
- us-fm-install-from-listing

## Why

蓝图 `facet-market` 还有 2 条 ready 故事零挂接（「没有关联 change——故事还没有落地载体」）：
- `us-fm-anonymous-browse`：免登看全在架 pack（domains.json facet 域免登、匿名路由可达、private/unlisted 不出现在浏览面）。
- `us-fm-install-from-listing`：`facet install <packRef> --target <harness>` 真落地技能/指令并写 `installed.json` 记录，安装输出指明下一步去处。

实现已存在（`facet/marketplace-json.js`、`facet/cli/facet.js`、`facet/web/src/App.tsx` + `web/src/components/packs/PackDetailPage.tsx`），缺的是可判探针与变更载体。

## What Changes

1. `scripts/test-facet-market-stories.mjs`：补 4 条真实锚探针（真 express 路由匿名请求 / 真 `loadListedPacks` 准入 / 真 CLI 对 stub market 安装 / 安装输出与 web NextStepsFooter 锚点）。
2. `openspec/changes/facet-market-story-evidence-batch2/acceptance.yaml`：4 条 dotted 声明。
3. `product-blueprints/facet-market.yaml`：2 条故事的 `links.changes` 挂本 change。

## 判据

- 4 条探针逐一 `pass <story>.<scenario>: …`；
- `node scripts/check-story-acceptance-decl.mjs facet-market-story-evidence-batch2` 通过；
- `openspec validate facet-market-story-evidence-batch2 --strict` 通过。