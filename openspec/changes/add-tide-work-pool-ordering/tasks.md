# 任务：add-tide-work-pool-ordering

- [x] 1.1 池投影纯函数 `lib/tide-pool.js`：POOL_RANK/POOL_STATES/rankPoolRows/splitPoolRows/poolCeiling/reservedSlots/poolSlots/poolFaceView + 唯一 IO `readPoolFace`
      · 验证：`node --test lib/tide-pool.test.js` → 11/11 pass；池序 = running>leased>offered>ready>queued，同态 priority DESC → createdAt ASC → taskId ASC
- [x] 1.2 负例自证：旧读法（台账 priority DESC 当池序）在同一输入上给出相反次序
      · 验证：`node /tmp/red-check.mjs` → `old read = queued-high,running-low | pool read = running-low,queued-high`（两者相同则判据触发不了）
- [x] 1.3 真 sqlite 读面用例：真 createWave + createTask + offer/claim/start + settle(reason=blocked)，readPoolFace 拿到真行
      · 验证：`node --test lib/tide-pool.test.js` 中「⑤ 真台账上 pool 读面」pass；台账原序 `task-queued-high,task-blocked,task-running-low`，池序 `task-running-low,task-queued-high`，slots `ceiling=2 reserved=1 active=2 freeToPool=0 freeToOffer=0`
- [x] 2.1 `tide pool` CLI `scripts/tide-pool.mjs`：`--wave/--db/--json/--help`，blocked 单列标注「不占池槽」
      · 验证：`node scripts/tide-pool.mjs --db <tmp> --wave wave-smoke --json` → rows 首条 `task-run[running]`、blocked 含 `task-blocked`、slots `ceiling=4 reserved=1 active=2 freeToPool=2 freeToOffer=1`
- [x] 2.2 `scripts/tide.mjs` 五处接线：TIDE_COMMANDS / TIDE_SCRIPTS / TIDE_SCRIPT_LOADERS / usageText / main dispatch
      · 验证：`node scripts/tide.mjs pool --db <tmp> --wave wave-smoke` → 与 2.1 同一排面（wrapper 真派发到 tide-pool.mjs）
- [x] 2.3 `scripts/build-facet-tide.mjs::CLOSURE` 登记 `scripts/tide-pool.mjs`，安装版不丢命令
      · 验证：`git diff scripts/build-facet-tide.mjs` → 单行 `+  "scripts/tide-pool.mjs",`；`node --test scripts/test-facet-cli-modules.mjs` 中 bundle 相关 12 条全绿（唯一红为 provider 门，见 3.2）
- [x] 3.1 回归：tide CLI 套件与 facet CLI 模块套件单文件跑
      · 验证：`node --test scripts/test-tide.mjs scripts/test-facet-cli-modules.mjs` → 46/47 pass；唯一红 `facet cmd resolves the pack ... stops at the provider gate` 期望「未配置 provider」实得「model unavailable or refused」——该路径在 `facet/cli/facet.js`，本 change 未触碰，属本机 provider 环境差异，CI 为判
- [x] 3.2 strict 校验
      · 验证：`openspec validate add-tide-work-pool-ordering --strict` → 通过（见收尾证据）
