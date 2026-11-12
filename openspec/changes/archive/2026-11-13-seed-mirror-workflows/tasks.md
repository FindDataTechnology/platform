# Tasks — seed-mirror-workflows

## 1. 一条命令替代一段记忆

- [x] 1.1 `scripts/seed-mirror-workflows.mjs <dist-dir>`：把「镜像仓需要、公开快照故意排除」的工作流
      （`MIRROR_ONLY_WORKFLOWS`，当前只有 `.github/workflows/image-publish.yml`）从仓库拷进快照树；
      源缺失 → 指名路径并 exit 1；拷完复读比对，不一致也 exit 1；已逐字节相同 → 不动、报 `already seeded`（幂等）。
- [x] 1.2 `scripts/make-public-snapshot.mjs` 的完成提示补上这一步（文档与工具不许各说一套）。
- [x] 1.3 导出纯函数 `seedMirrorWorkflows({repoRoot, distDir, files})` 以便用例直接断言。

## 2. 自证

- [x] 2.1 `scripts/test-seed-mirror-workflows.mjs`：新树被拷入、二次运行零改动、源缺失 exit≠0 且指名路径、
      目标不可写时指名路径（不用真 chmod，用目录不存在模拟）。
- [x] 2.2 注入法：把 `MIRROR_ONLY_WORKFLOWS` 打空 ⇒ 「新树被拷入」必红（守卫先证明能红）。
- [x] 2.3 `node --test` 该套全绿；`npx biome check` 该文件零错。

## 3. 用真实快照跑一次

- [x] 3.1 在现有 `dist-opensource/platform` 上跑一遍 ⇒ 报 `already seeded`（我这轮手工补过那份），
      证明幂等分支在真实树上成立。
