struct Descriptor {
  lo: vec4u,
  hi: vec4u,
}
struct Parameters {
  countA: u32,
  countB: u32,
  tilesA: u32,
  tilesB: u32,
}

@group(0) @binding(0) var<storage, read> descriptorsA: array<Descriptor>;
@group(0) @binding(1) var<storage, read> descriptorsB: array<Descriptor>;
@group(0) @binding(2) var<storage, read_write> partial: array<vec2u>;
@group(0) @binding(3) var<storage, read_write> neighbors: array<vec2u>;
@group(0) @binding(4) var<uniform> params: Parameters;

const TILE = 32u;
const PITCH = 33u;
const MISSING = 0xffffffffu;
var<workgroup> tileA: array<Descriptor, TILE>;
var<workgroup> tileB: array<Descriptor, TILE>;
// Padding keeps row and column reductions from contending for the same banks.
var<workgroup> distances: array<u32, TILE * PITCH>;

fn hamming(a: Descriptor, b: Descriptor) -> u32 {
  let counts = countOneBits(a.lo ^ b.lo) + countOneBits(a.hi ^ b.hi);
  return counts.x + counts.y + counts.z + counts.w;
}

fn add(pair: vec2u, value: u32) -> vec2u {
  return vec2u(min(pair.x, value), min(pair.y, max(pair.x, value)));
}

@compute @workgroup_size(16, 16)
fn matchTiles(
  @builtin(workgroup_id) tile: vec3u,
  @builtin(local_invocation_id) lane: vec3u,
  @builtin(local_invocation_index) index: u32,
) {
  let startA = tile.x * TILE;
  let startB = tile.y * TILE;
  if (index < TILE) {
    if (startA + index < params.countA) {
      tileA[index] = descriptorsA[startA + index];
    }
    if (startB + index < params.countB) {
      tileB[index] = descriptorsB[startB + index];
    }
  }
  workgroupBarrier();

  let x = lane.x * 2u;
  let y = lane.y * 2u;
  let a0 = tileA[x];
  let a1 = tileA[x + 1u];
  let b0 = tileB[y];
  let b1 = tileB[y + 1u];
  distances[y * PITCH + x] = hamming(a0, b0);
  distances[y * PITCH + x + 1u] = hamming(a1, b0);
  distances[(y + 1u) * PITCH + x] = hamming(a0, b1);
  distances[(y + 1u) * PITCH + x + 1u] = hamming(a1, b1);
  workgroupBarrier();

  // Store tile-local top pairs separately for both directions. Distances occupy
  // the high bits so equal distances are ordered by descriptor index.
  if (index < TILE && startA + index < params.countA) {
    var pair = vec2u(MISSING);
    let limit = min(TILE, params.countB - startB);
    for (var j = 0u; j < limit; j++) {
      pair = add(pair, (distances[j * PITCH + index] << 23u) | (startB + j));
    }
    partial[tile.y * params.countA + startA + index] = pair;
  }
  if (index >= TILE && index < 2u * TILE && startB + index - TILE < params.countB) {
    let row = index - TILE;
    var pair = vec2u(MISSING);
    let limit = min(TILE, params.countA - startA);
    for (var j = 0u; j < limit; j++) {
      pair = add(pair, (distances[row * PITCH + j] << 23u) | (startA + j));
    }
    let offset = params.tilesB * params.countA;
    partial[offset + tile.x * params.countB + startB + row] = pair;
  }
}

@compute @workgroup_size(64)
fn mergeTiles(@builtin(global_invocation_id) lane: vec3u) {
  let index = lane.x;
  if (index >= params.countA + params.countB) {
    return;
  }

  let forward = index < params.countA;
  let query = select(index - params.countA, index, forward);
  let tiles = select(params.tilesA, params.tilesB, forward);
  let stride = select(params.countB, params.countA, forward);
  let offset = select(params.tilesB * params.countA, 0u, forward);
  var pair = vec2u(MISSING);
  for (var tile = 0u; tile < tiles; tile++) {
    let candidate = partial[offset + tile * stride + query];
    pair = add(add(pair, candidate.x), candidate.y);
  }
  neighbors[index] = pair;
}
