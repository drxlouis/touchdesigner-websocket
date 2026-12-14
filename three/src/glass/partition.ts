/**
 * LEAD NETWORK: cuts the panel into glass pieces with the letters as hard boundaries.
 *
 *  border     a band of rectangular strips (corner squares) inside the outer came
 *  letter     every glyph (offset by half a came so the visible glass is the glyph),
 *             split into 2–4 shards with straight cuts; each counter is opened first
 *             because a glass piece cannot have a hole
 *  background the space between the letters: seeded Voronoi cells clipped to that
 *             space, relaxed with constrained Lloyd iterations, then cleaned up
 *             (slivers / tiny / sharp pieces merged into a neighbour or trimmed)
 *  lead       strips too narrow to cut glass for (morphological opening) are left
 *             uncovered and render as solid lead, like a glazier filling a gap with
 *             came and solder
 */
import { Delaunay } from "d3-delaunay";
import {
  booleanPolygons,
  boundsOverlap,
  circleRing,
  createRandom,
  emptyBounds,
  offsetPaths,
  pointInPolygon,
  pointInRing,
  polygonArea,
  polygonBounds,
  polygonCentroid,
  polygonPerimeter,
  rectRing,
  ringBounds,
  sharpCorners,
  simplifyRing,
  toPath,
  toPaths,
  SCALE,
  type Bounds,
  type IntPath,
  type PanelShape,
  type Polygon,
  type Random,
  type Ring,
  type Vec2,
} from "./geom";
import type { LetterShape } from "./layout";

export type PieceType = "letter" | "background" | "border" | "lead";

export type Piece = {
  /** 1-based; 0 is reserved for lead in the renderer's id map. */
  id: number;
  type: PieceType;
  polygon: Polygon;
  /** Word / letter index for letter shards, -1 otherwise. */
  word: number;
  letter: number;
  area: number;
  centroid: Vec2;
};

export type Partition = {
  panel: PanelShape;
  pieces: Piece[];
  /** Points where three or more pieces meet (solder joints). */
  junctions: Vec2[];
  /** neighbours[i] = ids of the pieces sharing a lead line with pieces[i]. */
  neighbours: number[][];
  stats: Record<string, number>;
};

export type PartitionOptions = {
  leadWidth: number;
  borderWidth: number;
  /** Typical length of a border strip. */
  borderStripLength: number;
  /** Typical size of a background piece. */
  cellSize: number;
  lloydIterations: number;
  /** Smallest interior angle (degrees) a background piece may have. */
  minAngle: number;
  /** Smallest background piece, in lead widths squared. */
  minAreaLeads: number;
  /** Gaps narrower than this many lead widths are filled with lead. */
  thinLeads: number;
  shardsMin: number;
  shardsMax: number;
  seed: number;
};

export const DEFAULT_PARTITION_OPTIONS: PartitionOptions = {
  leadWidth: 0.0075,
  borderWidth: 0.034,
  borderStripLength: 0.16,
  cellSize: 0.075,
  lloydIterations: 4,
  minAngle: 32,
  minAreaLeads: 40,
  thinLeads: 2.2,
  shardsMin: 2,
  shardsMax: 4,
  seed: 7,
};

// ---------------------------------------------------------------------------------
// Point-in-region index (even-odd over many rings, edges bucketed in y bands)

class RegionIndex {
  private readonly bands: Float64Array[] = [];
  private readonly minY: number;
  private readonly bandHeight: number;

  constructor(polygons: readonly Polygon[], bandCount = 96) {
    const bounds = emptyBounds();
    for (const polygon of polygons) ringBounds(polygon[0]!, bounds);
    this.minY = bounds.minY;
    this.bandHeight = Math.max(1e-9, (bounds.maxY - bounds.minY) / bandCount);
    const lists: number[][] = Array.from({ length: bandCount }, () => []);
    for (const polygon of polygons) {
      for (const ring of polygon) {
        for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
          const [x0, y0] = ring[previous]!;
          const [x1, y1] = ring[index]!;
          const first = Math.max(0, Math.floor((Math.min(y0, y1) - this.minY) / this.bandHeight));
          const last = Math.min(bandCount - 1, Math.floor((Math.max(y0, y1) - this.minY) / this.bandHeight));
          for (let band = first; band <= last; band++) lists[band]!.push(x0, y0, x1, y1);
        }
      }
    }
    for (const list of lists) this.bands.push(Float64Array.from(list));
  }

  contains(x: number, y: number) {
    const band = this.bands[Math.floor((y - this.minY) / this.bandHeight)];
    if (!band) return false;
    let inside = false;
    for (let index = 0; index < band.length; index += 4) {
      const x0 = band[index]!;
      const y0 = band[index + 1]!;
      const x1 = band[index + 2]!;
      const y1 = band[index + 3]!;
      if ((y0 > y) !== (y1 > y) && x < ((x1 - x0) * (y - y0)) / (y1 - y0) + x0) inside = !inside;
    }
    return inside;
  }
}

