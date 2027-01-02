# 教程：一次前端提交怎样变成可验收的截图与录屏

> 本文由 CI 根据真实证据自动生成（2027-01-02T10:31:40Z），对应提交 `debe51b4964e019d7cb47212161fde31ed258b99`。不是手写说明；查看原始数据请读同目录 `manifest.json`。

## 1. 这次 CI 证明了什么

GitHub Actions 在提交 `debe51b4964e019d7cb47212161fde31ed258b99` 上汇总了两条真实运行 lane：

- **mobile-gates**（run 53279902690，success）：在真 Chromium 的 390×844 手机视口里，用浅色与深色分别打开 11 条路由，检查横向溢出、控件点击尺寸、首屏预算与页面是否真正加载就绪；同时跑三端路由对账门。
- **app-e2e**（run 53279902522，success）：在 Android 模拟器与 iOS 模拟器里分别跑 Maestro 流程，留下每个检查点的截图与每段流程的录屏。

证据结论：**pass**；手机两种配色各 11/11 与 11/11 路由通过；Android 29 张截图 + 8 段录屏；iOS 29 张截图 + 8 段录屏。

## 2. 怎么读手机视口结果

对账门先保证 web 的每个可达页面在三端分类表里有明确归属：

- 48 条中的 48 条已分类，未分类 0，计划中老化候选 0。
- 浅色：light: 11/11 页通过，横向溢出页=0（最坏 0px），过小控件页=0（0 个），页面态未 ready=0，控制台违规页=0
- 深色：dark: 11/11 页通过，横向溢出页=0（最坏 0px），过小控件页=0（0 个），页面态未 ready=0，控制台违规页=0

| 路由 | 浅色（结果 / 溢出 / 过小控件 / 页面态） | 深色（结果 / 溢出 / 过小控件 / 页面态） |
| --- | --- | --- |
| `/` | pass / 0px / 0 / ready | pass / 0px / 0 / ready |
| `/login` | pass / 0px / 0 / ready | pass / 0px / 0 / ready |
| `/chat` | pass / 0px / 0 / ready | pass / 0px / 0 / ready |
| `/inbox` | pass / 0px / 0 / ready | pass / 0px / 0 / ready |
| `/settings` | pass / 0px / 0 / ready | pass / 0px / 0 / ready |
| `/fleet` | pass / 0px / 0 / ready | pass / 0px / 0 / ready |
| `/projects` | pass / 0px / 0 / ready | pass / 0px / 0 / ready |
| `/machines` | pass / 0px / 0 / ready | pass / 0px / 0 / ready |
| `/abilities` | pass / 0px / 0 / ready | pass / 0px / 0 / ready |
| `/domains` | pass / 0px / 0 / ready | pass / 0px / 0 / ready |
| `/tide` | pass / 0px / 0 / ready | pass / 0px / 0 / ready |

> 控制台里出现的 11 页豁免不是白名单豁免：门主动阻断了第三方外链 ["https://wanxing.finddatatech.cloud/copilot.js"]，浏览器回显的阻断错误按 `echo-of-blocked-external` 记录；白名单 entries/used 都是空的。

## 3. 怎么读模拟器截图与录屏

Android 模拟器（`android-e2e-evidence`）与 iOS 模拟器（`ios-e2e-evidence`）各自带一份 `index.json`，列出每个流程、检查点及 sha256/bytes；两端的检查点目录对账都通过：

| 平台 | 流程数 | 检查点截图 | 录屏 | 目录校验 |
| --- | --- | --- | --- | --- |
| Android | 8 | 29 | 8 | ok=true，recordingsOk=true，validationErrors=0 |
| iOS | 8 | 29 | 8 | ok=true，recordingsOk=true，validationErrors=0 |

覆盖流程：`capture`、`charts`、`chat-stream`、`language-switch`、`pairing`、`tabs`、`zhiyu`、`zhiyu-attachment`。

注意口径：模拟器流程在本地测试服务/mock 上游上运行（配对、智语、聊天流等由本地 mock 提供数据），证明的是客户端真实渲染与交互流程，不是生产环境数据。每个检查点在 `index.json` 里有自己的说明。

## 4. 自己下载与复跑

打开下面两个真实运行页面即可看到日志、产物与截图预览：

- mobile-gates：https://github.com/FindDataTechnology/platform/actions/runs/53279902690
- app-e2e：https://github.com/FindDataTechnology/platform/actions/runs/53279902522
- 汇总工作流：https://github.com/FindDataTechnology/platform/actions/runs/53285012455

命令行下载原始产物：

```bash
gh run download 53279902690 -R FindDataTechnology/platform -n mobile-viewport-evidence-ci-6ab547d6420bc9230a33911eb1851dbd64d8fc07 -D /tmp/ev-mobile
gh run download 53279902690 -R FindDataTechnology/platform -n mobile-gate-evidence -D /tmp/ev-parity
gh run download 53279902522 -R FindDataTechnology/platform -n android-e2e-evidence -D /tmp/ev-android
gh run download 53279902522 -R FindDataTechnology/platform -n ios-e2e-evidence -D /tmp/ev-ios
```

手工重新触发汇总证据包（通常不需要，mobile-gates / app-e2e 完成后会自动触发）：

```bash
gh workflow run frontend-evidence.yml -R FindDataTechnology/platform --ref main
```

## 5. 这些证据如何进入 verify、看板与后续教程

1. manifest.verification 把这份证据绑定到蓝图 `product-blueprints/frontend-solution.yaml#us-frontend-ci-evidence` 的 `us-frontend-ci-evidence.A1`（criteriaHash `1eec3fe636315afd`）。
2. Tide 侧 `scripts/frontend-ci-evidence-ingest.mjs` 自动下载本次汇总 artifact，刷新 `docs/verification/frontend-ci/`、写入 `product-blueprints/frontend-solution.evidence.json`，并把验证包安装到证据根供看板读取。
3. 同一份 `tutorial.md` 与 `customer-view.json` 随证据一起更新；以后做客户教程、验收看板时直接引用它们，不再手工搬运行。

