# pack-skill-provenance — Design

## Context

- `skills[]` schema 已有 `{name, description, content, frontmatter?, files?}`；`files` 最多 64 文件 / 2MB。
- `pack-skill-eligibility` 只覆盖 MCP server 的候选技能列表，不是来源契约。
- `external-skill-sources` 已为市场安装记录 source/origin/license；pack 内联 vendor 技能没有对应字段。
- 调研选型：Superpowers（MIT）、anthropics/skills（多数 Apache-2.0）、planning-with-files（MIT）、Trail of Bits（逐插件许可）。

## Decisions

### D1 provenance 是 `skills[]` 的可选子对象

```json
{
  "kind": "vendor",
  "origin": "https://github.com/obra/superpowers",
  "revision": "<40-hex commit>",
  "license": "MIT",
  "license_text": "MIT License ..."
}
```

`kind` 缺省为 `inline`。`external` 只用于市场安装，pack 不重复写。

### D2 vendor = 需要再取得到

`origin` 必须是可匿名读取的仓库/目录 URL；`revision` 必须不可变。发布门不解析 `main`，因为「今天能取到」不等于「明天还是同一内容」。

### D3 license 三态

`license` 用 SPDX 标识；上游没有明确许可证时用 `NOASSERTION` 并必须带 `license_text` 或 `license_file`，读面显式标「未声明许可证」。vendor 技能没有 `license` 字段直接拒收，不允许空白。

### D4 license header 保留

`skill-files.js` 的文本扩展名清单内，vendor 文件若含 `SPDX-License-Identifier` 或上游 LICENSE 头，物化原样保留；preflight 比对 `license_text`/`license_file` 与文件头，剥头判红。

### D5 运行时不变

provenance 只进清单、发布门与读面；技能加载仍按 `SKILL.md` + `files`。不因 vendor 来源改变触发、工具面或可见性。

### D6 与 tide 选包

tide 5.10 只 vendor 文本技能；带脚本的 `webapp-testing` 等先等 `acp-skill-package-trees` 修好整树物化，再带 provenance 进 pack。

### D7 「不可变 revision」的判定（实现时收紧）

`revision` 只接受两种形状，其余一律拒收：

- **完整 40 位 commit sha**（`^[0-9a-f]{40}$`）。
- **版本形状的签名 tag**：`[A-Za-z0-9][A-Za-z0-9._+/-]{0,127}` 且至少含一个数字（`v1.4.2`、`superpowers-v2`）。

明确拒收：移动分支名（`main`/`master`/`HEAD`/`latest`/`develop`/`trunk`/`default`/`next`，大小写不敏感），以及 **7–39 位的缩写 sha**（`a1b2c3d` 这类「看着像 commit」的值最危险——它指向的提交在浅克隆里可能已不存在）。分支名报 `revision_moving`，缩写报 `revision_short`，两者都是点名 `skills[i].provenance.revision` 的红。

### D8 license 头的比对集合（实现时定死）

没有上游快照就没有「原文」，所以 D4 的比对只能是**可离线判定的四条**，全部点名字段/文件：

1. **改写**：文件头（前 2048 字符）的每个 `SPDX-License-Identifier: X` 必须与 `license` 一致（`NOASSERTION` 除外），否则 `skills[i].files['<rel>']` 红，文案同时给 `X` 与声明值。
2. **改写（文本侧）**：`license_text` 声明时，文件头的 SPDX 必须出现在 `license_text` 里，否则 `skills[i].files['<rel>']` 红。
3. **缺失（文件）**：`license_file` 必须指向 `files` 里真实存在的一条，否则 `skills[i].provenance.license_file` 红——「把 LICENSE 从包里删掉」在这里被拒。
4. **缺失（头）**：`license_text`（或 `license_file` 正文）的首个有效行是锚点，必须仍出现在技能正文的某处（`content` 或任一 `files`），否则 `skills[i].files` 红——「把每个文件的头都剥了」在这里被拒。

锚点取首个 ≥4 字符的非空行并去掉注释符（`#`、`//`、`/*`、`*`、`--`、`<!--`），所以 `SPDX-License-Identifier: MIT` 与 `MIT License` 两种写法都能当锚点。

**附带修的真缺陷**：`LICENSE`/`NOTICE`/`COPYING` 没有扩展名，原先被 `isTextFilePath` 判为非文本，物化时静默 skip——vendor 技能唯一必须保留的工件反而落不了盘。`lib/skill-files.js` 增 `LICENSE_FILE_NAMES`（大小写不敏感）后它才算文本；`validate_manifest.py` 的镜像同步补同一组名字，否则离线打包会在 `files['LICENSE']` 上与真校验器分叉（实测确认过这条分叉）。

四条规则进的是 `validatePackManifest` 而不是只进 preflight，所以 cell 安装闸也会拒（沿「安装面 defense in depth」的既有取舍）。爆炸半径为零：树上 13 个 manifest（`packs/*/manifest.json` 10 + `docs/official-packs/*.json` 3）没有一个声明 `skills[].files` 或 `skills[].provenance`（脚本扫过复核，命中 0）。

### D9 external 不重复声明

`kind=external` 的 source/origin/revision/license 由 `external-skill-sources` 的安装记录持有，pack 里的 `provenance` 可以只有 `{kind}`；声明了的部分仍按形状校验（`revision=HEAD` 照样红）。`vendor` 才是「pack 自己带正文、因此必须自己交代来源」的那一类。

### D10 读面的 inline 默认

`skillProvenanceView()` 永远返回 `kind`：无 provenance 或声明 `kind=inline` 都读作 `{kind:"inline"}`，且**不带** `origin`/`revision`/`license` 键（缺字段不能渲染成空白来源）。`NOASSERTION` 额外给 `licenseDisclosed:false`，供 UI 标「未声明许可证」。这一层是纯函数，路由接线（`gateway/packs.js projectManifestForDetail` + `web/src/lib/packs-api.ts`）不在本次改动的文件范围内，见 tasks 3.1 的 BLOCKED 项。

## Risks / Trade-offs

- [许可证判断复杂] 逐插件许可（Trail of Bits）不能用一个 SPDX 概括 → `license` 允许 `NOASSERTION` + `license_text`，并在读面标未统一。
- [revision 漂移] 上游 force-push/删仓 → preflight 只校验格式，不保证可取；发布后由 pack 快照保存正文，来源仅审计。
- [旧 pack] 无 provenance 的 inline 技能不阻塞；只有显式 `kind=vendor` 才要求。