/** Which piece contains a point (uniform grid over piece bounds). */
class PieceIndex {
  private readonly cells: number[][];
  private readonly columns: number;
  private readonly rows: number;

  constructor(private readonly polygons: readonly Polygon[], private readonly bounds: Bounds, size = 64) {
    this.columns = size;
    this.rows = size;
    this.cells = Array.from({ length: size * size }, () => []);
    for (const [index, polygon] of polygons.entries()) {
      const box = polygonBounds(polygon);
      const [c0, r0] = this.cell(box.minX, box.minY);
      const [c1, r1] = this.cell(box.maxX, box.maxY);
      for (let row = r0; row <= r1; row++) {
        for (let column = c0; column <= c1; column++) this.cells[row * size + column]!.push(index);
      }
    }
  }

  private cell(x: number, y: number): [number, number] {
    const column = Math.floor(((x - this.bounds.minX) / (this.bounds.maxX - this.bounds.minX)) * this.columns);
    const row = Math.floor(((y - this.bounds.minY) / (this.bounds.maxY - this.bounds.minY)) * this.rows);
    return [Math.min(this.columns - 1, Math.max(0, column)), Math.min(this.rows - 1, Math.max(0, row))];
  }

  /** Index of the containing polygon, or -1. */
  find(x: number, y: number) {
    if (x < this.bounds.minX || x > this.bounds.maxX || y < this.bounds.minY || y > this.bounds.maxY) return -1;
    const [column, row] = this.cell(x, y);
    for (const index of this.cells[row * this.columns + column]!) {
      if (pointInPolygon(x, y, this.polygons[index]!)) return index;
    }
    return -1;
  }
}

// ---------------------------------------------------------------------------------
// Border

function buildBorder(panel: PanelShape, options: PartitionOptions, random: Random) {
  const width = options.borderWidth;
  const strips: Polygon[] = [];
  const jitteredCuts = (length: number) => {
    const count = Math.max(1, Math.round(length / options.borderStripLength));
    const cuts = [0];
    for (let index = 1; index < count; index++) cuts.push((index + (random() - 0.5) * 0.35) / count);
    cuts.push(1);
    return cuts.map((cut) => cut * length);
  };

  if (panel.kind === "rect") {
    const hx = panel.halfWidth;
    const hy = panel.halfHeight;
    const ix = hx - width;
    const iy = hy - width;
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const) {
      const x0 = sx < 0 ? -hx : ix;
      const y0 = sy < 0 ? -hy : iy;
      strips.push([rectRing(x0, y0, x0 + width, y0 + width)]);
    }
    const horizontal = jitteredCuts(2 * ix);
    for (let index = 0; index + 1 < horizontal.length; index++) {
      const a = -ix + horizontal[index]!;
      const b = -ix + horizontal[index + 1]!;
      strips.push([rectRing(a, iy, b, hy)], [rectRing(a, -hy, b, -iy)]);
    }
    const vertical = jitteredCuts(2 * iy);
    for (let index = 0; index + 1 < vertical.length; index++) {
      const a = -iy + vertical[index]!;
      const b = -iy + vertical[index + 1]!;
      strips.push([rectRing(-hx, a, -ix, b)], [rectRing(ix, a, hx, b)]);
    }
    return { strips, inner: rectRing(-ix, -iy, ix, iy) };
  }

  const outer = panel.radius;
  const inner = outer - width;
  const count = Math.max(8, Math.round((2 * Math.PI * inner) / options.borderStripLength));
  const perStrip = 8;
  const samples = count * perStrip;
  const angle = (index: number) => (index / samples) * Math.PI * 2;
  for (let strip = 0; strip < count; strip++) {
    const ring: Ring = [];
    for (let step = 0; step <= perStrip; step++) {
      const a = angle(strip * perStrip + step);
      ring.push([Math.cos(a) * outer, Math.sin(a) * outer]);
    }
    for (let step = perStrip; step >= 0; step--) {
      const a = angle(strip * perStrip + step);
      ring.push([Math.cos(a) * inner, Math.sin(a) * inner]);
    }
    strips.push([ring]);
  }
  return { strips, inner: circleRing(0, 0, inner, samples) };
}

// ---------------------------------------------------------------------------------
// Straight cuts

type Hit = { t: number; ring: number; tangent: Vec2 };

