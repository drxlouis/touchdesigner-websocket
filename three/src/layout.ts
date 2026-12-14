/**
 * Organic stained-glass layout that reacts to the words themselves.
 *
 * Every shard is the cell of an anisotropic, weighted Voronoi diagram: a word site
 * stretches its cell along its own axis in proportion to the length of the word
 * (long terms get long, wide shards; short terms compact ones), and its weight gives
 * it the area its letters need. Small decorative filler shards fill the gaps. Cells
 * are relaxed (weighted Lloyd) so the window stays balanced, and re-balance every
 * time a word is added. Lead lines may curve gently, like Tiffany glass.
 */

export type Point = { x: number; y: number };
export type HalfSize = { x: number; y: number };

export type LayoutSite = {
  /** Stable id ("w3" = word 3, "f2" = filler 2) used for colors and animation. */
  id: string;
  kind: "word" | "filler";
  x: number;
  y: number;
  /** Weight (squared distance units); bigger = larger cell. */
  weight: number;
  /** Elongation of the cell along `angle` (1 = round). */
  aspect: number;
  /** Direction of the cell's long axis (radians). */
  angle: number;
  /** Relative area this shard aims for (balanced over time, remembered per shard). */
  share: number;
  /** The term the shape was balanced for; a different term resets the shape. */
  term: string;
};

export type Layout = {
  sites: LayoutSite[];
  halfSize: HalfSize;
};

export const MAX_FILLERS = 18;
/** Letters may be stretched this much on average; cells are shaped for it. */
const PREFERRED_LETTER_STRETCH = 2.1;
const MAX_CELL_ASPECT = 6;
/** Vertical letter stretch the feedback loop aims for when sizing shards. */
const COMFORTABLE_LETTER_STRETCH = 1.9;
/** Must match the renderer's distance between letters and the lead came. */
export const LETTER_CLEARANCE = 0.013;

export function getFillerCount(wordCount: number) {
  return Math.min(MAX_FILLERS, Math.max(5, Math.round(wordCount * 0.55) + 4));
}

export function hashString(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index++) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 4294967295;
}

/** Most likely line layout of a word: one line, or two balanced lines for long phrases. */
export function getLikelyLines(word: string) {
  const parts = word.split(" ");
  let lines = [word];
  if (Array.from(word).length > 11 && parts.length > 1) {
    let best = Number.POSITIVE_INFINITY;
    for (let split = 1; split < parts.length; split++) {
      const candidate = [parts.slice(0, split).join(" "), parts.slice(split).join(" ")];
      const longest = Math.max(...candidate.map((line) => Array.from(line).length));
      if (longest < best) {
        best = longest;
        lines = candidate;
      }
    }
  }
  return lines;
}

/**
 * Shape a word asks of its shard: elongation (from the text's width/height) and the
 * relative area (from the amount of letters, so all letters end up similarly tall).
 */
export function getWordShape(word: string) {
  const lines = getLikelyLines(word);
  const longest = Math.max(...lines.map((line) => Array.from(line).length));
  // Heavy capitals are roughly as wide as they are tall.
  const textAspect = (longest * 0.92) / (lines.length + (lines.length - 1) * 0.16);
  const aspect = Math.min(MAX_CELL_ASPECT, Math.max(1.05, textAspect / PREFERRED_LETTER_STRETCH));
  const share = 0.3 + 0.1 * Math.min(longest * lines.length, 22);
  const lineFactor = lines.length + (lines.length - 1) * 0.16;
  return { aspect, share, textAspect, lineFactor };
}

export const FILLER_SHARE = 0.26;

function getSiteShare(site: LayoutSite, words: readonly string[], index: number) {
  if (site.kind === "filler") return FILLER_SHARE;
  return getWordShape(words[index] ?? "").share;
}

function getSiteShape(id: string, kind: LayoutSite["kind"], word: string | undefined) {
  const seed = hashString(id);
  if (kind === "filler") {
    return { aspect: 1 + seed * 0.7, angle: (hashString(`${id}a`) - 0.5) * Math.PI };
  }
  // A slight, stable tilt per word keeps the window from looking like a grid.
  return { aspect: getWordShape(word ?? "").aspect, angle: (seed - 0.5) * 0.36 };
}

