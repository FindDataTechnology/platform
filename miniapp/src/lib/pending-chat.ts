// 跨页面的一次性意图（mobile-clients / S-mobile-shell-one-nav）：对话成了底栏
// 的 tab 页之后，`navigateTo("/pages/chat/index?id=…")` 就不再成立——微信不允许
// navigateTo 打开 tabBar 页，而 switchTab 又不接受 query 参数。于是「带参数进
// 对话」拆成两步：先在这里放下意图，再 switchTab；chat 页在 onShow 时取一次。
//
// 一次性语义是关键：取到即清空，否则用户之后每次切回对话都会被拽回同一个会话。
// 只在内存里，不落盘——冷启动残留的意图比丢掉更糟。

let pendingSessionId: string | null = null;

/** 放一个「打开这个会话」的意图。重复调用以最后一次为准。 */
export function setPendingChatSession(id: string): void {
  pendingSessionId = typeof id === "string" && id ? id : null;
}

/** 取走意图（取到即清空）。 */
export function takePendingChatSession(): string | null {
  const id = pendingSessionId;
  pendingSessionId = null;
  return id;
}

/** 从当前页切到对话 tab，并把会话意图交给它。 */
export function openChatSession(id: string, switchTab: (opts: { url: string }) => void): void {
  setPendingChatSession(id);
  switchTab({ url: "/pages/chat/index" });
}
