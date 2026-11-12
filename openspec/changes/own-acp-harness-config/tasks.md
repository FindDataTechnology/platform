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

- [ ] 3.1（待出片） 出片 + GitOps 滚版后，在**没有** `settings.json` 的节点上确认：pod 起来后该文件被创建（0600、只有
      model/base URL、零凭据），且 ACP 工具回合 PASS。
- [ ] 3.2（待出片） 反向验证：把 env 的 `ANTHROPIC_MODEL` 摘掉重建 ⇒ 文件不被创建（不发明）。

## 4. 记录

- [ ] 4.1 归档时把「c 台 503 的真因」链回 `2026-11-12-harden-acp-credential-channel` §11.4。