/** Anisotropic weighted distance from a point to a site. */
export function siteDistance(site: LayoutSite, x: number, y: number) {
  const dx = x - site.x;
  const dy = y - site.y;
  const cos = Math.cos(site.angle);
  const sin = Math.sin(site.angle);
  const along = dx * cos + dy * sin;
  const across = -dx * sin + dy * cos;
  return (along * along) / site.aspect + across * across * site.aspect - site.weight;
}

function siteGradient(site: LayoutSite, x: number, y: number) {
  const dx = x - site.x;
  const dy = y - site.y;
  const cos = Math.cos(site.angle);
  const sin = Math.sin(site.angle);
  const along = (dx * cos + dy * sin) / site.aspect;
  const across = (-dx * sin + dy * cos) * site.aspect;
  return { x: 2 * (along * cos - across * sin), y: 2 * (along * sin + across * cos) };
}

/**
 * Which shard owns a point, and how far (glass units) it is from the nearest lead line
 * or the window frame. Mirrors the background shader.
 */
export function evaluatePoint(sites: readonly LayoutSite[], halfSize: HalfSize, x: number, y: number) {
  let nearest = -1;
  let second = -1;
  let nearestDistance = Number.POSITIVE_INFINITY;
  let secondDistance = Number.POSITIVE_INFINITY;
  for (let index = 0; index < sites.length; index++) {
    const distance = siteDistance(sites[index]!, x, y);
    if (distance < nearestDistance) {
      second = nearest;
      secondDistance = nearestDistance;
      nearest = index;
      nearestDistance = distance;
    } else if (distance < secondDistance) {
      second = index;
      secondDistance = distance;
    }
  }
  let edge = Math.min(halfSize.x - Math.abs(x), halfSize.y - Math.abs(y));
  if (second >= 0) {
    const a = siteGradient(sites[nearest]!, x, y);
    const b = siteGradient(sites[second]!, x, y);
    const gradient = Math.hypot(b.x - a.x, b.y - a.y);
    edge = Math.min(edge, (secondDistance - nearestDistance) / Math.max(gradient, 1e-6));
  }
  return { index: nearest, edge };
}

/**
 * Area, centroid and size of every cell, measured on a raster of the glass. `width`
 * and `height` are the equivalent rectangle along / across the site's own axis.
 */
export function measureCells(sites: readonly LayoutSite[], halfSize: HalfSize, pixels = 16000) {
  const columns = Math.max(8, Math.round(Math.sqrt(pixels * halfSize.x / halfSize.y)));
  const rows = Math.max(8, Math.round(pixels / columns));
  const cellWidth = (2 * halfSize.x) / columns;
  const cellHeight = (2 * halfSize.y) / rows;
  const pixelArea = cellWidth * cellHeight;
  const stats = sites.map(() => ({ count: 0, x: 0, y: 0, u: 0, uu: 0, v: 0, vv: 0 }));
  const axes = sites.map((site) => ({ cos: Math.cos(site.angle), sin: Math.sin(site.angle) }));

  for (let row = 0; row < rows; row++) {
    const y = -halfSize.y + (row + 0.5) * cellHeight;
    for (let column = 0; column < columns; column++) {
      const x = -halfSize.x + (column + 0.5) * cellWidth;
      let nearest = 0;
      let nearestDistance = Number.POSITIVE_INFINITY;
      for (let index = 0; index < sites.length; index++) {
        const distance = siteDistance(sites[index]!, x, y);
        if (distance < nearestDistance) {
          nearestDistance = distance;
          nearest = index;
        }
      }
      const stat = stats[nearest]!;
      const axis = axes[nearest]!;
      const u = x * axis.cos + y * axis.sin;
      const v = -x * axis.sin + y * axis.cos;
      stat.count++;
      stat.x += x;
      stat.y += y;
      stat.u += u;
      stat.uu += u * u;
      stat.v += v;
      stat.vv += v * v;
    }
  }

  return stats.map((stat) => {
    const count = Math.max(stat.count, 1);
    const varianceU = Math.max(0, stat.uu / count - (stat.u / count) ** 2);
    const varianceV = Math.max(0, stat.vv / count - (stat.v / count) ** 2);
    return {
      area: stat.count * pixelArea,
      centroid: stat.count > 0 ? { x: stat.x / stat.count, y: stat.y / stat.count } : null,
      // A w × h rectangle has variance w²/12 along its width.
      width: Math.sqrt(12 * varianceU),
      height: Math.sqrt(12 * varianceV),
    };
  });
}

