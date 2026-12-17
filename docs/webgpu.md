# Browser ORB matching

The browser reconstruction worker compares packed 32-byte ORB descriptors by Hamming distance. Each WebGPU workgroup computes a 32 × 32 tile and retains two candidates per descriptor in each direction. A second compute pass merges the tile candidates. The host reads back the merged candidates and applies the same filter as the single-threaded WASM implementation. An accepted pair must be reciprocal, pass a strict best-to-second-best ratio in both directions, and meet the maximum Hamming distance. The default ratio is 0.85 and the default distance limit is 72 out of 256 bits.

WebGPU reuses the input, intermediate, output, and readback buffers across image pairs. Unsupported WebGPU, software adapters, device loss, GPU errors, and device-limit failures switch the matcher to WASM for the rest of the run. The same in-flight pair is retried in WASM after a GPU failure.

## RTX 4090 D benchmark

Measured on December 17, 2026 using the browser worker in headed Chrome 159.0.8154.107 on Ubuntu 24.04.5 LTS. The WebGPU adapter reported NVIDIA Lovelace. Chrome reported an RTX 4090 D with ANGLE Vulkan 1.4.357 and NVIDIA driver 620.73.04. The WASM matcher ran in the same worker on an Intel Core i7-14700KF.

Each image pair contained two equal-size sets of deterministic synthetic 256-bit descriptors. Half of each set had an eight-bit perturbation of a descriptor in the other set. Each row reports the median of 11 measured calls per backend after four warm-up calls. The measurements include buffer upload, compute, readback, and filtering. They exclude adapter and pipeline creation, descriptor extraction, and the remainder of the reconstruction. Every measured pair produced identical matches on both backends.

| Descriptors per image | Accepted pairs | WebGPU (ms) | WASM (ms) | WASM time / WebGPU time |
| ---: | ---: | ---: | ---: | ---: |
| 256 | 128 | 2.33 | 0.13 | 0.06× |
| 512 | 256 | 2.25 | 0.44 | 0.20× |
| 1,024 | 512 | 2.42 | 1.64 | 0.68× |
| 2,048 | 1,024 | 2.79 | 10.06 | 3.61× |
| 4,096 | 2,048 | 2.67 | 43.74 | 16.41× |
| 8,192 | 4,096 | 2.91 | 102.51 | 35.23× |

## Reproduce

```sh
npx vitest run --root . packages/browser-sfm/matcher.test.ts
node scripts/check_browser_matcher.mjs --benchmark
```

The Chrome script starts a loopback Vite server and passes the WebGPU and Vulkan flags to the installed Chrome. It verifies parity on asymmetric and partial tiles, tied candidates crossing a tile boundary, device loss during an in-flight match, and storage-limit fallback. Run without `--benchmark` for the hardware correctness checks alone.

To regenerate the embedded WASM after editing `packages/browser-sfm/matcher-popcount.wat`, run `node scripts/build_browser_matcher_wasm.mjs`.
