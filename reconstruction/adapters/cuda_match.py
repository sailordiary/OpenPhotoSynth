"""Batched exhaustive nearest-neighbor search for local RootSIFT descriptors."""

from collections import OrderedDict, deque
from concurrent.futures import ThreadPoolExecutor

import numpy as np


def match(features, pairs, verify, progress, ratio=0.82):
    """Overlap GPU search with geometric verification on CPU. Keep resident descriptors bounded."""
    import torch

    if not torch.cuda.is_available():
        raise RuntimeError("CUDA 不可用")
    resident = OrderedDict()

    def load(i):
        if i not in resident:
            if len(resident) >= 384:
                resident.popitem(last=False)
            tensor = torch.as_tensor(features[i].desc, device="cuda", dtype=torch.float16)
            resident[i] = tensor
        resident.move_to_end(i)
        return resident[i]

    def pack(indices):
        batch = torch.nn.utils.rnn.pad_sequence([load(i) for i in indices], batch_first=True)
        norm = batch.float().square().sum(dim=2)
        return batch, norm

    def process(group, rows, values):
        result = []
        for (a, b), idx, (first, second) in zip(group, rows, values):
            keep = np.flatnonzero(first < ratio**2 * second)
            if len(keep) < 22:
                continue
            edge = verify(a, b, keep, idx, first)
            if edge is not None:
                result.append(edge)
        return result

    output = []
    pending = deque()
    batch_size = 8
    with torch.inference_mode(), ThreadPoolExecutor(max_workers=6) as pool:
        for start in range(0, len(pairs), batch_size):
            group = [
                (a, b)
                for a, b in pairs[start : start + batch_size]
                if min(len(features[a].desc), len(features[b].desc)) >= 20
            ]
            if group:
                a, b = zip(*group)
                x, nx = pack(a)
                y, ny = pack(b)
                # Padding contains only zero vectors. Exclude them even for a
                # perfectly orthogonal query, and ignore padded query rows.
                nx.masked_fill_(nx == 0, torch.inf)
                ny.masked_fill_(ny == 0, torch.inf)
                d = torch.bmm(x, y.transpose(1, 2), out_dtype=torch.float32)
                d.mul_(-2).add_(ny.unsqueeze(1)).add_(nx.unsqueeze(2)).clamp_min_(0)
                rev = d.transpose(1, 2).contiguous()
                _, back = rev.min(2)
                rev.scatter_(2, back.unsqueeze(2), torch.inf)
                alternate = rev.amin(2)
                del rev
                first, indices = d.min(2)
                d.scatter_(2, indices.unsqueeze(2), torch.inf)
                second = d.amin(2)
                del d
                # Require a reciprocal nearest neighbor and a distinctive
                # ratio in at least one direction (e.g. partial overlap).
                mutual = back.gather(1, indices) == torch.arange(x.shape[1], device=x.device)
                second = torch.maximum(second, alternate.gather(1, indices))
                values = torch.stack((first, second.masked_fill_(~mutual, 0)), dim=1)
                pending.append(
                    pool.submit(process, group, indices.int().cpu().numpy(), values.cpu().numpy())
                )
            if len(pending) >= 16:
                output.extend(pending.popleft().result())
            if start % 128 == 0:
                progress(start / len(pairs))
        for task in pending:
            output.extend(task.result())
    progress(1)
    return output
