// Grid coordinates are independent of zoom. Only the transform of the plane changes.
export const pitch = { x: 216, y: 144 };
export interface Point {
  x: number;
  y: number;
}
export interface GridPose extends Point {
  scale: number;
}
export interface GridLayout {
  width: number;
  height: number;
  count: number;
  columns: number;
  rows: number;
  fit: number;
}

export function layoutGrid(
  width: number,
  height: number,
  count: number,
  columns?: number,
): GridLayout {
  const n = Math.max(1, count);
  const fit = (cols: number) =>
    Math.min(
      width / (cols * pitch.x),
      height / (Math.ceil(n / cols) * pitch.y),
    ) * 0.96;
  const ideal = Math.sqrt((n * width * pitch.y) / (height * pitch.x));
  const a = Math.min(n, Math.max(1, Math.floor(ideal)));
  const b = Math.min(n, a + 1);
  const cols = columns ?? (fit(a) >= fit(b) ? a : b);
  return {
    width,
    height,
    count,
    columns: cols,
    rows: Math.ceil(n / cols),
    fit: fit(cols),
  };
}

export function overview(g: GridLayout): GridPose {
  const scale = Math.min(6, g.fit);
  return {
    scale,
    x: (g.width - g.columns * pitch.x * scale) / 2,
    y: (g.height - g.rows * pitch.y * scale) / 2,
  };
}

export function boundGrid(g: GridLayout, pose: GridPose): GridPose {
  // Leave room to move the edge photos, but keep some photos in reach.
  function bound(offset: number, viewport: number, length: number) {
    const visible = Math.min(viewport * 0.32, length * 0.5);
    return Math.max(visible - length, Math.min(viewport - visible, offset));
  }
  const { scale } = pose;
  const x = bound(pose.x, g.width, g.columns * pitch.x * scale);
  const lastRow = g.count % g.columns;
  const rows =
    lastRow && x + lastRow * pitch.x * scale < g.width * 0.15
      ? g.rows - 1
      : g.rows;
  return { x, y: bound(pose.y, g.height, rows * pitch.y * scale), scale };
}

export function zoomGrid(
  g: GridLayout,
  pose: GridPose,
  factor: number,
  from: Point,
  to = from,
): GridPose {
  const scale = Math.max(
    Math.min(0.5, g.fit * 0.75),
    Math.min(6, pose.scale * factor),
  );
  return boundGrid(g, {
    scale,
    x: to.x - ((from.x - pose.x) * scale) / pose.scale,
    y: to.y - ((from.y - pose.y) * scale) / pose.scale,
  });
}

export function locate(g: GridLayout, index: number, scale: number): GridPose {
  function center(viewport: number, length: number, coordinate: number) {
    const margin = viewport * 0.02;
    if (length <= viewport - 2 * margin) return (viewport - length) / 2;
    return Math.max(
      viewport - length - margin,
      Math.min(margin, viewport / 2 - coordinate),
    );
  }
  const w = pitch.x * scale,
    h = pitch.y * scale;
  return {
    scale,
    x: center(g.width, g.columns * w, ((index % g.columns) + 0.5) * w),
    y: center(g.height, g.rows * h, (Math.floor(index / g.columns) + 0.5) * h),
  };
}

export function gridWindow(g: GridLayout, { x, y, scale }: GridPose) {
  const w = pitch.x * scale,
    h = pitch.y * scale;
  return {
    left: Math.max(0, Math.floor(-x / w) - 1),
    right: Math.min(g.columns, Math.ceil((g.width - x) / w) + 1),
    top: Math.max(0, Math.floor(-y / h) - 1),
    bottom: Math.min(g.rows, Math.ceil((g.height - y) / h) + 1),
  };
}