/**
 * Weighted Lloyd relaxation: sites move to their cell centroid and weights adapt so
 * cell areas approach their target share. Returns new sites; input is not mutated.
 */
export function relaxSites(
  input: readonly LayoutSite[],
  halfSize: HalfSize,
  iterations: number,
) {
  const sites = input.map((site) => ({ ...site }));
  const totalArea = 4 * halfSize.x * halfSize.y;
  const shares = sites.map((site) => site.share);
  const targets = normalizeTargets(shares, totalArea);
  const margin = Math.min(halfSize.x, halfSize.y) * 0.04;

  for (let iteration = 0; iteration < iterations; iteration++) {
    const cells = measureCells(sites, halfSize, iteration < iterations - 6 ? 7000 : 16000);
    const maxWeight = Math.max(...sites.map((site) => site.weight));

    for (const [index, site] of sites.entries()) {
      const cell = cells[index]!;
      if (!cell.centroid) {
        // A cell that disappeared gets a fair weight to grow back.
        site.weight = maxWeight;
        continue;
      }
      site.x += (cell.centroid.x - site.x) * 0.8;
      site.y += (cell.centroid.y - site.y) * 0.8;
      site.x = Math.min(halfSize.x - margin, Math.max(-halfSize.x + margin, site.x));
      site.y = Math.min(halfSize.y - margin, Math.max(-halfSize.y + margin, site.y));
      site.weight += (targets[index]! - cell.area) * 0.4;
    }

    // Only weight differences matter; keep them centred, and make sure no site gets
    // so heavy that it swallows a neighbour's own position.
    const meanWeight = sites.reduce((sum, site) => sum + site.weight, 0) / sites.length;
    for (const site of sites) site.weight -= meanWeight;
    for (const site of sites) {
      let limit = Number.POSITIVE_INFINITY;
      for (const other of sites) {
        if (other === site) continue;
        const metricDistance = siteDistance(site, other.x, other.y) + site.weight;
        limit = Math.min(limit, other.weight + metricDistance * 0.85);
      }
      site.weight = Math.min(site.weight, limit);
    }
  }

  return sites;
}

/**
 * Letter height (glass units) a word would get in its shard, using the same column
 * analysis and warp planning as the renderer (at a lighter sampling density).
 */
function estimateLetterHeight(layout: Layout, siteIndex: number, word: string) {
  const site = layout.sites[siteIndex]!;
  const shape = getWordShape(word);
  const columns = getCellColumns(layout, siteIndex, site.angle, LETTER_CLEARANCE, 36, 56, 48);
  const plan = planWarpedText(columns, [{ aspect: shape.textAspect, penalty: 0 }]);
  if (!plan) return null;
  const envelope = sampleEnvelope(columns, plan, 16);
  const height = envelope.reduce((sum, edge) => sum + edge.top - edge.bottom, 0) / envelope.length;
  return { letterHeight: height / shape.lineFactor, stretch: plan.stretch };
}

/**
 * Feedback rounds: measure the letter height every word really gets, then give shards
 * with small letters more glass (and make too narrow / too flat shards longer / shorter),
 * so 4-letter and 20-letter terms end up with similarly sized lettering.
 */
