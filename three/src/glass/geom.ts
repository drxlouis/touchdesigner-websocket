/**
 * Shared 2D geometry: polygon types, Clipper (integer) boolean ops / offsets and the
 * small float helpers the layout and partition stages need.
 *
 * Coordinates are "panel units": y up, 1 unit = the height of the screen.
 */
import ClipperLib from "clipper-lib";

export type Vec2 = [number, number];
export type Ring = Vec2[];
/** Outer ring first, then holes. */
export type Polygon = Ring[];

export type IntPoint = ClipperLib.IntPoint;
export type IntPath = IntPoint[];

/** Clipper works on integers: 1 panel unit = SCALE integer units. */
export const SCALE = 1e6;
const ARC_TOLERANCE = 0.00012 * SCALE;

export type PanelShape =
  | { kind: "rect"; halfWidth: number; halfHeight: number }
  | { kind: "circle"; radius: number };

export type Bounds = { minX: number; minY: number; maxX: number; maxY: number };

// ---------------------------------------------------------------------------------
// Clipper conversion and boolean operations

export function toPath(ring: Ring): IntPath {
  return ring.map(([x, y]) => ({ X: Math.round(x * SCALE), Y: Math.round(y * SCALE) }));
}

export function toPaths(polygons: readonly Polygon[]): IntPath[] {
  return polygons.flatMap((polygon) => polygon.map(toPath));
}

export function fromPath(path: IntPath): Ring {
  return path.map((point) => [point.X / SCALE, point.Y / SCALE]);
}

/** Flattens a PolyTree into polygons (outer + its direct holes; islands become new polygons). */
export function treeToPolygons(tree: ClipperLib.PolyTree): Polygon[] {
  const polygons: Polygon[] = [];
  const visitOuter = (node: ClipperLib.PolyNode) => {
    const polygon: Polygon = [fromPath(node.Contour())];
    for (const hole of node.Childs()) {
      polygon.push(fromPath(hole.Contour()));
      for (const island of hole.Childs()) visitOuter(island);
    }
    polygons.push(polygon);
  };
  for (const node of tree.Childs()) visitOuter(node);
  return polygons;
}

export type BooleanOp = "union" | "intersection" | "difference" | "xor";

const CLIP_TYPES: Record<BooleanOp, ClipperLib.ClipType> = {
  union: ClipperLib.ClipType.ctUnion,
  intersection: ClipperLib.ClipType.ctIntersection,
  difference: ClipperLib.ClipType.ctDifference,
  xor: ClipperLib.ClipType.ctXor,
};

function makeClipper(subject: IntPath[], clip: IntPath[]) {
  const clipper = new ClipperLib.Clipper();
  clipper.StrictlySimple = true;
  if (subject.length > 0) clipper.AddPaths(subject, ClipperLib.PolyType.ptSubject, true);
  if (clip.length > 0) clipper.AddPaths(clip, ClipperLib.PolyType.ptClip, true);
  return clipper;
}

/** Boolean op on integer paths (non-zero fill), returned as flat paths. */
export function booleanPaths(op: BooleanOp, subject: IntPath[], clip: IntPath[] = []): IntPath[] {
  const solution: IntPath[] = [];
  makeClipper(subject, clip).Execute(
    CLIP_TYPES[op],
    solution,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero,
  );
  return solution;
}

/** Boolean op on integer paths, returned as polygons with holes. */
export function booleanPolygons(op: BooleanOp, subject: IntPath[], clip: IntPath[] = []): Polygon[] {
  const tree = new ClipperLib.PolyTree();
  makeClipper(subject, clip).Execute(
    CLIP_TYPES[op],
    tree,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero,
  );
  return treeToPolygons(tree);
}

/** Rounded offset of closed paths by `delta` panel units (negative shrinks). */
export function offsetPaths(paths: IntPath[], delta: number): IntPath[] {
  const offset = new ClipperLib.ClipperOffset(2, ARC_TOLERANCE);
  offset.AddPaths(paths, ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
  const solution: IntPath[] = [];
  offset.Execute(solution, delta * SCALE);
  return solution;
}

// ---------------------------------------------------------------------------------
// Float polygon helpers

export function ringSignedArea(ring: Ring) {
  let area = 0;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    area += ring[previous]![0] * ring[index]![1] - ring[index]![0] * ring[previous]![1];
  }
  return area / 2;
}

export function polygonArea(polygon: Polygon) {
  let area = 0;
  for (const [index, ring] of polygon.entries()) {
    area += index === 0 ? Math.abs(ringSignedArea(ring)) : -Math.abs(ringSignedArea(ring));
  }
  return area;
}

export function ringPerimeter(ring: Ring) {
  let length = 0;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    length += Math.hypot(ring[index]![0] - ring[previous]![0], ring[index]![1] - ring[previous]![1]);
  }
  return length;
}

export function polygonPerimeter(polygon: Polygon) {
  return polygon.reduce((sum, ring) => sum + ringPerimeter(ring), 0);
}

/** Area centroid of a polygon with holes. */
export function polygonCentroid(polygon: Polygon): Vec2 {
  let area = 0;
  let cx = 0;
  let cy = 0;
  for (const [ringIndex, ring] of polygon.entries()) {
    const sign = ringIndex === 0 ? 1 : -1;
    const orientation = Math.sign(ringSignedArea(ring)) || 1;
    for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
      const [x0, y0] = ring[previous]!;
      const [x1, y1] = ring[index]!;
      const cross = (x0 * y1 - x1 * y0) * orientation * sign;
      area += cross;
      cx += (x0 + x1) * cross;
      cy += (y0 + y1) * cross;
    }
  }
  if (Math.abs(area) < 1e-14) {
    const ring = polygon[0]!;
    return [
      ring.reduce((sum, point) => sum + point[0], 0) / ring.length,
      ring.reduce((sum, point) => sum + point[1], 0) / ring.length,
    ];
  }
  return [cx / (3 * area), cy / (3 * area)];
}