/** All crossings of the line o + t·d with the polygon's rings, sorted by t. */
function lineHits(polygon: Polygon, o: Vec2, d: Vec2): Hit[] {
  const hits: Hit[] = [];
  for (const [ringIndex, ring] of polygon.entries()) {
    for (let index = 0; index < ring.length; index++) {
      const a = ring[index]!;
      const b = ring[(index + 1) % ring.length]!;
      const ex = b[0] - a[0];
      const ey = b[1] - a[1];
      const denominator = d[0] * ey - d[1] * ex;
      if (Math.abs(denominator) < 1e-14) continue;
      const wx = a[0] - o[0];
      const wy = a[1] - o[1];
      const t = (wx * ey - wy * ex) / denominator;
      const s = (wx * d[1] - wy * d[0]) / denominator;
      if (s < 0 || s >= 1) continue;
      const length = Math.hypot(ex, ey) || 1;
      hits.push({ t, ring: ringIndex, tangent: [ex / length, ey / length] });
    }
  }
  return hits.sort((a, b) => a.t - b.t);
}

/** The inside interval of the line that contains o (t = 0). */
function chordThrough(polygon: Polygon, o: Vec2, d: Vec2): [Hit, Hit] | null {
  const hits = lineHits(polygon, o, d);
  if (hits.length % 2 !== 0) return null;
  for (let index = 0; index + 1 < hits.length; index += 2) {
    if (hits[index]!.t <= 0 && hits[index + 1]!.t >= 0) return [hits[index]!, hits[index + 1]!];
  }
  return null;
}

function insideLength(polygon: Polygon, o: Vec2, d: Vec2) {
  const hits = lineHits(polygon, o, d);
  let length = 0;
  for (let index = 0; index + 1 < hits.length; index += 2) length += hits[index + 1]!.t - hits[index]!.t;
  return length;
}

function randomPointIn(polygon: Polygon, random: Random, tries = 60): Vec2 | null {
  const box = polygonBounds(polygon);
  for (let attempt = 0; attempt < tries; attempt++) {
    const x = box.minX + random() * (box.maxX - box.minX);
    const y = box.minY + random() * (box.maxY - box.minY);
    if (pointInPolygon(x, y, polygon)) return [x, y];
  }
  return null;
}

function thickness(polygon: Polygon) {
  return (2 * polygonArea(polygon)) / Math.max(polygonPerimeter(polygon), 1e-9);
}

/** Thin quad around a chord; subtracting it splits the glass along the chord. */
function knife(a: Vec2, b: Vec2, d: Vec2): Ring {
  const extend = 3e-5;
  const half = 3 / SCALE;
  const n: Vec2 = [-d[1] * half, d[0] * half];
  const a2: Vec2 = [a[0] - d[0] * extend, a[1] - d[1] * extend];
  const b2: Vec2 = [b[0] + d[0] * extend, b[1] + d[1] * extend];
  return [
    [a2[0] - n[0], a2[1] - n[1]],
    [b2[0] - n[0], b2[1] - n[1]],
    [b2[0] + n[0], b2[1] + n[1]],
    [a2[0] + n[0], a2[1] + n[1]],
  ];
}

function withoutCrumbs(polygons: Polygon[]) {
  return polygons.filter((polygon) => polygonArea(polygon) > 1e-9);
}

/** Exact split along a straight line through a point (used to open holes). */
function splitByLine(polygon: Polygon, point: Vec2, d: Vec2): Polygon[] {
  const box = polygonBounds(polygon);
  const reach = 2 * Math.hypot(box.maxX - box.minX, box.maxY - box.minY) + 1;
  const n: Vec2 = [-d[1], d[0]];
  const half = (sign: number): Ring => {
    const ring: Ring = [
      [point[0] - d[0] * reach, point[1] - d[1] * reach],
      [point[0] + d[0] * reach, point[1] + d[1] * reach],
      [point[0] + d[0] * reach + n[0] * reach * sign, point[1] + d[1] * reach + n[1] * reach * sign],
      [point[0] - d[0] * reach + n[0] * reach * sign, point[1] - d[1] * reach + n[1] * reach * sign],
    ];
    return ring;
  };
  const paths = toPaths([polygon]);
  return withoutCrumbs([
    ...booleanPolygons("intersection", paths, [toPath(half(1))]),
    ...booleanPolygons("intersection", paths, [toPath(half(-1))]),
  ]);
}

/** Opens the first hole of a polygon with the shortest straight line through it. */
function splitThroughHole(polygon: Polygon, random: Random): Polygon[] {
  const hole: Polygon = [polygon[1]!];
  let point = polygonCentroid(hole);
  if (!pointInRing(point[0], point[1], hole[0]!)) point = randomPointIn(hole, random, 200) ?? hole[0]![0]!;
  let best: Vec2 = [1, 0];
  let bestLength = Infinity;
  for (let step = 0; step < 12; step++) {
    const angle = (step / 12) * Math.PI + 0.01;
    const d: Vec2 = [Math.cos(angle), Math.sin(angle)];
    const length = insideLength(polygon, point, d);
    if (length < bestLength) {
      bestLength = length;
      best = d;
    }
  }
  return splitByLine(polygon, point, best);
}

type LetterCutContext = {
  stroke: number;
  minShardArea: number;
  minThickness: number;
  random: Random;
};

