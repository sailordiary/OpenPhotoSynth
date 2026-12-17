import type { WebGLRenderer } from "three";

export function disposeDetachedContext(
  canvas: HTMLCanvasElement,
  release: () => void,
) {
  // React can reuse the canvas when an effect is restarted for new scene data.
  queueMicrotask(() => {
    if (!canvas.isConnected) release();
  });
}

export function disposeRenderer(renderer: WebGLRenderer) {
  renderer.dispose();
  disposeDetachedContext(renderer.domElement, () =>
    renderer.forceContextLoss(),
  );
}
