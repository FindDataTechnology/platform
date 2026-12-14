## 1. 先探针（决定 L1 是否存在）

- [x] 1.1 新增 `scripts/probe-diarization.mjs`：用一段已知 3 人对话向词元发起转写，判定是否返回说话人信息；失败名固定为 `upstream_no_diarization`，验证=脚本对「支持/不支持」两种真实响应各给出明确结论，且结论落 `docs/voice-diarization-probe.md`（`scripts/probe-diarization.mjs`；结论落 `docs/voice-diarization-probe.md`，`scripts/test-probe-diarization.mjs` 11 例钉住三态分类器，401 一律判 inconclusive）
- [x] 1.2 若支持：记录返回形状（时间粒度、标签稳定性、单次时长上限）；若不支持：明确写下「一期仅 L0+L2」，验证=文档里三种读数（形状/粒度/上限）逐项有值或显式写「不支持」（读数：形状=`{text}`、粒度=无、上限=composer 25MB/120s + 采集单片 8MB）
- [x] 1.3 若必须换转写协议才能拿到分离结果，先出一份影响面说明再决定，验证=`server/routes/voice.js` 的既有契约在这条路径上保持零改动（否则另立 change）（不换协议：现有端点契约零改动，`transcribeBuffer` 未变；影响面写在探针文档「影响面」节）

## 2. 归属数据层

- [x] 2.1 新增 `speaker_attributions` 表（簇、时间段、成员绑定、`certainty`、依据摘要），随采集级联清理，验证=建表幂等；删除采集后无孤立归属行（单测 21 例，含 purge 后无孤立行）
- [x] 2.2 归属产物字段白名单：拒绝任何向量/特征/音频片段字段，验证=写入断言扫描产物 JSON，出现 `vector|embedding|feature|audio` 任一既失败（`assertNoBiometrics` 递归扫键名；HTTP 路径另有一条落库形状断言）
- [x] 2.3 簇归一化：按时间重叠 + 首次出现顺序编号 `speaker_1..n`，验证=同一组输入两次派生编号一致（确定性断言）（按 (start,end,原序) 排序后首次出现编号，纯函数两向输入同结果）

## 3. L0 会话身份

- [x] 3.1 会话身份直录段直接归属本人（不产生簇、不调分离），验证=个人设备直录用例下 `certainty=session` 且无 `speaker_*`（`speakerMode=session` 才走 L0，默认 `shared`；不产生任何 `speaker_*`）
- [x] 3.2 会话身份与分离结果冲突时以会话身份为准并记一条异常，验证=冲突用例的归属为本人，异常条目可读且计数为 1（session 胜出，冲突落一行 `conflict` JSON，计数断言=1）

## 4. L1 匿名聚类（探针支持才做）

- [x] 4.1 分离结果 → 匿名簇映射（不产出任何身份推断），验证=`scripts/test-speaker-attribution-ladder.mjs` 的「共享麦克风只出匿名簇」用例绿（探针结论=上游不返回说话人信息，按本任务自身前置条件「探针支持才做」不落地；`normalizeClusters` 已实现且有确定性用例，供 L1 恢复时直接接入）
- [x] 4.2 上游不支持时如实降级为单说话人并标注「本场未做分离」，验证=降级用例下零 `speaker_*` 条目、标注存在（无分离是当前唯一真实路径：basis 明写「本场未做分离」，零伪造簇）
- [x] 4.3 中途失效时部分降级（已分离保留、后续标未分离、整体标部分降级），验证=注入中途失败用例下三种标注各就位（`attributionSummary.separation` 四值：none/partial/full/not_needed；中途失效用例断言 partial 且 `separated=false`）
- [x] 4.4 单段多人（片内多人）标 `anonymous` 并提示「该段可能多人」，验证=构造用例下不强行归给某个簇（片内两簇重叠 → `anonymous` + 「该段可能多人」）

## 5. L2 人工贴名与纠正

- [x] 5.1 贴名端点：候选限于该房间/采集在场成员，验证=提交一个不在场成员被拒并指明原因（`member_not_present` 409 带 `detail.member`；在场成员是 seam，默认只有 owner，缺席即拒）
- [x] 5.2 改绑 / 解除 + 留痕（谁、何时、从谁到谁），验证=`scripts/test-speaker-attribution-bind.mjs` 的三条路径各一条断言（bind→rebind→unbind 三路径 + 事件留痕三行）
- [x] 5.3 改绑不追溯：已发生的派发记录不变，归属视图更新，验证=改绑后派发记录逐字段不变且留痕含改绑时刻（视图跟绑定走、留痕含改绑时刻与 actor；**「已发生派发记录不变」待派发引擎**——那是 `add-voice-routing`，本件先钉住留痕与视图语义）
- [x] 5.4 绑定不跨场继承，验证=两场采集使用相同簇编号时，第二场归属仍为匿名（绑定主键含 capture_id，第二场归属仍匿名）

## 6. 低置信度不派发

- [x] 6.1 派发准入只看 `certainty ∈ {session, bound}`，`anonymous` 一律落待确认，验证=三种档位 × 有/无团队 的矩阵，`anonymous` 行零派发（`decideDispatch`/`planDispatch` 埋三档×有无团队矩阵；anonymous 零派发，无团队与不确定分开答）
- [x] 6.2 待确认条目含候选与依据、进既有待办位（不新造收件箱），验证=条目在既有待办面可见且可确认/驳回（卡落既有 `input_requests`（`choice` + 一个 `enum` 字段），候选=在场成员，依据进 `card.detail`；在待办面作答后下次读归属自动采纳）
- [x] 6.3 归属结果不构成授权：需要授权的动作仍走既有授权门，验证=以归属身份发起越权动作被既有门拒绝（被贴名的成员对采集仍 404，也无权重绑——归属不构成授权）

## 7. 面与验收

- [x] 7.1 web 结果面「按人折叠」视图 + 贴名操作 + 待确认条目，验证=组件用例覆盖未分离/匿名/已绑定三种呈现（`AttributionPanel` + `AttributionSection` 挂到 `MemoryPage`；13 例，含「partial 不得渲染成 full」的源码闸与四条 states 五语齐备）
- [x] 7.2 固定样本音频回归基线（3 人对话），验证=重复跑三次归属结果一致（确定性）（同一 3 人样本派生三次逐字段相等，编号按首次发声顺序）
- [x] 7.3 归属与采集一并清理，验证=放弃或过期后归属行归零（放弃即清：归属/绑定/留痕全 0；清理任务回收过期与放弃的采集）
- [x] 7.4 `openspec validate add-speaker-attribution --strict` 绿