/**
 * Best straight cut across one stroke: short (≈ stroke width), roughly perpendicular
 * to the outline at both ends and leaving balanced shards. In "hole" mode the cut must
 * run from the first counter to the outside so the shard no longer encloses it.
 */
function bestLetterCut(polygon: Polygon, mode: "hole" | "split", context: LetterCutContext): Polygon[] | null {
  const { random } = context;
  const candidates: { a: Vec2; b: Vec2; d: Vec2; score: number }[] = [];
  const holeCentre = mode === "hole" ? polygonCentroid([polygon[1]!]) : null;
  for (let attempt = 0; attempt < 90; attempt++) {
    let o: Vec2 | null;
    let d: Vec2;
    if (mode === "hole") {
      const hole = polygon[1]!;
      const start = hole[Math.floor(random() * hole.length)]!;
      const outward = Math.atan2(start[1] - holeCentre![1], start[0] - holeCentre![0]) + (random() - 0.5) * 1.4;
      d = [Math.cos(outward), Math.sin(outward)];
      o = [start[0] + d[0] * 2e-4, start[1] + d[1] * 2e-4];
      if (!pointInPolygon(o[0], o[1], polygon)) continue;
    } else {
      o = randomPointIn(polygon, random);
      if (!o) break;
      const angle = random() * Math.PI;
      d = [Math.cos(angle), Math.sin(angle)];
    }
    const chord = chordThrough(polygon, o, d);
    if (!chord) continue;
    const [start, end] = chord;
    if (mode === "hole") {
      const rings = [start.ring, end.ring].sort();
      if (rings[0] !== 0 || rings[1] !== 1) continue;
    } else if (start.ring !== 0 || end.ring !== 0) {
      // Cutting into a counter would not separate the glass.
      continue;
    }
    const length = end.t - start.t;
    const skew = Math.abs(d[0] * start.tangent[0] + d[1] * start.tangent[1])
      + Math.abs(d[0] * end.tangent[0] + d[1] * end.tangent[1]);
    candidates.push({
      a: [o[0] + d[0] * start.t, o[1] + d[1] * start.t],
      b: [o[0] + d[0] * end.t, o[1] + d[1] * end.t],
      d,
      score: length / context.stroke + skew * 1.6 + random() * 0.35,
    });
  }
  candidates.sort((a, b) => a.score - b.score);

  const area = polygonArea(polygon);
  let best: { parts: Polygon[]; score: number } | null = null;
  for (const candidate of candidates.slice(0, 8)) {
    const parts = withoutCrumbs(
      booleanPolygons("difference", toPaths([polygon]), [toPath(knife(candidate.a, candidate.b, candidate.d))]),
    );
    let score = candidate.score;
    if (mode === "hole") {
      if (parts.length !== 1 || parts[0]!.length !== polygon.length - 1) continue;
    } else {
      if (parts.length !== 2) continue;
      const areas = parts.map(polygonArea);
      const smallest = Math.min(...areas);
      if (smallest < Math.max(area * 0.27, context.minShardArea * 0.6)) continue;
      if (parts.some((part) => thickness(part) < context.minThickness)) continue;
      score += Math.abs(Math.log(areas[0]! / areas[1]!)) * 0.5;
    }
    if (!best || score < best.score) best = { parts, score };
  }
  return best?.parts ?? null;
}

function shatterLetter(polygon: Polygon, options: PartitionOptions, random: Random): Polygon[] {
  const area = polygonArea(polygon);
  const context: LetterCutContext = {
    stroke: thickness(polygon),
    minShardArea: (5 * options.leadWidth) ** 2,
    minThickness: options.leadWidth * 1.5,
    random,
  };
  let parts: Polygon[] = [polygon];
  for (let guard = 0; guard < 16; guard++) {
    const index = parts.findIndex((part) => part.length > 1);
    if (index < 0) break;
    const opened = bestLetterCut(parts[index]!, "hole", context) ?? splitThroughHole(parts[index]!, random);
    parts.splice(index, 1, ...opened);
  }
  const span = Math.max(0, options.shardsMax - options.shardsMin);
  const wanted = options.shardsMin + Math.floor(random() * (span + 1));
  const target = Math.max(1, Math.min(wanted, Math.floor(area / context.minShardArea)));
  for (let guard = 0; parts.length < target && guard < 8; guard++) {
    let largest = 0;
    for (let index = 1; index < parts.length; index++) {
      if (polygonArea(parts[index]!) > polygonArea(parts[largest]!)) largest = index;
    }
    const split = bestLetterCut(parts[largest]!, "split", context);
    if (!split) break;
    parts.splice(largest, 1, ...split);
  }
  return parts;
}

// ---------------------------------------------------------------------------------
// Background

type RingPath = { path: IntPath; bounds: Bounds };

function ringPathsOf(polygons: readonly Polygon[]): RingPath[] {
  return polygons.flatMap((polygon) => polygon.map((ring) => ({ path: toPath(ring), bounds: ringBounds(ring) })));
}

