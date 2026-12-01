# Tasks

## 1. 策展真源：能力域词表

- [x] 1.1 新建 `site-plaza/capability-domains.json`（schema `plaza-capability-domains/v1`），按 design D6 落 11 个能力域、4 个簇；每项含 `slug`、五语 `labels`、五语 `summary`、`cluster`、`entry{kind,url?}`、`boundary`（五语）。验证：`python3 -m json.tool site-plaza/capability-domains.json` 通过，且 `python3 -c "import json;d=json.load(open('site-plaza/capability-domains.json'));assert all({'slug','labels','summary','cluster','entry','boundary'}<=set(x) for x in d['domains']);print(len(d['domains']))"` 输出 11。
- [x] 1.2 为每个 `entry.url` 逐一核验可达性（`curl -sI -o /dev/null -w '%{http_code}' <url>`），internal/无 url 域显式标 `kind:"internal"` 不留链接。验证：命令逐条 200/302，或该域为 internal；把结果记在 change 内备注。
- [x] 1.3 撰写每域 `boundary`（一句话「本域不负责什么」），zh-CN 与 en 人工撰写，es/fr/ja 先镜像 zh-CN 源文本（D5）。验证：五语键齐；`python3 -c ...` 断言每个 summary/boundary 五语齐键。

## 2. 入口视图静态章节

- [x] 2.1 `site-plaza/index.html` 在 `#materials` 之前插入 `#capabilities` 章节骨架（标题/lead + 按簇分组的空容器），并把 `#capabilities` 加入顶部 `topnav` 与叙述顺序首位。验证：`grep -n 'id="capabilities"' site-plaza/index.html` 命中，且在 `id="materials"` 之前。
- [x] 2.2 `site-plaza/script.js` 新增 `renderCapabilityDomains(d)`（读 `capability-domains.json`、按 `cluster` 分组、每域一卡：本地化名 + summary + boundary + 有 url 才出 `<a>`、无 url 不出锚点），在 `applyStatic` 里调用。验证：`node --check site-plaza/script.js` 通过。
- [x] 2.3 `site-plaza/style.css` 增加能力域卡片/簇样式，复用既有卡片视觉语言，含 `internal` 卡的「无链接」态与响应式。验证：本地起静态服务目视五语各一屏不溢出（或 `node scripts/test-plaza-site.mjs` 的 DOM 断言覆盖）。

## 3. 五语覆盖与 parity 闸

- [x] 3.1 在 `site-plaza/locales/{zh-CN,en,es,fr,ja}.json` 补齐 `capabilities.*` 静态键（标题、lead、簇名、卡片指针文案），五语键齐。验证：`scripts/test-plaza-site.mjs` 的 locale parity 断言通过（红则 CI 拦）。
- [x] 3.2 es/fr/ja 的能力域名称/summary/boundary 若未人工翻译，确认回填 zh-CN 源文本而非机翻，且同卡不混语。验证：抽一张卡在 es 下渲染，字段语言一致。

## 4. 机器面同步

- [x] 4.1 `scripts/plaza-export.mjs` 读 `capability-domains.json`，把能力域写进 `generated/llms.txt` 与 `generated/infrastructure.md`（与人类面同源，格式随现有 machine face）。验证：`node scripts/plaza-export.mjs` 后 `grep` 两文件均出现全部 11 个 slug。
- [x] 4.2 确认 `generated/counts.json` 不因本变更引入「按域计数」（保持无映射、不造假）。验证：diff 里 counts.json 无新增 per-domain 字段。

## 5. 测试与验收

- [x] 5.1 扩 `scripts/test-plaza-site.mjs`：断言 `#capabilities` 存在且先于 `#materials`、11 域全渲染、internal 域无 `<a>`、五语 parity。验证：`node scripts/test-plaza-site.mjs` 全绿。
- [x] 5.2 扩 `scripts/test-plaza-export.mjs`：断言 machine face 含全部 slug 且与真源同集合。验证：`node scripts/test-plaza-export.mjs` 全绿。
- [x] 5.3 断网渲染验收：屏蔽 catalog/market 源，入口视图能力域章节仍完整（满足 static 要求）。验证：本地以无效 catalog 源加载，`#capabilities` 卡片全在、无空节。
- [x] 5.4 语料闸：`python3 docs/marketing/audit.py`（若适用于本页数字口径）与 `npm run content:check`（若存在）均绿；不适用则记录原因。验证：命令退出码 0。

## Workflow follow-up

- 上产：本仓走出片通道（`paas-release` / `tcrc-image-pipeline`）滚架构，Pinpod 内实证 `#capabilities` 章节上线；具体 bump/滚动按出片流程，不在本 tasks 追踪。
- 归档后：es/fr/ja 人工译文与「官方站 domains.json 与本能力域是否收敛」作为独立议题另行起 change。