function balanceLetters(
  input: LayoutSite[],
  words: readonly string[],
  halfSize: HalfSize,
  rounds: number,
) {
  let sites = input;
  for (let round = 0; round < rounds; round++) {
    const layout = { sites, halfSize };
    const estimates = sites.map((site, index) =>
      site.kind === "word" ? estimateLetterHeight(layout, index, words[index] ?? "") : null);
    const heights = estimates
      .map((estimate) => estimate?.letterHeight ?? 0)
      .filter((height) => height > 0)
      .sort((a, b) => a - b);
    const median = heights[Math.floor(heights.length / 2)];
    if (!median) break;
    for (const [index, site] of sites.entries()) {
      if (site.kind !== "word") continue;
      const estimate = estimates[index];
      if (!estimate || estimate.letterHeight <= 0) {
        site.share = Math.min(8, site.share * 1.25);
        continue;
      }
      const grow = Math.min(1.18, Math.max(0.85, (median / estimate.letterHeight) ** 0.7));
      site.share = Math.min(8, Math.max(0.15, site.share * grow));
      // Too much vertical stretch = shard too tall for the word: make it longer.
      const reshape = Math.min(1.2, Math.max(0.83, Math.sqrt(estimate.stretch / COMFORTABLE_LETTER_STRETCH)));
      // Below 1 the shard is taller than wide: lets short words grow letters upwards.
      site.aspect = Math.min(MAX_CELL_ASPECT, Math.max(0.6, site.aspect * reshape));
    }
    // Remembered areas are relative: keep their average anchored to the formula so
    // repeated balancing over many additions cannot drift or oscillate.
    const wordSites = sites.filter((site) => site.kind === "word");
    if (wordSites.length > 0) {
      const logMean = (values: number[]) =>
        values.reduce((sum, value) => sum + Math.log(value), 0) / values.length;
      const correction = Math.exp(
        logMean(wordSites.map((site) => getWordShape(site.term).share))
        - logMean(wordSites.map((site) => site.share)),
      );
      for (const site of wordSites) site.share *= correction;
    }
    sites = relaxSites(sites, halfSize, 10);
  }
  return sites;
}

/**
 * Keeps relaxing in short bursts until every word shard has grown to most of its
 * target area (a freshly inserted shard starts tiny inside its parent).
 */
function relaxUntilSettled(input: LayoutSite[], halfSize: HalfSize, maxExtra: number) {
  let sites = input;
  for (let extra = 0; extra < maxExtra; extra += 6) {
    const cells = measureCells(sites, halfSize, 7000);
    const targets = normalizeTargets(sites.map((site) => site.share), 4 * halfSize.x * halfSize.y);
    const settled = sites.every((site, index) =>
      site.kind !== "word" || cells[index]!.area >= targets[index]! * 0.72);
    if (settled) break;
    sites = relaxSites(sites, halfSize, 6);
  }
  return sites;
}

function normalizeTargets(shares: readonly number[], totalArea: number) {
  const sum = shares.reduce((total, share) => total + share, 0);
  return shares.map((share) => share / sum * totalArea);
}

function halton(index: number, base: number) {
  let result = 0;
  let fraction = 1 / base;
  let value = index;
  while (value > 0) {
    result += fraction * (value % base);
    value = Math.floor(value / base);
    fraction /= base;
  }
  return result;
}

function orderSites(sites: readonly LayoutSite[]) {
  const index = (site: LayoutSite) => Number(site.id.slice(1));
  return [
    ...sites.filter((site) => site.kind === "word").sort((a, b) => index(a) - index(b)),
    ...sites.filter((site) => site.kind === "filler").sort((a, b) => index(a) - index(b)),
  ];
}

/**
 * Starting shape and area of every shard from its term. Re-deriving them on each update
 * (instead of remembering balanced values) measured more even and more stable; the
 * balancing rounds then adapt them to the current window again.
 */
function applyShapes(sites: LayoutSite[], words: readonly string[]) {
  for (const [index, site] of sites.entries()) {
    const term = site.kind === "word" ? words[Number(site.id.slice(1))] ?? "" : site.id;
    const shape = getSiteShape(site.id, site.kind, term);
    site.aspect = shape.aspect;
    site.angle = shape.angle;
    site.share = getSiteShare(site, words, index);
    site.term = term;
  }
  return sites;
}