/** cell ∩ region, only feeding Clipper the rings that can touch the cell. */
function intersectLocal(cell: Ring, region: readonly RingPath[]) {
  const bounds = ringBounds(cell);
  const clip = region.filter((ring) => boundsOverlap(ring.bounds, bounds)).map((ring) => ring.path);
  if (clip.length === 0) return [];
  return withoutCrumbs(booleanPolygons("intersection", [toPath(cell)], clip));
}

function scatterSeeds(region: RegionIndex, bounds: Bounds, area: number, options: PartitionOptions, random: Random) {
  const target = Math.max(1, Math.round(area / (options.cellSize * options.cellSize)));
  const radius = options.cellSize * 0.72;
  const seeds: Vec2[] = [];
  const cellSize = radius / Math.SQRT2;
  const columns = Math.ceil((bounds.maxX - bounds.minX) / cellSize) + 1;
  const grid = new Map<number, Vec2>();
  const key = (x: number, y: number) =>
    Math.floor((y - bounds.minY) / cellSize) * columns + Math.floor((x - bounds.minX) / cellSize);
  for (let attempt = 0; attempt < target * 60 && seeds.length < target * 1.3; attempt++) {
    const x = bounds.minX + random() * (bounds.maxX - bounds.minX);
    const y = bounds.minY + random() * (bounds.maxY - bounds.minY);
    if (!region.contains(x, y)) continue;
    const gx = Math.floor((x - bounds.minX) / cellSize);
    const gy = Math.floor((y - bounds.minY) / cellSize);
    let free = true;
    for (let dy = -2; dy <= 2 && free; dy++) {
      for (let dx = -2; dx <= 2 && free; dx++) {
        const other = grid.get((gy + dy) * columns + gx + dx);
        if (other && (other[0] - x) ** 2 + (other[1] - y) ** 2 < radius * radius) free = false;
      }
    }
    if (!free) continue;
    const seed: Vec2 = [x, y];
    seeds.push(seed);
    grid.set(key(x, y), seed);
  }
  return seeds;
}

function voronoiCells(seeds: Vec2[], bounds: Bounds): (Ring | null)[] {
  const voronoi = Delaunay.from(seeds).voronoi([bounds.minX, bounds.minY, bounds.maxX, bounds.maxY]);
  return seeds.map((_, index) => {
    const cell = voronoi.cellPolygon(index) as Vec2[] | null;
    if (!cell || cell.length < 4) return null;
    return cell.slice(0, -1).map(([x, y]) => [x, y] as Vec2);
  });
}

/** Constrained Lloyd relaxation: seeds move to the centroid of their clipped cell. */
function relax(seeds: Vec2[], region: readonly RingPath[], index: RegionIndex, bounds: Bounds, iterations: number, random: Random) {
  let current = seeds;
  for (let iteration = 0; iteration < iterations; iteration++) {
    const cells = voronoiCells(current, bounds);
    current = current.map((seed, seedIndex) => {
      const cell = cells[seedIndex];
      const parts = cell ? intersectLocal(cell, region) : [];
      if (parts.length === 0) {
        for (let attempt = 0; attempt < 50; attempt++) {
          const x = bounds.minX + random() * (bounds.maxX - bounds.minX);
          const y = bounds.minY + random() * (bounds.maxY - bounds.minY);
          if (index.contains(x, y)) return [x, y] as Vec2;
        }
        return seed;
      }
      let largest = parts[0]!;
      for (const part of parts) if (polygonArea(part) > polygonArea(largest)) largest = part;
      const centroid = polygonCentroid(largest);
      return index.contains(centroid[0], centroid[1]) ? centroid : seed;
    });
  }
  return current;
}

type Work = {
  polygon: Polygon;
  area: number;
  perimeter: number;
  bounds: Bounds;
  alive: boolean;
};

function makeWork(polygon: Polygon): Work {
  return {
    polygon,
    area: polygonArea(polygon),
    perimeter: polygonPerimeter(polygon),
    bounds: polygonBounds(polygon),
    alive: true,
  };
}

type Limits = { minArea: number; minThickness: number; minAngle: number; maxArea: number; simplify: number };

function problemOf(work: Work, limits: Limits) {
  const corners = sharpCorners(simplifyRing(work.polygon[0]!, limits.simplify), limits.minAngle);
  const small = work.area < limits.minArea;
  const thin = (2 * work.area) / work.perimeter < limits.minThickness;
  return small || thin || corners.length > 0 ? { small, thin, corners } : null;
}

