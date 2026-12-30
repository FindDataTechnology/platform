# 运行态 Tide 看板挂载验证证据根与发布校验

> 适用范围：Tide 验证体系后续迭代（`product-blueprints/tide-verification.yaml` 故事 `us-tide-verification-live-board` A1–A4）。
> 目标：让「仓库里的验证迭代」和「用户实际打开的看板」之间不再有一道手工拷贝或空列表的鸿沟。

## 1. 运行态看板如何挂载证据根

- Facet 进程读取环境变量 `FACET_EVIDENCE_DIR`（未设置时默认 `~/.facet/evidence`），把该目录下的 `tide-verification-<iterationId>/bundle.json` 作为看板证据源。
- 看板接口：
  - `GET /api/tide/evidence-bundles`：列出客户可见的验证证据包，返回 `ok/count/skipped/bundles[]`；列表项包含 `bundleId / verdict / customerVisible / scenarioCount / artifactCount / highlights` 等。
  - `GET /api/tide/evidence-bundle?path=<相对证据根的 bundle.json 路径>`：返回原始 `bundle` 与脱敏后的 `customerView`。
  - `GET /api/tide/evidence?path=<相对证据根附件路径>`：返回客户附件字节（截图/录屏）。
- `skipped` 必须为 0；任一非法/不安全/不可见 bundle 都被跳过且不在列表泄露原因。发布校验会显式拒绝 `skipped>0`，避免「看板看起来有东西但漏了本次迭代」。

## 2. 客户视图规则（A1）

- 当一次迭代 `verdict=pass` 且存在 `status=pass && customerVisible!==false` 的绑定时，`customerView.visible=true`，`customerView.scenarios` 覆盖全部这类绑定场景，不再要求每个场景都带截图/录屏。
- 每个场景保留 `result / evidenceMode / note / expected / actual / testSelectors`；`testSelectors` 形如 `node:<file>[#title|#~titleIncludes]`、`playwright:<file>`、`visual:<file>`，只描述测试选择器，不暴露内部日志/TAP。
- 客户附件只包含 `visibility=customer` 且 `kind` 仅允许 `screenshot` 或 `video` 的产物；无视觉场景在客户视图中 `artifacts: []`。
- 看板列表项的 `scenarioCount/artifactCount` 与 `customerView` 的场景/客户附件数量一致。

## 3. 发布与校验命令（A2）

在仓库工作区中执行：

```bash
# 发布（默认发布完立即校验）
node scripts/tide-verification-live-board.mjs publish \
  --iteration ci-52673391903 \
  --evidence-root /Users/chengsishi/.facet/evidence \
  --base-url http://127.0.0.1:3155 \
  --json

# 只校验已发布副本与运行中服务
node scripts/tide-verification-live-board.mjs verify \
  --iteration ci-52673391903 \
  --evidence-root /Users/chengsishi/.facet/evidence \
  --base-url http://127.0.0.1:3155 \
  --json
```

可用参数：`--iteration <id>`（相对于 `verification/iterations/`）或 `--iteration-dir <dir>`；`--workspace <dir>` 默认当前目录；`--evidence-root` 默认 `FACET_EVIDENCE_DIR` 或 `~/.facet/evidence`；`--base-url` 默认 `FACET_BASE_URL` 或 `http://127.0.0.1:3155`；`--no-verify` 只发布不校验；`--timeout-ms`；`--json`；`-h/--help`。

### publish 行为

1. 解析迭代目录并调用 `verifyIterationDir`（verdict 必须 pass、bundle 结构/哈希/来源收据/customerView 均通过）。
2. 校验 `customerView` 场景集合与 `iteration.bindings` 中通过且非隐藏绑定的 id 集合完全一致，缺失/多余均拒绝（`CUSTOMER_VIEW_INCOMPLETE`）。
3. 校验客户视图每个场景 `result=pass`，且每个客户附件 `kind` 仅 `screenshot|video`。
4. 计算源目录文件 `sha256/bytes` 清单；复制到同目录临时目录 `.tide-verification-<id>.tmp-*`，校验暂存副本与源一致后原子替换目标目录；已有目标先改名备份，失败回滚，成功后清理备份。
5. 再次确认源迭代目录哈希前后未变化，并返回 `digest / sourceUnchanged / replaced / idempotent`。重复发布同一内容得到相同 `digest`。

