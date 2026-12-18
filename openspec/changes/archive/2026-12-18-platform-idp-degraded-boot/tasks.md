# tasks

- [x] 1.1 degraded 启动 + 后台重试热切 + health 面表达 + 注测。
  验证：`node --test server/logto-auth.test.js` → 10 pass / 0 fail；突变对照：去掉 login 的 degraded 闸 → 恰红「login route answers 503」1 条；把 semantic 判定反置 → 恰红两条「semantic failure」；复跑回 10/10。兄弟回归 `node --test server/logto-auth-revocation.test.js` → 1 pass。
- [ ] 2.1 verify。
