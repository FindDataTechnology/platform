# 蓝图自主产出的载体决策（用户 12-12 17:20 修正，协调岗事实输入）

## 决策：扩展 proposer，不新开编制位

用户拍板「提案岗本来就该有做蓝图的功能」。事实：proposer 的 persona ⑤ 已写
蓝图修订纪律、tide-product-blueprint 技能已挂、blueprint-author 读叶已挂。
缺的是**通道落地**，不是岗位。

## 需要落的三件事

1. **规格修订**：`product-blueprints/README.md` 的写门从「人确认是唯一写门」
   改为「proposer 直写 + b7 审质量」（用户已把审权交 b7）。并进本 change。
2. **提案箱语义落地**：S-story-proposal-inbox 的语义变为「proposer 已写、b7 未审」
   的中间态（建议新增 status: proposed；实施时定，不引入新状态亦可——以 b7 审过
   的 PR/commit 为界）。
3. **产物面**：proposer probe 的 file-whitelist 需覆盖 `product-blueprints/*.yaml`。

## 载体与边界

- 蓝图工作走 change：`add-domain-blueprints-<line>`，tasks.yaml 每领域一卡。
- 新建领域蓝图 = 批量低风险；**既有 story 的删/改必须单独 change + b7 审**
  （本 change 的管辖范围）。
- 首批试点 2 份（serious-text / investment-research），b7 审过后放量到 11 领域。
- 质量判据六条（b7 验收口径）：strict 必过 / so_that+三段式 acceptance /
  uses.domains 只引真实 id / out_of_scope 诚实非空 / 现状断言带出处 /
  先审计既有 5 份再补新。
- 11 个零蓝图领域：serious-text、data-ontology、serious-social、bench、
  investment-research、securities-trading、gov-politics、marketing、education、
  video-creation、wanxing、erp、ecommerce（按 line：lex 4 / wire 4 / constellation 2 / erp 2）。
- 交互通道：b7 用 `tide ask <taskId>` 与产出方持续对话（F35 已修，跨进程续跑成立）。