### verify 行为

1. 检查目标目录存在且完整清单（sha256/bytes）与源迭代一致。
2. `GET /api/tide/evidence-bundles`：要求 HTTP 200、`ok=true`、`skipped=0`、列表包含目标 bundle，且 `verdict=pass / customerVisible=true / scenarioCount=绑定场景数 / artifactCount=客户附件数`。
3. `GET /api/tide/evidence-bundle?path=<相对路径>`：要求 HTTP 200，`customerView` 场景 id 集合与迭代绑定完全一致且无多余，场景全 pass，附件仅 screenshot/video，`bundle` 计数与客户视图一致。
4. 取首个客户可见附件 URL（相对路径按 `baseUrl` 解析），要求 HTTP 200、`content-type` 为 `image/*` 或 `video/*`、响应字节数 > 0 且与清单 `bytes` 一致。
5. 任一步失败：进程非零退出，stdout 输出 `{ok:false,error:{code,message,details?}}`，stderr 同步输出原因。

### 常见失败码

- `ITERATION_NOT_FOUND`、`ITERATION_REQUIRED`：找不到迭代或参数缺失。
- `CUSTOMER_VIEW_INCOMPLETE`：客户视图未覆盖全部绑定场景或含多余场景。
- `PUBLISHED_DIR_MISSING`、`PUBLISHED_COPY_MISMATCH`：发布目录缺失或副本哈希/字节不一致。
- `LIST_SKIPPED_NONZERO`、`BUNDLE_NOT_LISTED`、`LIST_ITEM_INVALID`：列表有跳过项、缺目标 bundle 或列表项字段不符。
- `BUNDLE_DETAIL_INVALID`、`BUNDLE_DETAIL_SCENARIO_SET`：详情结构/场景集合与预期不符。
- `MEDIA_HTTP_ERROR`、`MEDIA_CONTENT_TYPE_INVALID`、`MEDIA_BYTES_MISMATCH`：附件不可读、类型错误或字节数不符。

## 4. 本机 3155 服务与证据根

- 本机 launchd 服务 `cloud.finddata.facet-broker` 运行 `~/.facet/runtime/bin/facet-service.mjs facet/index.js`，由 `~/.facet/runtime/current` 指向的 release 提供代码；plist 环境变量已设置 `PORT=3155`、`FACET_EVIDENCE_DIR=/Users/chengsishi/.facet/evidence`、`PLATFORM_DATA_DIR=/Users/chengsishi/finddata/paas-tide-local-wt`。
- 需要临时用某个工作树代码验证 3155 时：先 `launchctl bootout gui/$(id -u)/cloud.finddata.facet-broker`，确认端口释放后以同一环境变量启动工作树的 `facet/index.js`（日志写到 `/tmp`），采样/校验结束后停止临时进程并 `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/cloud.finddata.facet-broker.plist` 恢复。
- 正式发布到远端并落 main 后，runtime sync/activate 会切换 release，3155 服务随 launchd 重启自动使用新代码。

## 5. 测试与证据记录

- `facet/tide-live-board.test.mjs`：仅非视觉场景客户视图零附件；publish 幂等/原子替换/源哈希不变；CLI 对进程内 Express 服务发布校验成功与失败路径；媒体类型错误拒绝。
- `lib/tide-verification.test.mjs`、`facet/tide-verification-route.test.mjs`：全场景客户视图、`testSelectors` 脱敏、无视觉场景零附件、列表/详情计数一致。
- `lib/verify-evidence-bundle.test.mjs`、`facet/verify-evidence-bundle-route.test.mjs`：证据包校验、客户投影安全扫描、路径穿越与非 customer 附件过滤保持全绿。
- 真实本机采样见 [`docs/tide/iterations/tide-verification-live-board-20261230/README.md`](iterations/tide-verification-live-board-20261230/README.md)。