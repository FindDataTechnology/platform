# tide-operator-patrol 红→绿自证

## 负例 1：未写 checklist（临时移走 notes/patrol-checklist.md）
```text
check-operator-patrol: 缺少巡检清单 openspec/changes/tide-operator-patrol/notes/patrol-checklist.md（未写 checklist 必须红）
exit=1
```

## 负例 2：launcher 未接 operatorpatrol（临时移除 maint_run 行）
```text
check-operator-patrol: FAIL
  · launcher missing maint_run operatorpatrol
  · launcher missing --role operator
exit=1
```

## 正例（当前）
```text
check-operator-patrol: OK (checklist-only)
check-operator-patrol: OK (checklist+launcher)
Change 'tide-operator-patrol' is valid
```
