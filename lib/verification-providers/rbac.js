// provider: rbac · 内置实现 allow-all（本地无身份模式；线上由 facet RBAC 接管）
export function createAllowAllRbac() {
  return {
    kind: "rbac",
    id: "allow-all",
    can() {
      return true;
    },
  };
}
