# Design: tide-proposer-proactive-round

## D1 为什么是常驻 change 而不是 launcher 里塞一长串命令

提案岗回合的产物是「change 目录 + 点火」，它本身就该走台账、判据、证据链——
与巡检岗（tide-dispatcher-inspection）同形。launcher 只按拍拉起
`--role proposer` 回合，产物由 role-product-probe 校验（proposer 探针已有）。

## D2 每拍取哪批缺口

drive 的 `drive.proposal_suggestions` 事件已按「未覆盖且未被在途 change 声明」筛过；
回合内再按 `gaps` 顺序取前 N=2（稳定顺序，避免每拍换批）。N 可经
`TIDE_PROPOSER_BATCH` 覆盖。

## D3 与 add-domain-blueprints-lex 的关系

那是**一次性载体**（4 卡做 3 份蓝图）；本 change 是**常设产线**。两者不冲突：
载体做完归档，产线继续按缺口信号产出。

## D4 不空烧

`gaps` 为空时 launcher 跳过本拍（与归档泵的 no-op 同形）。
