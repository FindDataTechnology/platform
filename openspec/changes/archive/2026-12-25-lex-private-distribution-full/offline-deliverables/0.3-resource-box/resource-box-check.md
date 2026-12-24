# 资源与 Box 可达性检查记录模板（task 0.3）

> GPU 规格/租期 + box 连通实测记录。两项缺一，1.x 保持挂起。

---

## 1. GPU 资源记录模板

**文件**: `notes/0.3-resource-and-box-check.md`

```markdown
# 0.3 量化资源与 Box 可达性检查记录

**记录时间**: {{TIMESTAMP}}
**记录人**: {{RECORDER}}
**状态**: ☐ GPU就绪 / ☐ GPU未就绪 | ☐ Box可达 / ☐ Box不可达

---

## 1.1 GPU 实例规格

| 项目 | 详情 |
|---|---|
| 云厂商/机房 | {{CLOUD_PROVIDER}} |
| 实例类型 | {{INSTANCE_TYPE}} (如: p4d.24xlarge / RTX 6000D 单卡 / A800 80GB) |
| GPU 型号 × 数量 | {{GPU_MODEL}} × {{GPU_COUNT}} |
| 单卡显存 | {{VRAM_PER_GPU}} GB (需 ≥ 80GB) |
| 系统内存 | {{SYS_RAM}} GB |
| 存储 | {{STORAGE}} (建议 NVMe ≥ 2TB) |
| CUDA 版本 | {{CUDA_VERSION}} (需 ≥ 12.1) |
| 驱动版本 | {{DRIVER_VERSION}} |
| 租期起止 | {{RENTAL_START}} ~ {{RENTAL_END}} |
| 成本估算 | {{COST_ESTIMATE}} 元/小时 × {{HOURS}} 小时 = {{TOTAL_COST}} 元 |
| 付费方式 | {{BILLING_MODE}} (按量/包年包月/竞价) |
| 网络带宽 | {{NETWORK_BW}} Gbps (内网/外网) |

**规格确认**: ☐ 满足 80GB+ 单卡要求 | ☐ 不满足（说明: {{REASON}}）

---

## 1.2 GPU 环境就绪检查

| 检查项 | 命令 | 预期结果 | 实际结果 | 状态 |
|---|---|---|---|---|
| nvidia-smi 可用 | `nvidia-smi` | 显示 GPU 信息 | | ☐ PASS / ☐ FAIL |
| 显存 ≥ 80GB | `nvidia-smi --query-gpu=memory.total --format=csv` | ≥ 81920 MiB | | ☐ PASS / ☐ FAIL |
| CUDA 版本 | `nvcc --version` | ≥ 12.1 | | ☐ PASS / ☐ FAIL |
| 驱动版本 | `nvidia-smi | grep Driver` | ≥ 525 | | ☐ PASS / ☐ FAIL |
| Docker GPU 支持 | `docker run --rm --gpus all nvidia/cuda:12.1-base nvidia-smi` | 容器内可见 GPU | | ☐ PASS / ☐ FAIL |
| Python PyTorch CUDA | `python -c "import torch; print(torch.cuda.is_available(), torch.cuda.get_device_properties(0).total_memory)"` | True, ≥ 80GB | | ☐ PASS / ☐ FAIL |
| 磁盘空间 | `df -h /workspace` | ≥ 500GB 可用 | | ☐ PASS / ☐ FAIL |

**环境就绪**: ☐ 全部 PASS | ☐ 有 FAIL（阻塞项: {{BLOCKING_ITEMS}}）

---

## 1.3 量化依赖预装确认

| 依赖 | 版本要求 | 安装命令 | 确认状态 |
|---|---|---|---|
| PyTorch | ≥ 2.3.0 + CUDA 12.1 | `pip install torch==2.3.0 --index-url https://download.pytorch.org/whl/cu121` | ☐ |
| transformers | ≥ 4.40.0 | `pip install transformers>=4.40.0` | ☐ |
| peft | ≥ 0.11.0 | `pip install peft>=0.11.0` | ☐ |
| autoawq | ≥ 0.2.0 | `pip install autoawq>=0.2.0` | ☐ |
| vLLM | ≥ 0.5.0 | `pip install vllm>=0.5.0` | ☐ |
| llama.cpp | 最新 (编译版) | `git clone https://github.com/ggerganov/llama.cpp && make LLAMA_CUBLAS=1` | ☐ |
| accelerate | ≥ 0.30.0 | `pip install accelerate>=0.30.0` | ☐ |
| sentence-transformers | ≥ 3.0.0 | `pip install sentence-transformers>=3.0.0` | ☐ |

---

## 2. Box (seetacloud) 可达性记录

### 2.1 Box 基础信息

| 项目 | 详情 |
|---|---|
| Box 地址 | {{BOX_ADDRESS}} (如: ssh.seetacloud.xxx:port) |
| 访问方式 | ☐ SSH 直连 / ☐ SSH 跳板 / ☐ VPN / ☐ 其他 |
| 认证方式 | ☐ 密钥对 / ☐ 密码 / ☐ 证书 |
| 持有人 | {{BOX_OWNER}} |
| 联系方式 | {{CONTACT_INFO}} |

