---
stories:
  - us-a-fetch-truth
note: "本仓为派发镜像（真 change 在 fd-recruitment-mcp@origin/main，同样声明 us-a-fetch-truth）；两边声明保持一致，F18 联邦校验才不把同名镜像判成单侧登记。"
---
story_exempt_reason: "career 兼容层粘贴版式修补（由 reviewer 越权产物转正为实施卡）——产品修复"
---
# Proposal: career-compat-paste-fixes

## Stories

- `us-a-fetch-truth`


## Why

career 3.1 review 轮里，reviewer 岗越权写了 22 行实现（_EXPERIENCE_RE 扩「不限/应届/实习」、
分隔符 [|｜\s]+、新增 _pick_location 等）——内容是对真实粘贴版式的修补，质量可用，
但由审核岗交付违反正当流程（F19）。处置：原轮作废、改动统一由实施岗经本卡正式交付。

## What Changes

把证物（openspec/changes/career-wave1-compat-entry/notes/reviewer-pollution-*.md 存档的 diff）
重新落到 fd_recruitment_mcp/compat_entry.py 与 tests/test_career_compat_entry.py，补对应单测，
判据 pytest 全绿。

## 判据

- python3 -m pytest tests/test_career_compat_entry.py tests/test_sources.py -q 全绿（含新形态用例）。
