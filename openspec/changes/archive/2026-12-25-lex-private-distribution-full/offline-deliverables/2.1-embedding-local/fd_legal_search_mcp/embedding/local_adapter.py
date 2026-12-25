"""
本地 Qwen3-Embedding-0.6B 适配器（task 2.1 目标位置：
`fd-legal-search-mcp/fd_legal_search_mcp/embedding/local_adapter.py`）。

与 `embedding-local-design.md` §4 骨架的差异（均为真实缺陷修正）：

1. **不在 module 顶层 import torch / sentence_transformers**。骨架顶层 import，导致
   任何 import 本模块的代码（包括 api 后端的工厂、离线单测、文档构建）都需要 2 GiB 级
   GPU/CPU 运行时；而验收机恰恰没有。现在只在 `_load_encoder` 内惰性导入。
2. **维度校验用异常，不用 `assert`**。`assert` 在 `python -O` 下被剥离，生产镜像若带 -O
   就直接失去维度保护（1024 维口径是本任务唯一的硬约束）。
3. **零向量显式报错**（`ZeroVectorError`），不静默返回全零向量：全零向量进库后
   cosine 恒为 0/NaN，会把检索质量无声拖死。
4. **query / document 分离**。Qwen3-Embedding 的用法是 query 侧带 instruction、
   document 侧放 plain text；现役库的 `law_chunks_v2` payload 是 plain `chunk_text`，
   两侧都用 instruction 会破坏与既有向量的口径一致性。
5. **未知后端 fail-closed**：`FDLEX_EMBED_BACKEND=xxx` 报错并列出允许值，不静默回退
   api —— 静默回退会让「断网可用」的验收在配置打错时假绿。
"""
from __future__ import annotations

import math
import os
from pathlib import Path
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence

EXPECTED_DIMENSIONS = 1024
DEFAULT_INSTRUCTION = "Given a legal query, retrieve relevant statute clauses"
BACKENDS = ("api", "local")

# 与 `scripts/download_embedding_weights.py::REQUIRED_FILES` 同源（该脚本不随
# fd-legal-search-mcp 发布，故此处保留一份；两处不一致时以权重 manifest 为准）。
REQUIRED_WEIGHT_FILES = (
    "1_Pooling/config.json",
    "config.json",
    "config_sentence_transformers.json",
    "generation_config.json",
    "merges.txt",
    "model.safetensors",
    "modules.json",
    "tokenizer.json",
    "tokenizer_config.json",
    "vocab.json",
)


class EmbeddingError(RuntimeError):
    """所有本地 embedding 错误都带稳定 code，便于上层分流与告警。"""

    code = "EMBED_ERROR"

    def __init__(self, message: str, **detail: Any) -> None:
        super().__init__(message)
        self.detail = detail


class ConfigError(EmbeddingError):
    code = "EMBED_CONFIG"


class WeightsIncomplete(EmbeddingError):
    code = "EMBED_WEIGHTS_INCOMPLETE"


class RuntimeMissing(EmbeddingError):
    code = "EMBED_RUNTIME_MISSING"


class DimensionMismatch(EmbeddingError):
    code = "EMBED_DIM_MISMATCH"


class ZeroVectorError(EmbeddingError):
    code = "EMBED_ZERO_VECTOR"


def l2_normalize(vector: Sequence[float], where: str = "vector") -> List[float]:
    """L2 归一化；零向量直接抛错（不进库、不参与 cosine）。

    按最大绝对值缩放后再求和：1e200 级分量直接平方会溢出成 inf，`x/inf` 全成 0，
    零向量保护被绕过（实测静默产出全零向量）；1e-200 级则下溢成 0 误杀非零向量。
    非有限输入同样拒绝——不进库。
    """
    values = [float(x) for x in vector]
    if not all(math.isfinite(v) for v in values):
        raise ZeroVectorError(f"{where} 含非有限值（inf/NaN），拒绝归一化", where=where)
    scale = max((abs(v) for v in values), default=0.0)
    if scale <= 0.0:
        raise ZeroVectorError(f"{where} 是零向量（norm=0），拒绝归一化", where=where)
    scaled = [v / scale for v in values]
    norm = math.sqrt(sum(v * v for v in scaled))
    return [v / norm for v in scaled]


def format_query(text: str, instruction: str = DEFAULT_INSTRUCTION) -> str:
    """Qwen3-Embedding query 侧格式：`Instruct: ...\\nQuery: ...`。"""
    return f"Instruct: {instruction}\nQuery: {text}"


