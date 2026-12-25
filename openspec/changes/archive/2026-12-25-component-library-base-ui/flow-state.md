# flow state for component-library-base-ui

step1_clarify: done
step2_explore: done
step3_blueprint: done
step4_propose: done
step5_dispatch: done
step6_accept: done
step7_archive: done

# 人拍板记录（写具体结论，不写「已确认」）
decision1_clarify: 2026-12-19 用户拍板三条边界：①路线=用 Base UI/shadcn 体系重建（不复用现有零依赖手写实现）；②范围=全系统清单逐仓推进（所有内部 React/Astro 系统按仓迁移，不只做 1 个试点）；③包边界=facet-components + chat-kit 双包共享 token（不合并成单包、不改 chat-kit 对话契约）。
decision3_blueprint: 2026-12-19 用户拍板「定稿，落盘并跑机检」：product-blueprints/facet-components.yaml 定稿（schema product-blueprint/v1，version 1，8 条 story：us-fc-shared-tokens / us-fc-publish-npm / us-fc-base-ui-primitives / us-fc-registry-cli / us-fc-adoption-inventory / us-fc-migration-path / us-fc-agent-contract-sync / us-fc-visual-a11y-gate；out_of_scope=非 React 栈与整站改版）；落盘后 `node scripts/check-product-blueprint.mjs --strict product-blueprints/facet-components.yaml` → OK — 8 story(ies), version 1，strict 通过；补 links.changes=[component-library-base-ui] 与 19 个原语计数修正。
decision4_scope: 2026-12-19 用户拍板「按提案全进（18 卡）」：1.1/1.2 共享 token → 2.1/2.2 Base UI 原语 → 3.1/3.2/3.3 发版 1.1.0+拆源码桥 → 4.1/4.2/4.3 registry/preset/agent 发现 → 5.1/5.2 全系统清单+旧原语冻结 → 6.1/6.2 迁移映射+ResourcesPage 迁移 → 7.1 契约版本同步 → 8.1 Playwright 视觉门 → 9.1/9.2 review/verify 全部进本 change；其余 20 个 React/Astro 系统逐仓另立 change；并拍板「现在进入第 5 步，先跑 tide dispatch --dry-run 看计划」。
decision6_merge: 2026-12-25 收口：代码已由提交 09667cec2e（6.2）与 783e517da2（review/verify）落 gitee/main，公开快照 CI run 51792786953 success（17/17）；tide-closeout 归档为 2026-12-25-component-library-base-ui（归档提交 f1dbf494d2），PG changes.phase=archived、landed_sha=09667cec2e1e05ed4a34134b3b20ee085878d026；任务卡 18/18 done，merge 卡由 closeout 关闭，历史 cancelled 根卡/旧 review/verify 卡保留。
# 第 5 步进展
step5_dry_run: 2026-12-19 在 ~/finddata/paas-tide-clb-wt（branch tide/component-library-base-ui，基线提交 fb85b5883）跑 `tide dispatch --changes component-library-base-ui --repo <wt> --cwd <wt> --fleet pull-pool-component-library-base-ui --dry-run` → exit 0：19 张卡（16 implement + 9.1 review + 9.2 verify + 1 merge 占位卡 tide-steward，needs=全部 18 张）；1 条 env-gated（3.2 npm publish）；26 条 warn（acceptance.yaml 未声明场景，不阻塞）。待用户确认后真派。