/** Merges bad background pieces into the neighbour they share the most lead with. */
function cleanBackground(input: Polygon[], limits: Limits, leadWidth: number) {
  const works = input.map(makeWork);
  const owners = new Map<string, Set<number>>();
  const keysOf = (polygon: Polygon) => polygon[0]!.map(([x, y]) => `${Math.round(x * SCALE)},${Math.round(y * SCALE)}`);
  const register = (index: number) => {
    for (const key of keysOf(works[index]!.polygon)) {
      let set = owners.get(key);
      if (!set) owners.set(key, (set = new Set()));
      set.add(index);
    }
  };
  works.forEach((_, index) => register(index));
  const neighboursOf = (index: number) => {
    const result = new Set<number>();
    for (const key of keysOf(works[index]!.polygon)) {
      for (const other of owners.get(key) ?? []) if (other !== index && works[other]!.alive) result.add(other);
    }
    // Neighbours that only touch along an edge (no shared vertex) are found by bounds.
    for (const [other, work] of works.entries()) {
      if (other !== index && work.alive && !result.has(other) && boundsOverlap(work.bounds, works[index]!.bounds, 1e-5)) {
        result.add(other);
      }
    }
    return result;
  };

  let merges = 0;
  for (let pass = 0; pass < 6; pass++) {
    let changed = false;
    const order = works.map((_, index) => index).sort((a, b) => works[a]!.area - works[b]!.area);
    for (const index of order) {
      const work = works[index]!;
      if (!work.alive) continue;
      const problem = problemOf(work, limits);
      if (!problem) continue;
      const candidates = neighboursOf(index);
      // Neighbours across the edges that form a sharp corner are preferred.
      const preferred = new Set<number>();
      for (const corner of problem.corners) {
        for (const direction of [corner.toPrevious, corner.toNext]) {
          const other = direction === corner.toPrevious ? corner.toNext : corner.toPrevious;
          let nx = -direction[1];
          let ny = direction[0];
          if (nx * other[0] + ny * other[1] > 0) {
            nx = -nx;
            ny = -ny;
          }
          const px = corner.point[0] + direction[0] * leadWidth * 1.5 + nx * leadWidth * 0.4;
          const py = corner.point[1] + direction[1] * leadWidth * 1.5 + ny * leadWidth * 0.4;
          for (const candidate of candidates) {
            if (pointInPolygon(px, py, works[candidate]!.polygon)) preferred.add(candidate);
          }
        }
      }
      let best: { other: number; merged: Polygon; score: number } | null = null;
      for (const other of candidates) {
        const target = works[other]!;
        const areaLimit = problem.small ? limits.maxArea * 1.5 : limits.maxArea;
        if (work.area + target.area > areaLimit) continue;
        const merged = booleanPolygons("union", toPaths([work.polygon, target.polygon]));
        if (merged.length !== 1 || merged[0]!.length !== 1) continue;
        const shared = (work.perimeter + target.perimeter - polygonPerimeter(merged[0]!)) / 2;
        if (shared < leadWidth * 1.2) continue;
        let score = shared * (preferred.has(other) ? 4 : 1);
        if (problemOf(makeWork(merged[0]!), limits)) score *= 0.5;
        if (!best || score > best.score) best = { other, merged: merged[0]!, score };
      }
      if (!best) continue;
      works[best.other]!.alive = false;
      works[index] = makeWork(best.merged);
      register(index);
      merges++;
      changed = true;
    }
    if (!changed) break;
  }
  return { pieces: works.filter((work) => work.alive).map((work) => work.polygon), merges };
}

/** Trims sharp tips that could not be merged away; the tips become solder (lead). */
function trimSharpTips(polygon: Polygon, limits: Limits, leadWidth: number) {
  const lead: Polygon[] = [];
  let current = polygon;
  for (let guard = 0; guard < 6; guard++) {
    const corner = sharpCorners(simplifyRing(current[0]!, limits.simplify), limits.minAngle)[0];
    if (!corner) break;
    const bx = corner.toPrevious[0] + corner.toNext[0];
    const by = corner.toPrevious[1] + corner.toNext[1];
    const length = Math.hypot(bx, by) || 1;
    const b: Vec2 = [bx / length, by / length];
    const n: Vec2 = [-b[1], b[0]];
    const depth = Math.min(leadWidth * 8, (leadWidth * 1.6) / (2 * Math.tan(Math.max(corner.angle, 0.05) / 2)));
    const reach = Math.max(depth * 1.5, leadWidth * 3);
    const v = corner.point;
    const tip: Ring = [
      [v[0] - b[0] * reach - n[0] * reach, v[1] - b[1] * reach - n[1] * reach],
      [v[0] + b[0] * depth - n[0] * reach, v[1] + b[1] * depth - n[1] * reach],
      [v[0] + b[0] * depth + n[0] * reach, v[1] + b[1] * depth + n[1] * reach],
      [v[0] - b[0] * reach + n[0] * reach, v[1] - b[1] * reach + n[1] * reach],
    ];
    const paths = toPaths([current]);
    const rest = withoutCrumbs(booleanPolygons("difference", paths, [toPath(tip)]));
    if (rest.length === 0) break;
    rest.sort((a, c) => polygonArea(c) - polygonArea(a));
    lead.push(...withoutCrumbs(booleanPolygons("intersection", paths, [toPath(tip)])), ...rest.slice(1));
    current = rest[0]!;
  }
  return { polygon: current, lead };
}