### 2.2 连通性实测

| 测试项 | 命令 | 预期结果 | 实际结果 | 状态 |
|---|---|---|---|---|
| SSH 端口通 | `nc -zv {{BOX_HOST}} {{BOX_PORT}} 2>&1 | grep succeeded` | 端口开放 | | ☐ PASS / ☐ FAIL |
| SSH 认证 | `ssh -o ConnectTimeout=10 -o BatchMode=yes {{BOX_USER}}@{{BOX_HOST}} -p {{BOX_PORT}} "echo OK"` | 返回 OK | | ☐ PASS / ☐ FAIL |
| 目标目录可写 | `ssh {{BOX_USER}}@{{BOX_HOST}} -p {{BOX_PORT}} "test -w /data/models && echo WRITABLE"` | WRITABLE | | ☐ PASS / ☐ FAIL |
| 磁盘空间 | `ssh {{BOX_USER}}@{{BOX_HOST}} -p {{BOX_PORT}} "df -h /data"` | ≥ 200GB 可用 | | ☐ PASS / ☐ FAIL |
| 网速测试 (上传) | `scp /dev/zero {{BOX_USER}}@{{BOX_HOST}}:/tmp/test_100mb 2>&1` | ≥ 50 MB/s | | ☐ PASS / ☐ FAIL |
| 网速测试 (下载) | `scp {{BOX_USER}}@{{BOX_HOST}}:/data/large_file /tmp/ 2>&1` | ≥ 50 MB/s | | ☐ PASS / ☐ FAIL |

**Box 可达性**: ☐ 全部 PASS | ☐ 有 FAIL（阻塞项: {{BLOCKING_ITEMS}}）

### 2.3 Box 上模型权重存储路径规划

| 模型 | Box 路径 | 备注 |
|---|---|---|
| 基座模型 (Qwen2.5-7B 等) | {{BOX_BASE_MODEL_PATH}} | 只读，多任务共享 |
| 重训 adapter | {{BOX_ADAPTER_PATH}} | task 0.2 产出 |
| 量化产物 (AWQ/GGUF) | {{BOX_QUANT_PATH}} | task 1.1 产出 |
| 评测数据/日志 | {{BOX_EVAL_PATH}} | task 1.2 产出 |

---

## 3. 综合判定

| 维度 | 状态 | 解除条件 |
|---|---|---|
| GPU 规格 | ☐ 就绪 / ☐ 未就绪 | 规格满足 80GB+ 单卡、租期落实、环境就绪检查全 PASS |
| GPU 环境 | ☐ 就绪 / ☐ 未就绪 | 依赖预装完成、磁盘空间充足 |
| Box 连通性 | ☐ 就绪 / ☐ 未就绪 | SSH 认证通过、目录可写、网速达标 |

**task 1.x 解除条件**: 上述三维度**全部就绪** + task 0.2 重训完成 + task 0.1 lineage 门槛通过

**持有人确认**:
- GPU 资源方: ________________ 日期: ________________
- Box 持有人: ________________ 日期: ________________
- 主窗口裁决: ________________ 日期: ________________

---

## 4. 变更记录

| 时间 | 变更项 | 变更前 | 变更后 | 操作人 |
|---|---|---|---|---|
| | | | | |
```

---

## 2. 自动化检查脚本

**文件**: `scripts/check-gpu-box.sh`（2026-12-10 落地，可执行；回归测 `tests/test_check_gpu_box.sh`）

```bash
bash scripts/check-gpu-box.sh \
  --box-host <HOST> --box-port <PORT> --box-user <USER> \
  --output notes/0.3-resource-and-box-check.md
```

- 状态四分：PASS（可用且达标）/ FAIL（可用但不达标）/ BLOCKED（缺工具/缺参数，未测）/ SKIP（未配置 Box）。
- 退出码：0=READY（全 PASS）、1=有 FAIL、2=有 BLOCKED/SKIP。
- 判定以 `<!-- gpu-box-verdict: {...} -->` 机器可读块写入记录文件。

相对设计稿修掉的缺陷（均有单测钉住）：

1. `${BOX_PORT}}` 多一个花括号 → SSH 端口传参错误（回归测 `box port is passed as -p 2222`）。
2. `checks=()` + `set -u` 在 bash 3.2（macOS 默认）空数组展开报 unbound variable → 改用换行串累积。
3. `nvidia-smi --query-gpu=count` 不是合法字段 → 改用 `--query-gpu=index | wc -l`。
4. `nc ... | grep succeeded` 依赖 BSD/GNU 输出文案 → 改看退出码。
5. 缺 `nvidia-smi` / `nvcc` / torch 统一记 FAIL → 改为 BLOCKED（没装不等于不达标）。

---

## 3. 验收条件映射（对应 task 0.3）

| 验收条件 | 记录位置 | 解除条件 |
|---|---|---|
| GPU 规格/租期 | 1.1 节 | 80GB+ 单卡、租期落实 |
| GPU 环境就绪 | 1.2 节 | 全部检查 PASS |
| Box 连通实测 | 2.2 节 | 全部检查 PASS |
| 记录落 `notes/0.3-resource-and-box-check.md` | 文件输出 | 文件存在且内容完整 |
