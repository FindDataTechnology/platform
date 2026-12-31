# 会话沙箱底座（gVisor RuntimeClass）安装与验收

顺序不能颠倒：先节点装 runsc，再 apply RuntimeClass，最后才有 pod 能起来。

## 1. 节点安装 runsc（每台要承载会话的工作节点）

一条命令即可，幂等，脚本已入库：`install-gvisor-node.sh`。

```sh
ssh root@<node> bash -s < agent-runner/session-plane/k8s/install-gvisor-node.sh
kubectl --context cheap label node <node> facet.io/gvisor=true
```

脚本做四件事：下载 **整包** `gvisor.tar.bz2`（+ sha512 校验）→ 安装 `runsc`、`containerd-shim-runsc-v1`
（并软链到 `/usr/bin`）→ 把 7 个辅助二进制装进 **`/usr/local/bin/gvisor-bin/`** → 写 k3s 的
`config.toml.tmpl` 并 `systemctl restart k3s`。

> 2026 起 gVisor 不再发布单文件 `runsc`（旧 URL 404），只有整包 `gvisor.tar.bz2`；包里除了 `runsc` 还有
> `containerd-shim-runsc-v1` 和 `gvisor-bin/{gvisor_sentry, gvisor-sentry-prewarmer, checkpointgofer,
> runsc-fd-parking, runsc-metric-server, runsc-netgofer, gvisor-proc-umounter}`。

### 三个踩过的坑（改配置前先读）

1. **`runtime_type` 必须是 `io.containerd.runsc.v1`**。写成 `io.containerd.runtime.v2.runsc` 会让 containerd 去找
   `containerd-shim-v2-runsc`（不存在），报 `failed to create shim task: no such file or directory`。
2. **辅助二进制必须落在 `runsc` 同级的 `gvisor-bin/` 目录**。平铺到 `/usr/local/bin` 会报
   `sidecar "gvisor_sentry" not usable: stat /usr/local/bin/gvisor-bin/gvisor_sentry: no such file or directory`。
3. **k3s 的 containerd 配置只能走 `config.toml.tmpl`**（`{{ template "base" . }}` + 追加段）。k3s 重启会用模板
   重新生成 `config.toml`，直接改生成物会丢。服务名是 **`k3s.service`**（没有 `k3s-agent.service`）。

装完 `crictl info` 的 `config.containerd.runtimes` 必须变成 `['runc', 'runsc']`。

## 2. apply 底座

```sh
kubectl --context cheap apply -f agent-runner/session-plane/k8s/runtimeclass-gvisor.yaml      # RuntimeClass gvisor（nodeSelector facet.io/gvisor=true）
kubectl --context cheap apply -f agent-runner/session-plane/k8s/egress-proxy.yaml             # 出口代理 + Service（供 DNS 名直连断言）
kubectl --context cheap apply -f agent-runner/session-plane/k8s/networkpolicy-session-sandbox.yaml  # 进站只放 gateway，出站只放 DNS+3128
```

`egress-proxy.yaml` 里的 Service 不是装饰：NetworkPolicy 用 podSelector 放通，但沙箱里 `nc egress-proxy 3128`
要能按名字解析，缺 Service 只会得到 `NXDOMAIN`。NetworkPolicy 生效需要 CNI 支持（k3s 默认 flannel 支持）。

## 3. 验收：一条命令

```sh
bash agent-runner/session-plane/k8s/conformance-sandbox.sh            # 全部 facet.io/gvisor=true 节点各起一个沙箱
NODES="cheap-4 cheap-7" bash agent-runner/session-plane/k8s/conformance-sandbox.sh
```

脚本在每台节点起一个 `runtimeClassName: gvisor`、无 SA token、`runAsNonRoot 10001`、只读根文件系统、
drop ALL 的 Pod，然后逐项断言：内核指纹是 gVisor、直连公网被拦、走 `egress-proxy:3128` 通、Pod 内无 SA token。
退出码非 0 即有不通过项，Pod 默认自动清理（`KEEP=1` 保留排查）。

## 4. 当前状态（2026-12-31，实测）

`cheap` 集群 4 台工作节点（cheap-4 / cheap-5 / cheap-7 / cheap-8）已装 runsc `release-20261231.0`、已打
`facet.io/gvisor=true`；RuntimeClass `gvisor`、NetworkPolicy `session-sandbox`、`egress-proxy` 均已 apply。
`conformance-sandbox.sh` 四节点全绿：

| Pod | 节点 | 内核指纹 | 直连公网 | 走代理 3128 | SA token |
| --- | --- | --- | --- | --- | --- |
| sess-conf-cheap-4 | cheap-4 | gVisor（`Linux version 4.19.0-gvisor`） | 拦住(exit=1) | 通(exit=0) | absent |
| sess-conf-cheap-5 | cheap-5 | gVisor | 拦住(exit=1) | 通(exit=0) | absent |
| sess-conf-cheap-7 | cheap-7 | gVisor | 拦住(exit=1) | 通(exit=0) | absent |
| sess-conf-cheap-8 | cheap-8 | gVisor | 拦住(exit=1) | 通(exit=0) | absent |

补充事实：
- 沙箱内 `dmesg` 读到的是 gVisor 自己的合成内核日志（`Starting gVisor...`），不是宿主内核；
- 同一 NetworkPolicy 下连 `10.43.0.10:443`（DNS 之外的集群内目标）也被拦，说明不是只拦公网；
- 尚未装的其余 4 台（cheap-6 control-plane、liuliang*）保持不带 `facet.io/gvisor` 标签，调度不会把会话送过去。