/** Builds a fresh, deterministic layout (used on load / refresh / resize). */
export function createLayout(words: readonly string[], halfSize: HalfSize): Layout {
  const fillerCount = getFillerCount(words.length);
  const sites: LayoutSite[] = [];
  for (let index = 0; index < words.length + fillerCount; index++) {
    const isWord = index < words.length;
    sites.push({
      id: isWord ? `w${index}` : `f${index - words.length}`,
      kind: isWord ? "word" : "filler",
      x: (halton(index + 1, 2) * 2 - 1) * halfSize.x * 0.92,
      y: (halton(index + 1, 3) * 2 - 1) * halfSize.y * 0.92,
      weight: 0,
      aspect: 1,
      angle: 0,
      share: 0,
      term: "",
    });
  }
  const shaped = applyShapes(orderSites(sites), words);
  const relaxed = relaxUntilSettled(relaxSites(shaped, halfSize, 50), halfSize, 36);
  const balanced = balanceLetters(relaxed, words, halfSize, 5);
  return { sites: relaxUntilSettled(balanced, halfSize, 24), halfSize };
}

/**
 * Grows an existing layout to fit `words`: a new shard splits off the largest shard of
 * its kind, then the whole window relaxes into a new balance. Existing shards keep
 * their identity (color) and move only as far as needed.
 */
export function updateLayout(
  previous: Layout,
  words: readonly string[],
  halfSize: HalfSize,
  iterations = 26,
): Layout {
  const scaleX = halfSize.x / previous.halfSize.x;
  const scaleY = halfSize.y / previous.halfSize.y;
  let sites = previous.sites.map((site) => ({
    ...site,
    x: site.x * scaleX,
    y: site.y * scaleY,
    weight: site.weight * scaleX * scaleY,
  }));

  const wantedFillers = getFillerCount(words.length);
  sites = sites.filter((site) =>
    site.kind === "word"
      ? Number(site.id.slice(1)) < words.length
      : Number(site.id.slice(1)) < wantedFillers);

  const insert = (id: string, kind: LayoutSite["kind"]) => {
    const cells = measureCells(sites, halfSize, 7000);
    let parent: LayoutSite | undefined;
    let largestArea = -1;
    for (const [index, site] of sites.entries()) {
      if (site.kind !== kind && sites.some((other) => other.kind === kind)) continue;
      if (cells[index]!.area > largestArea) {
        largestArea = cells[index]!.area;
        parent = site;
      }
    }
    const angle = hashString(id) * Math.PI * 2;
    const offset = Math.sqrt(Math.max(largestArea, 1e-4)) * 0.22;
    const origin = parent ?? { x: 0, y: 0, weight: 0 };
    if (parent) {
      parent.x -= Math.cos(angle) * offset;
      parent.y -= Math.sin(angle) * offset;
    }
    sites.push({
      id,
      kind,
      x: origin.x + Math.cos(angle) * offset,
      y: origin.y + Math.sin(angle) * offset,
      weight: origin.weight,
      aspect: 1,
      angle: 0,
      share: 0,
      term: "",
    });
  };

  const has = (id: string) => sites.some((site) => site.id === id);
  for (let index = 0; index < words.length; index++) {
    if (!has(`w${index}`)) insert(`w${index}`, "word");
  }
  for (let index = 0; index < wantedFillers; index++) {
    if (!has(`f${index}`)) insert(`f${index}`, "filler");
  }

  const shaped = applyShapes(orderSites(sites), words);
  const relaxed = relaxUntilSettled(relaxSites(shaped, halfSize, iterations), halfSize, 36);
  const balanced = balanceLetters(relaxed, words, halfSize, 4);
  return { sites: relaxUntilSettled(balanced, halfSize, 24), halfSize };
}

