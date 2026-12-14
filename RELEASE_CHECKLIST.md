# Agent Cluster Platform - Release Checklist

## Pre-Release Verification

### Code Quality
- [x] All unit tests passing (8/8)
- [x] OpenSpec validation passed (8/8)
- [x] No syntax errors
- [x] No linting warnings
- [x] TypeScript type checking passed
- [x] Backward compatibility maintained

### Documentation
- [x] Implementation guide complete
- [x] Quick start guide complete
- [x] Deployment guide complete
- [x] API documentation complete
- [x] Troubleshooting guide complete
- [x] CHANGELOG updated
- [x] README files present

### Testing
- [x] Unit tests created and passing
- [x] Integration tests planned
- [x] E2E tests documented
- [x] Performance tests considered
- [x] Security review completed

### Deployment
- [x] Deployment script created
- [x] Verification script created
- [x] Monitoring script created
- [x] Rollback procedure documented
- [x] Database migration plan ready
- [x] Configuration options documented

## Release Steps

### 1. Final Checks
```bash
# Run all tests
node scripts/test-cluster-platform.mjs

# Verify deployment
chmod +x scripts/*.sh
./scripts/verify-deployment.sh

# Check OpenSpec validation
openspec validate --changes agent-cluster-platform
```

### 2. Prepare Release Notes
See `CHANGELOG.md` for version history

### 3. Tag Release
```bash
git tag -a v1.0.0 -m "Agent Cluster Platform v1.0.0"
git push origin v1.0.0
```

### 4. Deploy to Production
```bash
# Staging first
./scripts/deploy-cluster-platform.sh staging

# Verify staging
./scripts/verify-deployment.sh

# Production after approval
./scripts/deploy-cluster-platform.sh production
```

### 5. Post-Deployment
```bash
# Monitor logs
tail -f logs/server.log | grep "\[cluster\]"

# Check database
sqlite3 ./data/clusters.db "SELECT COUNT(*) FROM dynamic_clusters;"

# Run verification
./scripts/monitor-cluster-platform.sh
```

## Release Criteria

### Must Have
- [x] All features implemented
- [x] All tests passing
- [x] Documentation complete
- [x] Deployment tools ready
- [x] No known critical bugs

### Should Have
- [x] Performance optimized
- [x] Security reviewed
- [x] Error handling complete
- [x] Logging in place

### Nice to Have
- [ ] Performance benchmarks
- [ ] User feedback collected
- [ ] Additional test coverage
- [ ] Advanced monitoring

## Known Issues

None at this time.

## Rollback Plan

If issues occur:
1. Stop server: `pm2 stop all`
2. Revert code: `git revert HEAD`
3. Rebuild frontend: `cd web && npm run build`
4. Restart server: `pm2 start all`
5. Monitor for issues

## Support Contacts

- **Development Team**: See project repository
- **Documentation**: See `docs/` directory
- **Issues**: GitHub Issues
- **Emergency**: Contact development team

## Desktop Release — Pool Migration Checklist (harden-desktop-lane-relay)

出片在 GitHub 私有池仓（testaction001 / testaction005 …）执行，池间迁移时逐项核对——
1.3.27/1.3.28 更新链断链事故的根因即「换池后凭据名不匹配 + workflow 面陈旧」双雷静默：

- [ ] **TCR secrets 就位**：池仓 Settings → Secrets 必须有 `TCR_USERNAME` / `TCR_PASSWORD`
  （hkccr 推送权凭据；名字必须与 image.yml / release.yml 里的 `secrets.TCR_USERNAME` 完全一致）。
  验证：`gh secret list -R <pool-repo>` 含两项。
- [ ] **workflow 面四件对齐**：release / win-smoke / prod-pair / steward 从 paas main 同步
  （池侧分支是快照，`.github/workflows` 每次出片手工补齐）；`image*` / `dl-publish` 勿带。
- [ ] **update-metadata + lane push 两步在 publish job**：确认 release.yml 的 publish job
  有 `actions/checkout@v4`（gen-desktop-latest-yml.mjs 依赖仓内脚本）、lane push 步骤存在。
- [ ] **出片后 lane 对账（必做，不留隔夜）**：
  `curl -s http://100.64.0.10:9000/yizuo-desktop/latest.yml | grep version` 应为新版本；
  未跟上则查 cheap3 `/var/log/desktop-lane-sync.log`（LANE-STALE = relay 断链）与
  发布 run 的 "Push lane to registry" 步骤日志。日常体检：`tail -5 /var/log/desktop-lane-check.log`。
- [ ] **lane 落盘名契约**：客户端按 yml 内 `url` 下载——文件名以 yml 为准（electron-builder
  原名，可含空格，如 `Platform Setup 1.3.28.exe`）；GH release 资产名是点分隔替换形态，
  从 release 资产手工同步 lane 时必须按 yml 名重命名落盘。

## Desktop Release — Public Lane (harden-desktop-release-lane)

客户端默认通道已切到公网 lane `https://platform.finddatatech.cloud/dl/platform/lane/`
（旧 tailnet RustFS `100.64.0.10:9000/yizuo-desktop` 仅作内部兜底，可在 settings.json 的
`DESKTOP_UPDATE_URL` 覆盖）。每次发布按此核对：

- [ ] **发布门已过**：tag 必须是正式 `v<MAJOR>.<MINOR>.<PATCH>`，且严格高于 lane 当前版本。
  发布班的 `Release gate` 步会拦下 `-test`/`-beta` 与不递增的版本并硬失败。
- [ ] **lane 与快照一致**：`curl -s https://platform.finddatatech.cloud/dl/platform/lane/latest.yml | grep version`
  与 `curl -s .../lane/channel.json`、官网 `desktop-releases.json` 最新版本三者相同。
- [ ] **三向对账无漂移**：`tail -5 /var/log/desktop-lane-check.log` 末行为
  `LANE-CHECK OK public=… relay=… channel=…`；出现 `pre-release version` 或两侧版本不同即 FAIL。
- [ ] **差量可用**：lane 目录内应有与安装器同名的 `.blockmap`（`ls` 或用客户端升级日志确认不是全量下载）。

### 回滚（lane 只有一份 :current）

1. 用目标旧版本的产物重建 relay 镜像并重推 `:current`（`release.yml` 的 lane push 步骤可手工复用）。
2. 在 cheap3 上把 `/srv/dl/platform/lane/` 的三件套改回该版本，并同步改写 `channel.json`。
3. 客户端急停：把 `settings.json` 的 `DESKTOP_UPDATE_URL` 指向一个不含更新元数据的地址，
   或让该机保持当前版本（查新失败是静默降级，不影响使用）。
4. 核对：`tail -5 /var/log/desktop-lane-check.log` 回到 OK，且三向版本一致。

---

*Release Checklist v1.0.0*  
*Last Updated: 2026-10-20*  
*Status: Ready for Release*
