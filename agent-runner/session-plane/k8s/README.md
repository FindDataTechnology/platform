# 会话沙箱底座（gVisor RuntimeClass）安装与验收

顺序不能颠倒：先节点装 runsc，再 apply RuntimeClass，最后才有 pod 能起来。

## 1. 节点安装 runsc（每台工作节点）

```sh
ARCH=$(uname -m | sed 's/x86_64/amd64/;s/aarch64/arm64/')
URL=https://storage.googleapis.com/gvisor/releases/release/latest/${ARCH}
wget ${URL}/runsc ${URL}/runsc.sha512 ${URL}/containerd-shim-runsc-v1 ${URL}/containerd-shim-runsc-v1.sha512
sha512sum -c runsc.sha512 -c containerd-shim-runsc-v1.sha512
chmod a+rx runsc containerd-shim-runsc-v1 && mv runsc containerd-shim-runsc-v1 /usr/local/bin
/usr/local/bin/runsc install   # 写 /etc/containerd/config.toml 的 runsc handler
systemctl restart containerd
/usr/local/bin/runsc --version
```

k3s 的节点要把 handler 写进 `/var/lib/rancher/k3s/agent/etc/containerd/config.toml.tmpl`（k3s 会覆盖
默认 config.toml），然后 `systemctl restart k3s-agent`。装完下列命令必须能列出 handler：

```sh
kubectl --context cheap get runtimeclass gvisor
kubectl --context cheap run gvisor-probe --rm -it --restart=Never \
  --image=busybox --overrides='{"spec":{"runtimeClassName":"gvisor"}}' -- uname -a
# gVisor 下 /proc/version 里出现 "gVisor"，且 dmesg 为空（没有真内核）
```

## 2. apply 底座

```sh
kubectl --context cheap apply -f agent-runner/session-plane/k8s/runtimeclass-gvisor.yaml
kubectl --context cheap apply -f agent-runner/session-plane/k8s/networkpolicy-session-sandbox.yaml
```

NetworkPolicy 生效需要 CNI 支持（k3s 默认 flannel 支持 NetworkPolicy；若集群里装了别的 CNI 需确认）。

## 3. 验收（缺一不可）

1. `runtimeClassName: gvisor` 的 pod 能起来，且 `runsc --version` 与宿主内核版本一致；
2. 一个只跑 `curl https://example.com` 的沙箱 pod 必须超时（出口被 NetworkPolicy 拦）；
3. 同一 pod 内 `curl -x http://egress-proxy:3128 https://example.com` 必须成功（代理放行）；
4. 沙箱里 `cat /var/run/secrets/kubernetes.io/serviceaccount/token` 必须不存在（未挂 SA token）。

## 4. 当前状态（2026-12-31，不粉饰）

`cheap` 集群的 RuntimeClass 只有 k3s 自带的 `crun / lunatic / nvidia / slight / spin / wasmedge /
wasmer / wasmtime`，**没有 gvisor**：runsc 未安装，本目录的两份 manifest 已写但尚未 apply。
因此「runsc 真生效」这一步尚未验证；会话沙箱内核（租约/池/spec/日志/配额）的离线回归是 17/17 绿。