/** Interpolates two layouts by site id; sites new in `to` grow out of a zero-size cell. */
export function interpolateSites(
  from: readonly LayoutSite[],
  to: readonly LayoutSite[],
  amount: number,
): LayoutSite[] {
  const fromById = new Map(from.map((site) => [site.id, site]));
  return to.map((target) => {
    const start = fromById.get(target.id);
    if (!start) {
      // Start as a vanishingly small cell at its final position, then grow.
      let nearest = Number.POSITIVE_INFINITY;
      for (const other of to) {
        if (other === target) continue;
        nearest = Math.min(nearest, (other.x - target.x) ** 2 + (other.y - target.y) ** 2);
      }
      const shrink = (1 - amount) * (Number.isFinite(nearest) ? nearest : 0.05) * 1.6;
      return { ...target, weight: target.weight - shrink };
    }
    let angleDelta = target.angle - start.angle;
    while (angleDelta > Math.PI / 2) angleDelta -= Math.PI;
    while (angleDelta < -Math.PI / 2) angleDelta += Math.PI;
    return {
      ...target,
      x: start.x + (target.x - start.x) * amount,
      y: start.y + (target.y - start.y) * amount,
      weight: start.weight + (target.weight - start.weight) * amount,
      aspect: start.aspect + (target.aspect - start.aspect) * amount,
      angle: start.angle + angleDelta * amount,
    };
  });
}

/** Lower/upper edge of the usable glass of one shard for a column of its text frame. */
export type CellColumn = { x: number; bottom: number; top: number };

/**
 * Samples the shard of `siteIndex` in its own text frame (origin at the site, rotated
 * by `angle`): for each column, the stretch of glass that stays `clearance` away from
 * every lead line and from the window frame.
 */
export function getCellColumns(
  layout: Layout,
  siteIndex: number,
  angle: number,
  clearance: number,
  columnCount = 120,
  rowCount = 200,
  coarse = 110,
): CellColumn[] {
  const { sites, halfSize } = layout;
  const site = sites[siteIndex]!;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const toGlass = (u: number, v: number) => ({
    x: site.x + u * cos - v * sin,
    y: site.y + u * sin + v * cos,
  });

  // Frame-space bounds of the cell, from a coarse scan around the site.
  const reach = Math.hypot(halfSize.x, halfSize.y) * 2;
  const stepSize = (2 * reach) / coarse;
  let minU = 0;
  let maxU = 0;
  let minV = 0;
  let maxV = 0;
  for (let i = 0; i <= coarse; i++) {
    for (let j = 0; j <= coarse; j++) {
      const u = -reach + i * stepSize;
      const v = -reach + j * stepSize;
      const point = toGlass(u, v);
      if (Math.abs(point.x) > halfSize.x || Math.abs(point.y) > halfSize.y) continue;
      if (evaluatePoint(sites, halfSize, point.x, point.y).index !== siteIndex) continue;
      minU = Math.min(minU, u);
      maxU = Math.max(maxU, u);
      minV = Math.min(minV, v);
      maxV = Math.max(maxV, v);
    }
  }
  minU -= stepSize;
  maxU += stepSize;
  minV -= stepSize;
  maxV += stepSize;

  const columns: CellColumn[] = [];
  for (let i = 0; i < columnCount; i++) {
    const u = minU + (maxU - minU) * (i + 0.5) / columnCount;
    // Of the usable runs in this column, keep the tallest one near the site's line.
    let best: { bottom: number; top: number; score: number } | null = null;
    let runStart: number | null = null;
    for (let j = 0; j <= rowCount; j++) {
      const v = minV + (maxV - minV) * j / rowCount;
      let usable = false;
      if (j < rowCount) {
        const point = toGlass(u, v);
        const sample = evaluatePoint(sites, halfSize, point.x, point.y);
        usable = sample.index === siteIndex && sample.edge >= clearance;
      }
      if (usable && runStart === null) runStart = v;
      if (!usable && runStart !== null) {
        const bottom = runStart;
        const top = minV + (maxV - minV) * (j - 1) / rowCount;
        const offAxis = bottom > 0 ? bottom : top < 0 ? -top : 0;
        const score = (top - bottom) - offAxis * 2;
        if (!best || score > best.score) best = { bottom, top, score };
        runStart = null;
      }
    }
    if (best && best.top > best.bottom) columns.push({ x: u, bottom: best.bottom, top: best.top });
  }
  return columns;
}

