import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { createServer } from "vite";

async function runMatcherChecks(createMatcher, benchmark) {
  const adapter = await navigator.gpu?.requestAdapter({
    powerPreference: "high-performance",
  });
  if (!adapter || adapter.info.isFallbackAdapter)
    throw new Error("Hardware WebGPU adapter unavailable in worker");
  const adapterInfo = {
    vendor: adapter.info.vendor,
    architecture: adapter.info.architecture,
  };
  const requestDevice = GPUAdapter.prototype.requestDevice;
  let lastDevice;
  GPUAdapter.prototype.requestDevice = async function (...args) {
    lastDevice = await requestDevice.apply(this, args);
    return lastDevice;
  };

  function sample(countA, countB) {
    let state = 0x8d012b6e;
    function randomByte() {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return state;
    }
    const a = Uint8Array.from({ length: countA * 32 }, randomByte);
    const b = Uint8Array.from({ length: countB * 32 }, randomByte);
    for (let i = 0; i < Math.floor(Math.min(countA, countB) / 2); i++) {
      const j = countB - 1 - i;
      b.set(a.subarray(i * 32, (i + 1) * 32), j * 32);
      for (let byte = 0; byte < 32; byte += 4) b[j * 32 + byte] ^= 1;
    }
    return [a, b];
  }

  const gpu = await createMatcher("gpu");
  const wasm = await createMatcher("cpu");
  function requireGpu() {
    if (gpu.backend !== "webgpu")
      throw new Error(gpu.reason ?? "Hardware WebGPU matcher unavailable");
  }
  function equal(gpuMatches, cpuMatches) {
    if (
      gpuMatches.length !== cpuMatches.length ||
      gpuMatches.some((value, index) => value !== cpuMatches[index])
    ) {
      throw new Error("WebGPU and WASM match results differ");
    }
  }
  function median(values) {
    return values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  }
  async function measure(matcher, inputs) {
    const start = performance.now();
    const matches = await matcher.match(...inputs);
    return { milliseconds: performance.now() - start, matches };
  }

  requireGpu();
  const timings = [];
  const sizes = benchmark ? [256, 512, 1024, 2048, 4096, 8192] : [];
  for (const [a, b] of [
    [2, 2],
    [31, 65],
    [97, 33],
    [1025, 999],
    [3, 3],
  ]) {
    const inputs = sample(a, b);
    equal(await gpu.match(...inputs), await wasm.match(...inputs));
    requireGpu();
  }
  const [duplicatesA, duplicatesB] = sample(70, 80);
  // The duplicated winner must fail the ratio across two different tiles.
  duplicatesB.set(duplicatesB.subarray(79 * 32), 41 * 32);
  const duplicates = await gpu.match(duplicatesA, duplicatesB);
  equal(duplicates, await wasm.match(duplicatesA, duplicatesB));
  if (duplicates.some((value, index) => index % 2 === 0 && value === 0)) {
    throw new Error("A tied nearest neighbor passed the ratio test");
  }

  for (const count of sizes) {
    const inputs = sample(count, count);
    for (let i = 0; i < 4; i++)
      equal(await gpu.match(...inputs), await wasm.match(...inputs));

    const gpuSamples = [];
    const wasmSamples = [];
    let matches = 0;
    for (let i = 0; i < 11; i++) {
      const gpuTrial = await measure(gpu, inputs);
      const cpuTrial = await measure(wasm, inputs);
      equal(gpuTrial.matches, cpuTrial.matches);
      requireGpu();
      matches = gpuTrial.matches.length / 2;
      gpuSamples.push(gpuTrial.milliseconds);
      wasmSamples.push(cpuTrial.milliseconds);
    }

    timings.push({
      descriptorsPerImage: count,
      matches,
      gpuMedianMs: median(gpuSamples),
      wasmMedianMs: median(wasmSamples),
    });
  }

  const inputs = sample(95, 47);
  const expected = await wasm.match(...inputs);
  const inFlight = gpu.match(...inputs);
  await Promise.resolve();
  const device = lastDevice;
  device.destroy();
  await device.lost;
  equal(await inFlight, expected);
  equal(await gpu.match(...inputs), expected);
  if (gpu.backend !== "wasm" || !gpu.reason)
    throw new Error("Missing device-loss fallback");

  // Lower the reported binding limit for a second real device so this
  // check does not allocate descriptors large enough to exhaust VRAM.
  const limitsType = GPUSupportedLimits.prototype;
  const storageLimit = Object.getOwnPropertyDescriptor(
    limitsType,
    "maxStorageBufferBindingSize",
  );
  Object.defineProperty(limitsType, "maxStorageBufferBindingSize", {
    ...storageLimit,
    get: () => 512,
  });
  try {
    const limited = await createMatcher("gpu");
    if (limited.backend !== "webgpu")
      throw new Error("Limited GPU failed to initialize");
    equal(await limited.match(...inputs), await wasm.match(...inputs));
    if (
      limited.backend !== "wasm" ||
      !limited.reason?.includes("device limits")
    ) {
      throw new Error("Missing WebGPU device-limit fallback");
    }
    limited.dispose();
  } finally {
    Object.defineProperty(
      limitsType,
      "maxStorageBufferBindingSize",
      storageLimit,
    );
  }

  gpu.dispose();
  wasm.dispose();
  return {
    adapterInfo,
    timings,
    parity: true,
    deviceLossFallback: true,
    deviceLimitFallback: true,
  };
}

