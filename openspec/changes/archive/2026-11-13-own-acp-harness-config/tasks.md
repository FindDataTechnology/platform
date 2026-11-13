# Tasks — own-acp-harness-config

## 1. 让配置目录归代码所有

- [x] 1.1 `agent-runner/harness/acp-config-dir.js`：`sanitizeAcpConfigDir` → `ownAcpConfigDir`，一次读、一次写，
      同时做两件事——剥凭据（原策略不变）与声明模型（`ANTHROPIC_MODEL` → 顶层 `model`；`ANTHROPIC_BASE_URL` →
      `env.ANTHROPIC_BASE_URL`）。文件不存在且 env 声明了模型 ⇒ 以 0600 创建；存在且已一致 ⇒ 逐字节不动；
      环境未声明模型 ⇒ 不发明、不创建。返回回执带 `created` / `changed` / `dropped` 以便断言。
- [x] 1.2 `agent-runner/harness/registry.js` 的调用点改用新名字（仍是 `create()` 里那一处，子进程 env 合并之后）。
- [x] 1.3 既有守卫用例跟着改名，并补「创建 / 订正 / 幂等 / 不发明」四类断言；保留「不可解析不重写」
      「不碰 `$HOME`」「日志只出现键名不出现值」。

## 2. 自证

- [x] 2.1 `node --test scripts/test-acp-credential-channel.mjs` 全绿；把「声明模型」那段临时注掉 ⇒ 至少 3 条变红
      （新守卫自己要先证明能红）。
- [x] 2.2 `node scripts/test-runner-modules-load.mjs` 仍全绿（改的是被 registry 引用的模块）。

## 3. 上线（另做，本 change 不捆绑）

- [x] 3.1 出片 + GitOps 滚版后，在**没有** `settings.json` 的节点上确认：pod 起来后该文件被创建（0600、只有
      model/base URL、零凭据），且 ACP 工具回合 PASS。
- [x] 3.2 反向验证：把 env 的 `ANTHROPIC_MODEL` 摘掉重建 ⇒ 文件不被创建（不发明）。

## 4. 记录

- [x] 4.1 归档时把「c 台 503 的真因」链回 `2026-11-12-harden-acp-credential-channel` §11.4。

## 5. 上产记录（2026-11-13 02:2x–02:4x）

- 出片：公开仓免费线，快照 `d6b153cc6` → 镜像仓 main `39f368f`（tag = `sha-39f368f`）；ccr digest
  `sha256:5f6f30f52fc9b38fc8`（skopeo 实证，与 hkccr 逐字相同）。
- 节点预验（bump 前）：`import registry.js` OK、片内 `ownAcpConfigDir` 2 处、`declaredSettings` 2 处、
  旧名 `sanitizeAcpConfigDir` **0** 处。
- GitOps：从 gitee main 开独立 worktree（主树是别的会话的活线，92 落后/5 脏）改两份 runner 清单 →
  `98acec8` → Argo `Synced` → 两台 `ready 1/1`、`39f368f`、零重启。
- in-pod 实证（**创建分支**，不是幂等分支）：把 `CLAUDE_CONFIG_DIR` 指向全新临时目录跑真实回合 →
  文件由代码建出（`{"model":"deepseek-v4.1-flash","env":{"ANTHROPIC_BASE_URL":…}}`，0600，零凭据），
  工具回合回 `OWNCK-S1`（serving）/ `OWNCK-C1`（c），两台 VERDICT PASS。探针与临时目录跑完即删。
- 平台入口 `api/config` 200。
- 顺带清账：镜像仓 CI 跑的是全仓 biome，出片第一步死在 5 处**已在 main 上**的未用变量（他人文件）；
  按「谁要出片谁清账」机械修掉（`d6b153cc6`），全仓 5 errors → 0 errors。
- 事故与恢复：快照强推把镜像仓的 `image-publish.yml` 冲掉了（该仓第 3 次同类事故）——从旧 commit `c580986`
  取回并补一笔 `39f368f`，出片工作流随之恢复。**下次出片务必先确认它在不在**。

## 6. 上产后的观察：线上其实没有 ACP 席位（2026-11-13 02:5x）

「首个真实业务回合」这件事**结构上不存在**，不是我没等到：

- 两台 runner 的在服席位：serving 20 个、c 9 个（`/health` 的 agents 数组），**逐个看 path 全是 dsh 席位**
  （spider-heal / reception / intro-* / daas-analyst …），没有一个是 `harness=acp-claude-code`。
- 磁盘上倒有两份 ACP 工作区（`/data/ws/packs-…-acp-side`、`packs-…-acp-member`），是 10-14 适配器验收
  留下的**遗留探针**，不在服务列表里。c 连一份都没有——因为它的 ACP 车道从部署起就没成功跑过，
  工作区从来没被物化（正好印证 §11.4 那条「静默死」）。
- 真实业务确实在跑（`meter.jsonl`：serving 的 spider-heal 18:25Z ok、c 的 mission-planner 18:33Z ok），
  但都是 dsh 回合。

所以结论与含义：

1. 这条 ACP 车道目前是**待命能力**：凭证、权限门、配置目录都已就位且被探针逐台验证，但没有席位在用它。
2. 这轮修的 503 与轮换**没有影响任何用户可见回合**（此前也没有），它防的是「第一次有人部署 ACP 席位」那一刻。
3. 也正因为没有席位，任何「等真实回合再看」的验收都不会发生——判据只能是我构造的探针：
   走生产 registry 路径 + 必须调 Bash 工具 + 假钥反例。本 change 的 3.1/3.2 就是这么验的。
4. 观察方法留下：`/health` 的 agents 数组按 path 认席位；`meter.jsonl` 认真实回合（含 ok/tokens/durationMs）；
   ACP 席位可以从 `/data/ws/*/.claude` 是否存在反向确认它是否真的被物化过。

## 7. 已知窄缝（2026-11-13 记，**未修**，随下一片带上）

同节点所有 ACP 席位共用**一份**配置目录（线上实测 `CLAUDE_CONFIG_DIR=/data/.claude-acp`，
serving 上已有 2 个 ACP 工作区），而 `ownAcpConfigDir` 的写入是
`writeFileSync(file, …, {mode:0o600})` + `chmodSync` —— 先截断再写，**不是原子替换**。

会产生什么：两个席位同时 spawn，或一个在写、另一个孩子的 harness 正在读，读者可能拿到被截断的
JSON ⇒ 那个孩子读不到 `model` ⇒ 又回到本文档 §11.4 那个 503 形态，而日志里只有上游错误。

为什么现在没炸：线上**没有 ACP 席位**（见 §6），写入在稳态下是 no-op（内容一致就不写）。
它只在「token 换了 / 模型改了之后，同节点多个 ACP 席位同时冷启」那一瞬才有窗口——而这正是
轮换当天如果线上有 ACP 席位就会踩到的形状。

修法（很小）：写同目录临时文件 → `renameSync` 原子替换（rename 同文件系统内原子），chmod 作用在
临时文件上或 rename 后立刻 chmod。不要用 `copyFileSync` 覆盖（同样非原子）。
验收：注入法——两个并发 spawn 各读一次，断言每一份读到的都是完整 JSON（先证明能红：
把实现换回 `writeFileSync` 时该用例必须间歇性失败）。
