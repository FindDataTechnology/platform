# 节点 NotReady 但 SSH 正常：kubelet 心跳被饿死（2026-12-17 实测）

## 形态

`kubectl get nodes` 显示某节点 `NotReady`/`unreachable`，tailscale 也显示 offline，
**但 SSH 进去机器活着**。`uptime` 一眼看出：

```
load average: 81.45, 103.57, 91.88    ← 8 核机器
```

## 真因

kubelet 的心跳 goroutine 与业务进程抢 CPU，被饿死后 master 判 NotReady。
**不是 liveness/startupProbe 的问题**：那次事故里 falkordb 的 startupProbe
（`failureThreshold 60 × periodSeconds 5` = 300 秒上限）完全够用——它加载
147 秒大图是合法的，问题在节点级。

## 为什么没预留

`/etc/systemd/system/k3s.service.d/eviction.conf` 里只有
`system-reserved=ephemeral-storage=4Gi`——**只预留了磁盘，没预留 CPU**。

## 修法

```bash
# 在 eviction.conf 的 ExecStart 末尾追加（不要新建第二个 drop-in：
# systemd 只认最后一个 ExecStart=，新建会把 eviction 参数整段丢掉）
--kubelet-arg=system-reserved=cpu=200m,memory=256Mi,ephemeral-storage=4Gi \
--kubelet-arg=kube-reserved=ephemeral-storage=2Gi

systemctl daemon-reload && systemctl restart k3s
```

## 坑（我踩过）

1. **节点名必须逐字符与 kubelet 注册名一致**（本项目是「cheap-N」带连字符）：
   漏/多一个字符会把节点重注册成另一个对象，原对象永久 NotReady。
2. **别新建 reserved.conf**：已存在 eviction.conf 时会产生两个 `ExecStart=`，
   systemd 只执行最后一个，eviction 阈值静默丢失。
3. 重启前先 `cp -a /etc/systemd/system/k3s.service.d /root/*.bak`。

## 已知重启动大户

- `falkordb`：加载 legal_v2 图 71,646 节点 / 47,830 边，**147 秒**。

## 判据

修复后 `uptime` 的 1 分钟 load 应 < 核数。若仍高，查 `ps aux --sort=-%cpu`。