/** Text layout option measured by the renderer: ink width / ink height of the block. */
export type WarpCandidate = { aspect: number; penalty: number };

export type WarpPlan = {
  candidateIndex: number;
  x0: number;
  x1: number;
  /** 0..1: how much of each column's height the letters use (limits over-stretching). */
  band: number;
  /** Vertical stretch of the letters relative to their natural shape. */
  stretch: number;
};

export const MAX_LETTER_STRETCH = 3;
export const MIN_LETTER_STRETCH = 0.55;

function columnAt(columns: readonly CellColumn[], x: number): CellColumn | null {
  let previous: CellColumn | null = null;
  for (const column of columns) {
    if (column.x >= x) {
      if (!previous) return column;
      const amount = (x - previous.x) / Math.max(column.x - previous.x, 1e-9);
      return {
        x,
        bottom: previous.bottom + (column.bottom - previous.bottom) * amount,
        top: previous.top + (column.top - previous.top) * amount,
      };
    }
    previous = column;
  }
  return previous;
}

/**
 * Plans an envelope warp: the text spans the usable width of the shard and every column
 * of letters is stretched between the shard's lower and upper edge, so the word fills
 * the piece of glass like cut-glass lettering. Picks the least distorting candidate.
 */
export function planWarpedText(
  columns: readonly CellColumn[],
  candidates: readonly WarpCandidate[],
): WarpPlan | null {
  if (columns.length < 2) return null;
  const heights = columns.map((column) => column.top - column.bottom);
  const maxHeight = Math.max(...heights);
  if (maxHeight <= 0) return null;
  // Skip the pointy ends of the shard where letters would be crushed.
  const peak = heights.indexOf(maxHeight);
  let first = peak;
  let last = peak;
  while (first > 0 && heights[first - 1]! >= maxHeight * 0.34) first--;
  while (last < heights.length - 1 && heights[last + 1]! >= maxHeight * 0.34) last++;
  const x0 = columns[first]!.x;
  const x1 = columns[last]!.x;
  if (x1 <= x0) return null;
  const usable = heights.slice(first, last + 1);
  const meanHeight = usable.reduce((sum, height) => sum + height, 0) / usable.length;

  let best: (WarpPlan & { cost: number }) | null = null;
  for (const [candidateIndex, candidate] of candidates.entries()) {
    let width = x1 - x0;
    const stretch = meanHeight * candidate.aspect / width;
    let band = 1;
    let startX = x0;
    let endX = x1;
    if (stretch > MAX_LETTER_STRETCH) {
      band = MAX_LETTER_STRETCH / stretch;
    } else if (stretch < MIN_LETTER_STRETCH) {
      const shrink = stretch / MIN_LETTER_STRETCH;
      const center = (x0 + x1) / 2;
      startX = center - width * shrink / 2;
      endX = center + width * shrink / 2;
      width *= shrink;
    }
    const effectiveStretch = meanHeight * band * candidate.aspect / width;
    const fill = band * (width / (x1 - x0));
    const cost = Math.abs(Math.log(effectiveStretch / 1.6))
      + (1 - fill) * 2.2
      + candidate.penalty;
    if (!best || cost < best.cost) {
      best = { candidateIndex, x0: startX, x1: endX, band, stretch: effectiveStretch, cost };
    }
  }

  if (!best) return null;
  const { cost: _cost, ...plan } = best;
  return plan;
}

/** Evenly resampled lower/upper letter edges between x0 and x1 (band applied). */
export function sampleEnvelope(
  columns: readonly CellColumn[],
  plan: WarpPlan,
  samples: number,
): { bottom: number; top: number }[] {
  return Array.from({ length: samples }, (_, index) => {
    const x = plan.x0 + (plan.x1 - plan.x0) * index / (samples - 1);
    const column = columnAt(columns, x) ?? { x, bottom: 0, top: 0 };
    const middle = (column.top + column.bottom) / 2;
    const half = (column.top - column.bottom) / 2 * plan.band;
    return { bottom: middle - half, top: middle + half };
  });
}