class LocalEmbeddingAdapter:
    """本地 embedding 适配器：接口与 remote adapter 对齐，可原地切换 / 回退。"""

    backend = "local"

    def __init__(
        self,
        model_dir: str | Path,
        device: Optional[str] = None,
        batch_size: int = 32,
        max_length: int = 512,
        expected_dim: int = EXPECTED_DIMENSIONS,
        instruction: str = DEFAULT_INSTRUCTION,
        encoder_factory: Optional[Callable[["LocalEmbeddingAdapter"], Any]] = None,
    ) -> None:
        self.model_dir = Path(model_dir)
        self.device = device or "cpu"
        self.batch_size = batch_size
        self.max_length = max_length
        self.expected_dim = expected_dim
        self.instruction = instruction
        self._encoder_factory = encoder_factory
        self._encoder: Any = None
        self._validate_weights()

    # -- 装配 ------------------------------------------------------------- #

    def _validate_weights(self) -> None:
        if not self.model_dir.is_dir():
            raise ConfigError(
                f"本地 embedding 权重目录不存在: {self.model_dir}"
                "（由 FDLEX_EMBED_LOCAL_DIR 指定）",
                model_dir=str(self.model_dir),
            )
        missing = [rel for rel in REQUIRED_WEIGHT_FILES if not (self.model_dir / rel).is_file()]
        if missing:
            raise WeightsIncomplete(
                f"权重目录不完整，缺 {len(missing)} 个文件: {', '.join(missing)}",
                missing=missing,
            )

    def _load_encoder(self) -> Any:
        if self._encoder is not None:
            return self._encoder
        if self._encoder_factory is not None:
            self._encoder = self._encoder_factory(self)
            return self._encoder
        try:
            from sentence_transformers import SentenceTransformer
        except ImportError as exc:  # 运行时有就地报错边界，不拖累 api 后端
            raise RuntimeMissing(
                "本地 embedding 需要 sentence-transformers/torch；"
                "请安装可选依赖 `embedding-local`：pip install '.[embedding-local]'"
                f"（原始错误: {exc}）"
            ) from exc
        encoder = SentenceTransformer(
            str(self.model_dir), device=self.device, trust_remote_code=True
        )
        encoder.max_seq_length = self.max_length
        self._encoder = encoder
        return encoder

    # -- 编码 ------------------------------------------------------------- #

    def _encode_inputs(self, inputs: List[str], labels: List[str]) -> List[List[float]]:
        encoder = self._load_encoder()
        raw = encoder.encode(
            inputs,
            batch_size=self.batch_size,
            normalize_embeddings=False,  # 归一化在本地做，零向量才能被抓到
            show_progress_bar=False,
        )
        vectors: List[List[float]] = []
        for index, (vector, label) in enumerate(zip(raw, labels)):
            vector = [float(x) for x in vector]
            if len(vector) != self.expected_dim:
                raise DimensionMismatch(
                    f"第 {index} 条向量维度不符: 实际 {len(vector)}，期望 {self.expected_dim}"
                    "（现役 law_chunks_v2 口径）",
                    index=index,
                    actual=len(vector),
                    expected=self.expected_dim,
                    label=label,
                )
            vectors.append(l2_normalize(vector, where=f"第 {index} 条向量"))
        return vectors

    def encode(self, texts: Iterable[str], kind: str = "document") -> List[List[float]]:
        """kind='document' 用 plain text（对齐库内 chunk_text）；'query' 加 instruction。"""
        items = list(texts)
        if not items:
            return []
        if kind == "query":
            inputs = [format_query(text, self.instruction) for text in items]
        elif kind == "document":
            inputs = list(items)
        else:
            raise ConfigError(f"未知 encode kind={kind!r}（允许 'query' / 'document'）")
        return self._encode_inputs(inputs, labels=inputs)

    def encode_queries(self, texts: Iterable[str]) -> List[List[float]]:
        return self.encode(texts, kind="query")

    def encode_documents(self, texts: Iterable[str]) -> List[List[float]]:
        return self.encode(texts, kind="document")

    def probe(self) -> int:
        """加载探针：返回真实维度，不符则抛 DimensionMismatch。"""
        vector = self.encode_documents([f"dimension probe {self.expected_dim}"])[0]
        return len(vector)


def resolve_backend(env: Optional[Dict[str, str]] = None) -> Dict[str, Any]:
    """纯函数：解析 FDLEX_EMBED_* 环境配置，未知值 fail-closed。

    - `FDLEX_EMBED_BACKEND`  ∈ {api, local}，缺省 api（保持现役 SiliconFlow 行为）
    - `FDLEX_EMBED_LOCAL_DIR` local 模式必填
    - `FDLEX_EMBED_LOCAL_DEVICE` 缺省 cpu
    """
    env = dict(os.environ if env is None else env)
    backend = env.get("FDLEX_EMBED_BACKEND", "api")
    if backend not in BACKENDS:
        raise ConfigError(
            f"FDLEX_EMBED_BACKEND={backend!r} 非法（允许 {list(BACKENDS)}）；"
            "不会静默回退 api，请显式配置",
            backend=backend,
        )
    model_dir = env.get("FDLEX_EMBED_LOCAL_DIR")
    if backend == "local" and not model_dir:
        raise ConfigError(
            "FDLEX_EMBED_BACKEND=local 需要 FDLEX_EMBED_LOCAL_DIR 指向随包权重目录",
            backend=backend,
        )
    return {
        "backend": backend,
        "model_dir": model_dir,
        "device": env.get("FDLEX_EMBED_LOCAL_DEVICE", "cpu"),
    }


def create_adapter(
    env: Optional[Dict[str, str]] = None,
    encoder_factory: Optional[Callable[[LocalEmbeddingAdapter], Any]] = None,
) -> Optional[LocalEmbeddingAdapter]:
    """工厂：local 返回适配器；api 返回 None（调用方继续走 ApiEmbedder）。

    回退路径 = 把 FDLEX_EMBED_BACKEND 改回 api 重启，不需要改代码。
    """
    settings = resolve_backend(env)
    if settings["backend"] == "api":
        return None
    return LocalEmbeddingAdapter(
        settings["model_dir"],
        device=settings["device"],
        encoder_factory=encoder_factory,
    )