const benchmark = process.argv.includes("--benchmark");
const headless = process.argv.includes("--headless");
const server = await createServer({
  server: {
    host: "127.0.0.1",
    port: 0,
    headers: {
      "Cross-Origin-Embedder-Policy": "require-corp",
      "Cross-Origin-Opener-Policy": "same-origin",
    },
  },
});
await server.listen();
let browser;
try {
  browser = await chromium.launch({
    channel: "chrome",
    headless,
    args: [
      "--enable-unsafe-webgpu",
      "--ignore-gpu-blocklist",
      "--enable-features=Vulkan",
      "--use-angle=vulkan",
    ],
  });

  const browserSession = await browser.newBrowserCDPSession();
  const { product } = await browserSession.send("Browser.getVersion");
  const { gpu } = await browserSession.send("SystemInfo.getInfo");
  const page = await browser.newPage();
  await page.goto(new URL("/@vite/client", server.resolvedUrls.local[0]).href);
  const matcherPath = fileURLToPath(
    new URL("../packages/browser-sfm/matcher.ts", import.meta.url),
  );
  const workerUrl = new URL("/@fs" + matcherPath, server.resolvedUrls.local[0])
    .href;
  const workerCode = `
    import { createMatcher } from ${JSON.stringify(workerUrl)};
    self.onmessage = async () => {
      try {
        const result = await (${runMatcherChecks.toString()})(createMatcher, ${benchmark});
        self.postMessage({ result });
      } catch (error) {
        self.postMessage({ error: error.stack ?? String(error) });
      }
    };
  `;
  const result = await page.evaluate(async (workerCode) => {
    const blobUrl = URL.createObjectURL(
      new Blob([workerCode], { type: "text/javascript" }),
    );
    const worker = new Worker(blobUrl, { type: "module" });
    let timeout;
    try {
      return await new Promise((resolve, reject) => {
        timeout = setTimeout(
          () => reject(new Error("Matcher worker timed out")),
          120000,
        );
        worker.onmessage = ({ data }) => {
          if (data.error) reject(new Error(data.error));
          else resolve(data.result);
        };
        worker.onerror = (event) => reject(new Error(event.message));
        worker.postMessage(null);
      });
    } finally {
      clearTimeout(timeout);
      worker.terminate();
      URL.revokeObjectURL(blobUrl);
    }
  }, workerCode);
  console.log(
    JSON.stringify(
      { browser: product, displayGpu: gpu.devices[0], ...result },
      null,
      2,
    ),
  );
} finally {
  await browser?.close();
  await server.close();
}
