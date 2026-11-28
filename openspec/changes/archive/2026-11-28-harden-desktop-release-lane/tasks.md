# Tasks

## 1. 发布道公开可达

- [x] 1.1 `scripts/release-sync.mjs` 增加 lane 落地：把当前版本产物与 `latest*.yml` 写到 dl 域 lane 路径，并写 `channel.json`；以 `--dry-run` 连打两份清单，再 `curl -I` 验证 `https://platform.finddatatech.cloud/dl/platform/lane/` 下的元数据与 `channel.json` 可匿名读且版本一致
- [x] 1.2 `electron/updater-core.js` 默认通道改为公开 HTTPS 地址，旧 tailnet 地址保留为内部兜底常量；`node --test scripts/test-desktop-update.mjs` 覆盖默认值与 settings 覆盖优先级

## 2. 发布门

- [x] 2.1 `.github/workflows/release.yml` 的 tag 发布班加发布门（`scripts/check-release-gate.mjs`）：预发布标记即硬失败、版本须严格高于发布道（读不到则告警放行）；本地以 `v9.9.9-test` 跑出 exit 1、正式版本 exit 0，并确认 workflow YAML 解析后该步位于发布班首位
- [x] 2.2 `scripts/release-sync.mjs` 拒绝把预发布版本写入 lane 与官网快照（`assertFormalVersion`）；`v9.9.9-test` 实跑 exit 1、`v1.3.27` 实跑 exit 0，单测覆盖两种输入

## 3. 架构选择与签名事实

- [x] 3.1 `electron/updater-core.js` 的下载/升级目标按运行架构匹配 `-arm64`/`-x64` 产物；单测覆盖 arm64、x64、无匹配三种输入
- [x] 3.2 发布班写出产物内 `build-flags.json`（signed/notarized），主进程从 `process.resourcesPath` 读取并替代 `process.env.DESKTOP_SIGNED`；单测覆盖「声明已签名但校验失败 → 降级」路径，并确认打包产物中存在该文件

## 4. 差量升级与三向对账

- [x] 4.1 `scripts/gen-desktop-latest-yml.mjs` 对存在 `.blockmap` 的产物写入 `blockMapSize`，并把 blockmap 一并放入 lane；对一份样例 `dist/` 运行后断 yml 字段与文件存在
- [x] 4.2 `scripts/desktop-lane-check.sh` 改为三向（lane / relay / `channel.json`）对账；构造三边不一致的假数据断言非零退出，三边一致断言退出 0

## 5. 集成与清场

- [x] 5.1 清场：lane 不再广播预发布。实测结果：tailnet 兜底道由 `1.3.29-test` 收敛到最后一个正式产物
  `1.3.28`（按产物哈希重生成 `latest*.yml`，删除三个 `-test` 对象）；`desktop-lane-sync.sh` 增加
  「拒绝分发预发布」与「拒绝降级」两道闸，防 cron 把测试版推回来；`desktop-lane-check.sh` 实跑
  `LANE-CHECK OK public=1.3.27 channel=1.3.27 tailnet=1.3.28 (fallback ahead)`。
  **补充（当日完成）**：公共 lane 由 `release-sync --lane-from-dl v1.3.28` 落到该正式版本，
  三件套（exe + arm64/x64 dmg）全部 200 且 HEAD 尺寸与 yml 一致；`channel.json` 同步到
  1.3.28；`desktop-lane-check.sh` 实跑 `LANE-CHECK OK public=1.3.28 channel=1.3.28 tailnet=1.3.28`。
  **仍未做**：切新 tag 走一遍发布班（含 Linux 腿）的端到端——需要一次真实发布。
- [x] 5.2 更新 `RELEASE_CHECKLIST.md`：lane 回滚步骤、发布门行为、三向对账的巡检查法
