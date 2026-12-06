# Design: harden-error-redaction-round2

## 红敏顺序

1. 带 scheme 的 URL → `<url>`（覆盖 query，token 不落地）。
2. 无 scheme 的敏感 query → `key=<redacted>`（`access_token|token|api_key|apikey|key|secret|signature|sig|auth|password`）。
3. IPv4 host:port；括号 IPv6（字符类含 `.` 与 `%`，覆盖 `[::ffff:127.0.0.1]:8080`）；裸 IPv6。
4. 绝对/UNC/Windows 路径 → `<path>`。

## 裸 IPv6 的判定

正则先抓 `(hextet:){2,}hextet` 候选，回调只替换满足任一条件的：含 `::`、含 `a-f` 字母、冒号 ≥3。这样 `2001:db8::1:8080`、`fe80::1` 被遮，而时钟 `12:30:45` 保持原样。

## 路径边界

路径必须以 `[A-Za-z]:[\\/]`、`\\` 或 `/` 开头，且前一个字符不能是 `[\w./]` → `12/04/2026` 的斜杠前是数字，不匹配。中间段允许空格（`my app/`），末段不允许空格，避免吞掉后续 prose；遇到 `:` 停止，保留 `: EACCES`。

## 码映射

`publicCode(err, explicit, fallback)`：显式 `code`（调用方静态文案）优先；否则仅当 `err.code` 在白名单内才透传；4xx fallback `invalid_request`，其余 `internal_error`。白名单是公开语汇 + 常见 errno，不是「所有见过的码」。

## 取舍

4xx 保留原因（脱敏后）是产品需要，否则用户不知道改什么；5xx 一律通用文案，因为那是传输/驱动故障，细节只对运维有意义。