export function ringBounds(ring: Ring, bounds: Bounds = emptyBounds()): Bounds {
  for (const [x, y] of ring) {
    if (x < bounds.minX) bounds.minX = x;
    if (y < bounds.minY) bounds.minY = y;
    if (x > bounds.maxX) bounds.maxX = x;
    if (y > bounds.maxY) bounds.maxY = y;
  }
  return bounds;
}

export function polygonBounds(polygon: Polygon): Bounds {
  return ringBounds(polygon[0]!);
}

export function emptyBounds(): Bounds {
  return { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
}

export function boundsOverlap(a: Bounds, b: Bounds, margin = 0) {
  return a.minX <= b.maxX + margin && b.minX <= a.maxX + margin
    && a.minY <= b.maxY + margin && b.minY <= a.maxY + margin;
}

export function pointInRing(x: number, y: number, ring: Ring) {
  let inside = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const [xi, yi] = ring[index]!;
    const [xj, yj] = ring[previous]!;
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function pointInPolygon(x: number, y: number, polygon: Polygon) {
  if (!pointInRing(x, y, polygon[0]!)) return false;
  for (let index = 1; index < polygon.length; index++) {
    if (pointInRing(x, y, polygon[index]!)) return false;
  }
  return true;
}

/** Ramer–Douglas–Peucker simplification of a closed ring. */
export function simplifyRing(ring: Ring, tolerance: number): Ring {
  if (ring.length < 5) return ring;
  // Split the closed ring at its two most distant points.
  let far = 0;
  let farDistance = -1;
  for (const [index, point] of ring.entries()) {
    const distance = (point[0] - ring[0]![0]) ** 2 + (point[1] - ring[0]![1]) ** 2;
    if (distance > farDistance) {
      farDistance = distance;
      far = index;
    }
  }
  const keep = new Uint8Array(ring.length);
  keep[0] = 1;
  keep[far] = 1;
  const stack: [number, number][] = [[0, far], [far, ring.length]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    const a = ring[start]!;
    const b = ring[end % ring.length]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const length = Math.hypot(dx, dy) || 1e-12;
    let worst = -1;
    let worstDistance = tolerance;
    for (let index = start + 1; index < end; index++) {
      const point = ring[index]!;
      const distance = Math.abs((point[0] - a[0]) * dy - (point[1] - a[1]) * dx) / length;
      if (distance > worstDistance) {
        worstDistance = distance;
        worst = index;
      }
    }
    if (worst >= 0) {
      keep[worst] = 1;
      stack.push([start, worst], [worst, end]);
    }
  }
  return ring.filter((_, index) => keep[index] === 1);
}

export type SharpCorner = { index: number; point: Vec2; angle: number; toPrevious: Vec2; toNext: Vec2 };

/** Convex corners of a (simplified) outer ring whose interior angle is below `limit` rad. */
export function sharpCorners(ring: Ring, limit: number): SharpCorner[] {
  const orientation = Math.sign(ringSignedArea(ring)) || 1;
  const corners: SharpCorner[] = [];
  for (let index = 0; index < ring.length; index++) {
    const point = ring[index]!;
    const previous = ring[(index + ring.length - 1) % ring.length]!;
    const next = ring[(index + 1) % ring.length]!;
    const ax = previous[0] - point[0];
    const ay = previous[1] - point[1];
    const bx = next[0] - point[0];
    const by = next[1] - point[1];
    const la = Math.hypot(ax, ay);
    const lb = Math.hypot(bx, by);
    if (la < 1e-9 || lb < 1e-9) continue;
    // Convex if the turn previous -> point -> next follows the ring orientation.
    const turn = (point[0] - previous[0]) * (next[1] - point[1]) - (point[1] - previous[1]) * (next[0] - point[0]);
    if (turn * orientation <= 0) continue;
    const angle = Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb))));
    if (angle < limit) {
      corners.push({ index, point, angle, toPrevious: [ax / la, ay / la], toNext: [bx / lb, by / lb] });
    }
  }
  return corners;
}

export function minimumCornerAngle(ring: Ring) {
  const corners = sharpCorners(ring, Math.PI);
  return corners.reduce((minimum, corner) => Math.min(minimum, corner.angle), Math.PI);
}

/** Regular polygon approximation of a circle. */
export function circleRing(cx: number, cy: number, radius: number, segments: number): Ring {
  return Array.from({ length: segments }, (_, index) => {
    const angle = (index / segments) * Math.PI * 2;
    return [cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius] as Vec2;
  });
}

export function rectRing(minX: number, minY: number, maxX: number, maxY: number): Ring {
  return [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]];
}

/** Signed distance to the panel outline (negative inside). */
export function panelDistance(panel: PanelShape, x: number, y: number) {
  if (panel.kind === "circle") return Math.hypot(x, y) - panel.radius;
  const dx = Math.abs(x) - panel.halfWidth;
  const dy = Math.abs(y) - panel.halfHeight;
  return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0);
}

export function panelBounds(panel: PanelShape): Bounds {
  const hx = panel.kind === "circle" ? panel.radius : panel.halfWidth;
  const hy = panel.kind === "circle" ? panel.radius : panel.halfHeight;
  return { minX: -hx, minY: -hy, maxX: hx, maxY: hy };
}

// ---------------------------------------------------------------------------------
// Deterministic randomness

export function hashString(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** mulberry32: small, fast, seeded PRNG returning [0, 1). */
export function createRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export type Random = ReturnType<typeof createRandom>;