// ---------------------------------------------------------------------------------

export function buildPartition(panel: PanelShape, letters: readonly LetterShape[], options: PartitionOptions): Partition {
  const started = performance.now();
  const random = createRandom(options.seed * 7919 + 13);
  const lead = options.leadWidth;
  const stats: Record<string, number> = {};

  // Border strips and the inner region they enclose.
  const border = buildBorder(panel, options, random);
  const innerPath = toPath(border.inner);

  // Letters, grown by half a came so the visible glass keeps the glyph's shape.
  const letterPieces: { polygon: Polygon; word: number; letter: number }[] = [];
  const letterPaths: IntPath[] = [];
  for (const [letterIndex, letter] of letters.entries()) {
    const grown = offsetPaths(toPaths(letter.polygons), lead / 2);
    const clipped = withoutCrumbs(booleanPolygons("intersection", grown, [innerPath]));
    for (const component of clipped) {
      letterPaths.push(...toPaths([component]));
      for (const shard of shatterLetter(component, options, random)) {
        letterPieces.push({ polygon: shard, word: letter.word, letter: letterIndex });
      }
    }
  }
  stats.letterTime = performance.now() - started;

  // Background region, split into cuttable glass and too-thin gaps (lead fill).
  const mark = (name: string) => { stats[name] = performance.now() - started; };
  const background = booleanPolygons("difference", [innerPath], letterPaths);
  mark("tDifference");
  const backgroundPaths = toPaths(background);
  const radius = (options.thinLeads * lead) / 2;
  const opened = offsetPaths(offsetPaths(backgroundPaths, -radius), radius);
  mark("tOpen");
  const glassRegion = withoutCrumbs(booleanPolygons("intersection", opened, backgroundPaths));
  mark("tOpenIntersect");
  // Whatever no piece covers (thin gaps, trimmed tips, crumbs) is filled with lead by
  // the renderer, so the lead fill never has to be computed as polygons.
  const leadFill: Polygon[] = [];
  mark("tLeadFill");
  const tinyArea = (4 * lead) ** 2;
  const cuttable = glassRegion.filter((polygon) => {
    if (polygonArea(polygon) >= tinyArea) return true;
    leadFill.push(polygon);
    return false;
  });

  const regionBounds = ringBounds(border.inner);
  const regionIndex = new RegionIndex(cuttable);
  const regionRings = ringPathsOf(cuttable);
  const regionArea = cuttable.reduce((sum, polygon) => sum + polygonArea(polygon), 0);
  let seeds = scatterSeeds(regionIndex, regionBounds, regionArea, options, random);
  seeds = relax(seeds, regionRings, regionIndex, regionBounds, options.lloydIterations, random);
  stats.seeds = seeds.length;
  mark("tLloyd");

  let cells: Polygon[] = [];
  if (seeds.length >= 2) {
    for (const cell of voronoiCells(seeds, regionBounds)) {
      if (cell) cells.push(...intersectLocal(cell, regionRings));
    }
  } else {
    cells = [...cuttable];
  }
  mark("tCells");
  // Glass cannot have holes: split every piece that surrounds a letter or a gap.
  const holeFree: Polygon[] = [];
  const queue = [...cells];
  for (let guard = 0; queue.length > 0 && guard < 20000; guard++) {
    const polygon = queue.pop()!;
    if (polygon.length > 1) queue.push(...splitThroughHole(polygon, random));
    else holeFree.push(polygon);
  }
  stats.voronoiTime = performance.now() - started - stats.letterTime;

  const limits: Limits = {
    minArea: options.minAreaLeads * lead * lead,
    minThickness: lead * 2.2,
    minAngle: (options.minAngle * Math.PI) / 180,
    maxArea: options.cellSize * options.cellSize * 2.6,
    simplify: lead * 0.3,
  };
  const cleaned = cleanBackground(holeFree, limits, lead);
  stats.merges = cleaned.merges;
  const backgroundPieces: Polygon[] = [];
  for (const polygon of cleaned.pieces) {
    if (polygonArea(polygon) < tinyArea) {
      leadFill.push(polygon);
      continue;
    }
    const trimmed = trimSharpTips(polygon, limits, lead);
    backgroundPieces.push(trimmed.polygon);
    leadFill.push(...trimmed.lead);
  }

  // Assemble the piece list.
  const pieces: Piece[] = [];
  const add = (type: PieceType, polygon: Polygon, word = -1, letter = -1) => {
    pieces.push({
      id: pieces.length + 1,
      type,
      polygon,
      word,
      letter,
      area: polygonArea(polygon),
      centroid: polygonCentroid(polygon),
    });
  };
  for (const strip of border.strips) add("border", strip);
  for (const shard of letterPieces) add("letter", shard.polygon, shard.word, shard.letter);
  for (const polygon of backgroundPieces) add("background", polygon);

  const { junctions, neighbours } = findJunctions(panel, pieces, lead);
  stats.pieces = pieces.filter((piece) => piece.type !== "lead").length;
  stats.letterShards = letterPieces.length;
  stats.backgroundPieces = backgroundPieces.length;
  stats.trimmedTips = leadFill.length;
  stats.junctions = junctions.length;
  stats.totalTime = performance.now() - started;
  return { panel, pieces, junctions, neighbours, stats };
}

