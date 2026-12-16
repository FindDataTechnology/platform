# satellite-repo-dispatch — Tasks

## 1. 发现

- [ ] 1.1 `lib/satellite-roots.js`：sy 根解析（缺省白名单 + 存在性过滤）。
  > 判据：白名单里的有效仓被列出；不存在/非 git 的根被具名跳过；格式错误不崩（负例）。

- [ ] 1.2 drive 发现循环并入卫星仓 inventory；同名冲突 paas-tide 优先。
  > 判据：卫星仓 tasks.yaml change 出现在候选并带 repo；同名并存时只派 paas-tide 那个且卫星仓那个有具名 skip。

## 2. 派发

- [ ] 2.1 lane worktree 与 spawn 参数按 change 所属仓代入。
  > 判据：卫星仓 change 的 lane cwd=<卫星仓>-drive-*-wt、台账 repo=卫星仓；卡判据文件按卫星仓仓内路径判定。

## 3. 验收

- [ ] 3.1 端到端：真卫星仓（fd-knowledge）一条 change 由泵派发→交付→gate。
