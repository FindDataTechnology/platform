# 缺口：浏览器服务不复用用户日常 Chrome 登录态（2026-12-10 用户实测点出）

## 现象
Steel / ego 打开站点时都是**未登录**状态——它们不读用户日常 Chrome（`~/Library/Application Support/Google/Chrome/Default`）的 cookie/登录态。实测：本地 Steel 打开 npmjs.com 被 Cloudflare 当新用户拦（"Performing security verification"），因为它的 Chrome 是干净 profile。

## 根因
- **Steel**：Docker/`npm run dev` 起的浏览器用**独立临时 user-data-dir**，不碰用户日常 profile。
- **ego**：ego 有自己的 profile 目录，同样不读系统 Chrome。
- 两者都是"隔离 profile = 干净身份"，这是有意（隔离/可复现），但代价是**丢了用户的登录态**。

## 要补的能力（本 domain 该有）
1. **provider 可配置"复用宿主 Chrome profile"**：Steel 支持 `CHROME_EXECUTABLE_PATH` + 指定 user-data-dir；后端可加一个 provider 选项 `profileDir` / `reuseHostProfile`，指向用户 Chrome 的 profile。前置：**同一 profile 不能双开**——复用前需用户关掉日常 Chrome，或复制 profile（copy 而非引用，避免锁冲突）。
2. **登录态导入**：更稳的做法是**导出用户 Chrome 的 cookie → 注入 Steel context**（Steel 的 sessionContext 接 cookies），避免 profile 锁。对应 spec 的"登录态按 owner 复用"——这里再加"可从宿主 Chrome 导入初始登录态"。
3. **诚实降级**：拿不到宿主登录态时如实报"未登录态运行"（已如此，别假装登录）。

## 关联
- 本 change 的 `specs/browser-provider-steel`「以 owner 维度复用会话上下文」——补一条"可从宿主 Chrome 导入初始登录态 / 复用宿主 profile（需独占）"。
- 实测场景：Steel 打 npmjs 被 Cloudflare 拦，就是缺登录态的活证据。
