# Tasks

## 1. 区分 501 语义、不渲染红错

- [x] 1.1 `facet/web/src/lib/packs-api.ts` 的 `installPack`：捕获响应，若 `status===501 && error.code==="INSTALL_IS_A_BASE_SURFACE"`，返回 `{ok:true, subscribed:true, installNotHere:true, message: "..."}` 而非抛错。验证：对该 code 返回 ok 对象，不抛异常。（提交 95f8101f7）
- [x] 1.2 `PackDetailPage.tsx` 的 `subscribe()`：对 `ok && subscribed && installNotHere` 路径，`setNotice(t("packDetail.subscribedInstallBase"))`、把按钮文案改为「已订阅」/「去壹座安装」（disabled），**不** `setError`。验证：点订阅后显示中性提示、按钮变灰/变文案，无红字。（提交 95f8101f7）

## 2. 补「我的订阅」读面

- [x] 2.1 `MineView.tsx` 新增「我的订阅」区块：调用 `/api/packs/subscriptions/updates`（或新增 `/api/mypacks/subscriptions` 只读端点），渲染已订阅 pack 列表（名称、版本、订阅时间、「去壹座安装」链接）。验证：订阅后刷新 MineView，列表出现该 pack。（提交 95f8101f7）
- [x] 2.2 详情页 `PackDetailPage`：若当前用户已订阅该 pack（从 subscriptions 端点读），顶部显示「已订阅 vN」徽标，不再显示「订阅」按钮。验证：已订阅 pack 进入详情页直接见「已订阅」。（提交 95f8101f7）

## 3. 验收

- [~] 3.1 真机（登录创作者账号）：点未订阅 pack 的「订阅」→ 显示「订阅已记录，请去壹座安装」中性提示、按钮变「已订阅」；刷新 MineView 列表出现该 pack；进入详情页见「已订阅 vN」；附证据（截图 + 网络请求）。（留待部署后真机（创作者账号）验证；代码实现见 95f8101f7）
