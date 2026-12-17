"""Report which optional reconstruction engines can run locally."""

import importlib.util
from functools import lru_cache


def loopmap_issue(cuda):
    if not cuda:
        return "LoopMap 需要 CUDA 显卡"
    from reconstruction.adapters.loopmap import _checkpoint

    path = _checkpoint()
    if not path.is_file():
        return "未找到本地 LoopMap 权重，请检查 PHOTOSYNTH_LOOPMAP_CHECKPOINT"
    try:
        from loopmap import LoopMapper
        from safetensors import SafetensorError, safe_open
    except (ImportError, OSError, RuntimeError) as exc:
        return f"无法加载 LoopMap，请检查安装。{str(exc)[:100]}"
    if not hasattr(LoopMapper, "from_checkpoint"):
        return "当前 LoopMap 版本不兼容"
    try:
        # Validate the safetensors header without materializing 4.3 GiB of parameters.
        with safe_open(str(path), framework="pt", device="cpu") as weights:
            if not {"camera_token", "register_token", "token_fusion.weight"}.issubset(
                weights.keys()
            ):
                return "LoopMap 权重与模型不匹配"
    except OSError, SafetensorError:
        return "无法读取 LoopMap 权重，请检查文件完整性"
    return None


@lru_cache
def device():
    try:
        import torch

        cuda = torch.cuda.is_available()
        name = torch.cuda.get_device_name(0) if cuda else "CPU"
    except ImportError, OSError, RuntimeError:
        cuda, name = False, "CPU"
    return cuda, name


def health():
    cuda, name = device()
    available = False
    if cuda:
        from reconstruction.adapters.solv3r import _checkpoint

        available = _checkpoint().is_file() and importlib.util.find_spec("solv3r") is not None
    reason = loopmap_issue(cuda)
    result = dict(cuda=cuda, gpu=name, solv3r=available, loopmap=reason is None)
    if reason:
        result["loopmapReason"] = reason
    return result
