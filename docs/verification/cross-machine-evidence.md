# 跨机器验收证据：macOS 与 Windows 双机一致

目的：证明这套校验件不依赖某一台机器或某个 POSIX 环境，换机器结果不变。

## 机器与版本（实测）

| 机器 | 系统 | Node | 结果 |
|---|---|---|---|
| Bruce's Mac | darwin（macOS） | v26.13.0 | acceptance passed **14 / failed 0** |
| Windows admin（100.64.0.10） | win32（Windows 11，OpenSSH_for_Windows_10.4） | v24.15.0 | acceptance passed **14 / failed 0** |

Windows 侧 C: 余量 7.7 GiB；Mac 侧根盘余量 6.6 GiB，所以没有在 Windows 上克隆全仓（148 个 worktree 会很重），改用 60 KB 的件包外送。

## 做法：件包外送，不 clone 全仓

```bash
# 1. 只打包判定所需子集（lib / scripts / samples / openspec change / 蓝图 / 文档）
tar -czf /tmp/vs-bundle.tar.gz -C /tmp vs-bundle        # 60 KB，70 个文件
scp /tmp/vs-bundle.tar.gz win:C:/Users/chengsi/vs-bundle.tar.gz

# 2. 在 Windows 解包并复跑 14 条验收命令
ssh win 'Set-Location C:\Users\chengsi; tar -xzf vs-bundle.tar.gz; node vs-bundle\run-acceptance.mjs'
# → acceptance passed 14 failed 0 (platform win32, node v24.15.0)
```

`run-acceptance.mjs` 把 7 个 change × 2 场景的命令写死，逐条 `spawnSync` 并校验输出以 `pass ` 开头；不读 YAML，避免在目标机上引入解析依赖。

## 两个真实的坑

1. **工作目录**：`node vs-bundle\run-acceptance.mjs` 在 `C:\Users\chengsi` 下执行时，子进程仍以该目录为 cwd，探针里的 `scripts/...` 全部 MODULE_NOT_FOUND，第一次跑出 0/14。修法：runner 启动即 `process.chdir(包根)`，与调用者所处目录解耦。
2. **远程 shell 不是 cmd**：Windows OpenSSH 默认落到 PowerShell，`&&` 不是合法分隔符。远程命令要写成 `Set-Location ...; ...; ...`。

## 领域扫描 CLI 也在 Windows 跑通

```
node scripts\verification-scan.mjs --spec game-spec.json
领域：game-rule-and-replay  等级：L1  结论：ready
Q1 可执行校验器：local（executable=true） Q3 单次成本：3 min  Q4 目标可测：true
```

YAML 输入依赖 `yaml` 包；目标机没有该依赖时用 JSON 输入，走同一条判定路径。

## 复跑前提

- 目标机需要 Node ≥ 20（用到的都是标准库 + ESM）；
- 件包自带 `package.json`（`"type": "module"`），没有它 `.js` 会被当 CJS 解析而报错；
- 断言只看「是否以 `pass ` 开头且退出 0」，不看文字顺序，双语输出不影响判定。