/**
 * Solder joints: piece corners where probes in a small circle see three or more
 * different regions (pieces, or uncovered = lead / outside). Also collects neighbours.
 */
function findJunctions(panel: PanelShape, pieces: readonly Piece[], lead: number) {
  const bounds = emptyBounds();
  for (const piece of pieces) ringBounds(piece.polygon[0]!, bounds);
  bounds.minX -= lead;
  bounds.minY -= lead;
  bounds.maxX += lead;
  bounds.maxY += lead;
  const index = new PieceIndex(pieces.map((piece) => piece.polygon), bounds);
  const regionAt = (x: number, y: number) => {
    const found = index.find(x, y);
    if (found < 0) return -1;
    return pieces[found]!.id;
  };

  // Vertices of different pieces that (nearly) coincide are joint candidates. Pieces
  // are clipped independently, so a shared point may differ by a rounding unit.
  const cell = lead * 0.05;
  const owners = new Map<string, Set<number>>();
  const points = new Map<string, Vec2>();
  const keyOf = (x: number, y: number) => `${Math.round(x / cell)},${Math.round(y / cell)}`;
  for (const piece of pieces) {
    for (const ring of piece.polygon) {
      for (const [x, y] of ring) {
        const key = keyOf(x, y);
        let set = owners.get(key);
        if (!set) {
          owners.set(key, (set = new Set()));
          points.set(key, [x, y]);
        }
        set.add(piece.id);
      }
    }
  }
  const nearbyOwners = (x: number, y: number) => {
    const cx = Math.round(x / cell);
    const cy = Math.round(y / cell);
    const result = new Set<number>();
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        for (const id of owners.get(`${cx + dx},${cy + dy}`) ?? []) result.add(id);
      }
    }
    return result;
  };

  const junctions: Vec2[] = [];
  const probe = lead * 0.45;
  const directions = Array.from({ length: 16 }, (_, step) => {
    const angle = (step / 16) * Math.PI * 2 + 0.13;
    return [Math.cos(angle) * probe, Math.sin(angle) * probe] as Vec2;
  });
  const typeOf = new Map(pieces.map((piece) => [piece.id, piece.type]));
  for (const [x, y] of points.values()) {
    const set = nearbyOwners(x, y);
    if (set.size < 2) continue;
    if (set.size === 2) {
      const types = [...set].map((id) => typeOf.get(id)).sort().join();
      // A letter outline vertex shared with the background is not a joint.
      if (types === "background,letter") continue;
    }
    const seen = new Set<number>();
    for (const [dx, dy] of directions) seen.add(regionAt(x + dx, y + dy));
    if (seen.size < 3) continue;
    if (panelOutside(panel, x, y, lead)) continue;
    if (junctions.some(([jx, jy]) => (jx - x) ** 2 + (jy - y) ** 2 < (lead * 1.4) ** 2)) continue;
    junctions.push([x, y]);
  }

  const neighbours = pieces.map((piece) => {
    const found = new Set<number>();
    const ring = piece.polygon[0]!;
    const orientation = Math.sign(ring.reduce((sum, point, i) => {
      const next = ring[(i + 1) % ring.length]!;
      return sum + point[0] * next[1] - next[0] * point[1];
    }, 0)) || 1;
    const stride = Math.max(1, Math.floor(ring.length / 40));
    for (let i = 0; i < ring.length; i += stride) {
      const a = ring[i]!;
      const b = ring[(i + 1) % ring.length]!;
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length < 1e-6) continue;
      // Outward normal of a counter-clockwise ring is (dy, -dx).
      const nx = ((b[1] - a[1]) / length) * orientation;
      const ny = (-(b[0] - a[0]) / length) * orientation;
      const other = index.find((a[0] + b[0]) / 2 + nx * lead * 0.6, (a[1] + b[1]) / 2 + ny * lead * 0.6);
      if (other >= 0 && pieces[other]!.id !== piece.id) found.add(pieces[other]!.id);
    }
    return [...found];
  });
  return { junctions, neighbours };
}

function panelOutside(panel: PanelShape, x: number, y: number, margin: number) {
  if (panel.kind === "circle") return Math.hypot(x, y) > panel.radius + margin;
  return Math.abs(x) > panel.halfWidth + margin || Math.abs(y) > panel.halfHeight + margin;
}
