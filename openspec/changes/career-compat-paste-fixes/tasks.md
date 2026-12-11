# 任务：career-compat-paste-fixes

- [ ] 1.1 把 reviewer 轮存档的 22 行修补由实施岗正式落地 + 补单测 — **verify**: pytest 全绿
- [ ] 2.1 review 打回的重做清单（b7 确认 review 高质量）：M1 地点兜底（造地点/丢城市/越界到公司名以下）、M2/M3 判据只测 THEN 半句（补完整断言）、B1/B2 薪资原文被解析成 '35K'/'20-35'（违反只留原文，修 _SALARY_RE 捕获或直接不抽数值）。判据：/opt/homebrew/bin/python3 -m pytest tests/test_career_compat_entry.py -q 全绿 + salary_text 断言原样保留 — **verify**: review 的红绿矩阵三组复跑全绿
