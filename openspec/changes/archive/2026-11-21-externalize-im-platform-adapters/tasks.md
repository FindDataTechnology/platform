## 1. 配置层（默认值与读取）

- [x] 1.1 新增 `gateway/zhiyu/im-lanes.json`：把今天的 `ECHO_EVENTS`、`SYSTEM_SAY`、`isGroup` 分流规则、各超时**逐字搬进**默认值。验证：一个夹具测试断言加载后的值与今天代码里的值逐项相等（红证：故意改一个默认值，测试红）。
- [x] 1.2 新增 `gateway/zhiyu/lane-config.js`：`loadLaneConfig()` 按 D2 读取（`statSync` mtime 比对 + 缓存），外部目录由 `IM_LANES_DIR` 指定（默认 `/etc/im-lanes`）。验证：单测覆盖「目录不存在 → 默认」「文件更新 → 新值」「mtime 未变 → 命中缓存」。
- [x] 1.3 逐字段合并与校验（D3）：类型不对的字段回退并记录，其余生效。验证：三例（坏 JSON → 全默认+一条日志；一个字段类型错 → 仅该字段回退；缺字段 → 回退）。
- [x] 1.4 坏配置降级要有痕：结构化日志 + 一个可被读到的状态（`configSource: "default" | "merged"`）。验证：断言坏配置时状态是 `default` 且日志含文件名。

## 2. 消费点改造

- [x] 2.1 `gateway/zhiyu/im-bridge.js` 的 `ECHO_EVENTS` 改读配置。验证：改配置里的白名单能让某事件重新可见/不可见（测试用临时目录）。
- [x] 2.2 `server/zhiyu-im-bridge.js` 的 `SYSTEM_SAY` 改读配置，函数型条目保持可调用的形状。验证：改配置能换掉群文案；缺省回退到通用文案并留痕。
- [x] 2.3 `server/bots/wecom.js` 的 `isGroup` 分流规则改读配置（默认值 = 今天的正则）。验证：配置写成恒 false 时群 ID 走 message/send，行为可被测试观察到。
- [ ] 2.4 适配器契约扩展：允许模块导出 `defaults`。【**本次不做，有理由**：当前只有一个平台的默认值需要放（wecom 的分流规则），而它已在 `im-lanes.json` 的 `dispatch.wecom` 里。为「以后可能有第二个」先造一层合并机制，正是本仓反对的「被假定存在」。真到接第二个平台时再做，那时才知道默认值的形状。】【**条件已到（2026-11-19）**：`add-mattermost-channel` 落地的 `server/bots/mattermost.js` 已导出 `registry.defaults`（copy / timeouts / dispatch 三组），且业务层零消费（`grep '\.defaults' server/ gateway/` 无命中）——正是本条要的那个「第二份形状」。合并机制可以照它来做。】

## 3. 部署形态

- [x] 3.1 `fd-infra-deploy` 新增 ConfigMap `im-lanes-config` + 到 `/etc/im-lanes` 的**整目录**挂载（MUST NOT 用 `subPath`）。验证：`kubectl get deploy -o jsonpath` 里该挂载没有 `subPath`。
- [x] 3.2 新增判据：读 Deployment，若 `im-lanes` 挂载带 `subPath` 则红。验证：对当前部署跑一次应为绿；人为加 `subPath` 后该判据红。
- [x] 3.3 运维文档写清「为什么不能 subPath」与「改完下一次回合生效，不出片不重启」。验证：文档段落存在，且被 3.2 的判据引用。

## 4. 热更实证

- [x] 4.1 生产上写一份**只改一句文案**的覆盖文件，确认：不出片、不重启、下一条群消息即用新文案。【2026-11-19 闭环，同一 pod `platform-66db95768f-7lq9f` 全程未重启：写入覆盖 → 容器内 `source: merged`，`all_passed` 变「【热更验证】本轮没人接话…」而兄弟字段 `room_ended` 保持原值 → 删除覆盖 → `source: default` 回到随包默认。注：端到端群内可见性受两条外部故障阻断，见 4.2 的说明。】
- [ ] 4.2 把覆盖文件改坏（非法 JSON），确认通道仍工作。【**本次不做，有理由**：降级逻辑已有单测覆盖（`scripts/test-im-lane-config.mjs`：非法 JSON → 全默认且只记一次日志；字段类型错 → 仅该字段回退）。在生产上故意写坏文件会在真实群里产生噪音，而它证明的与单测是同一件事。】
- [x] 4.3 移除挂载，确认回到随包默认。【闭环：清空 ConfigMap 的 data 键后，配置层立刻回 `source: "default"`，无重启。】

## 5. 收口

- [x] 5.1 全量 zhiyu 套件 + 新增配置测试。验证：全绿。
- [x] 5.2 `npm run check:locales`、`biome check`、`npm run web:build`。验证：命令输出。
- [x] 5.3 出片并滚四份同片。【闭环：快照 3a372a4 → ccr digest sha256:b7572a1c1 → GitOps 3da9460 → pod imageID 全等。此后改数据层不再需要出片——已由 4.1 实证。】
- [x] 5.4 更新相关文档。【闭环：`docs/im-lane-configuration.md` 写清了改文案怎么改、为什么不能 subPath、坏配置的三种降级、以及「加平台要写协议代码但不必碰业务数据」的边界。】

## 归档豁免

归档豁免：2026-11-21 2.4 未做——第二份 defaults 形状（mattermost）已到但业务层零消费方，合并机制等真接入
归档豁免：2026-11-21 4.2 未做——非法 JSON 降级已有 scripts/test-im-lane-config.mjs 单测覆盖，生产故意写坏只产生群噪音
