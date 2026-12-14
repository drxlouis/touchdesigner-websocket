/**
 * TEXT LAYOUT: turns the words into vector letter outlines that fill the panel.
 *
 * 1. Every glyph is flattened from the font's bezier outlines (opentype.js).
 * 2. Words are distributed over rows (dynamic programming over the word order) so
 *    every row, filled edge to edge, needs about the preferred stretch.
 * 3. Row heights vary with the importance of the words in them.
 * 4. Each row is scaled non-uniformly (mostly horizontally) to span the text area;
 *    letters are placed by their ink boxes with a guaranteed minimum gap.
 * 5. For a round panel, an optional envelope warp bends each row to the circle.
 */
import type { Font } from "opentype.js";
import {
  booleanPolygons,
  hashString,
  toPath,
  type PanelShape,
  type Polygon,
  type Ring,
  type Vec2,
} from "./geom";

export type LayoutOptions = {
  /** Lead came width (panel units). */
  leadWidth: number;
  /** Width of the band of border strips inside the outer came. */
  borderWidth: number;
  /** Minimum gap between letters, words, rows and the border, in lead widths. */
  gapLeads: number;
  /** Letter spacing as a fraction of the row height (never below the minimum gap). */
  letterSpacing: number;
  /** Space between words as a fraction of the row height. */
  wordSpacing: number;
  /** Space between rows as a fraction of the average row height. */
  rowSpacing: number;
  /** Preferred horizontal / vertical scale ratio of the letters. */
  preferredStretch: number;
  minStretch: number;
  maxStretch: number;
  /** "WORD:weight" multipliers; a bigger weight gives the word a taller row. */
  importance: Record<string, number>;
  /** 0..1, how strongly importance changes the row heights. */
  emphasis: number;
  /** 0..1 envelope warp of the rows to a round panel. */
  warp: number;
  /** Fraction of the circle's height used by the text (round panels). */
  circleFill: number;
  /** Shuffle the word order (seeded) instead of keeping the given order. */
  shuffle: boolean;
  seed: number;
};

export const DEFAULT_LAYOUT_OPTIONS: LayoutOptions = {
  leadWidth: 0.0075,
  borderWidth: 0.034,
  gapLeads: 1.5,
  letterSpacing: 0.09,
  wordSpacing: 0.3,
  rowSpacing: 0.1,
  preferredStretch: 1.2,
  minStretch: 0.75,
  maxStretch: 2.4,
  importance: {},
  emphasis: 0.6,
  warp: 1,
  circleFill: 0.84,
  shuffle: true,
  seed: 7,
};

/** One glyph outline in the panel (not yet offset for the lead). */
export type LetterShape = {
  word: number;
  /** Index of the letter inside its word. */
  index: number;
  char: string;
  polygons: Polygon[];
};

export type TextRow = {
  words: number[];
  y0: number;
  y1: number;
  /** Horizontal / vertical scale of the letters in this row. */
  stretch: number;
};

export type TextLayout = {
  letters: LetterShape[];
  rows: TextRow[];
};

// ---------------------------------------------------------------------------------
// Glyph outlines

type Glyph = {
  rings: Ring[];
  /** Ink box in cap-height units. */
  xMin: number;
  xMax: number;
  yMin: number;
  yMax: number;
};

const glyphCache = new WeakMap<Font, Map<string, Glyph | null>>();

function capHeight(font: Font) {
  const os2 = (font.tables as { os2?: { sCapHeight?: number } }).os2;
  if (os2?.sCapHeight && os2.sCapHeight > 0) return os2.sCapHeight;
  const box = font.charToGlyph("H").getBoundingBox();
  return box.y2 > 0 ? box.y2 : font.unitsPerEm * 0.7;
}

/** Flattens a glyph into closed rings (y up, cap height = 1). */
export function getGlyph(font: Font, char: string): Glyph | null {
  let cache = glyphCache.get(font);
  if (!cache) {
    cache = new Map();
    glyphCache.set(font, cache);
  }
  if (cache.has(char)) return cache.get(char)!;

  const upm = font.unitsPerEm;
  const cap = capHeight(font);
  const step = upm * 0.022;
  const commands = font.charToGlyph(char).getPath(0, 0, upm).commands;
  const rings: Ring[] = [];
  let ring: Ring = [];
  let cx = 0;
  let cy = 0;
  const push = (x: number, y: number) => {
    ring.push([x / cap, -y / cap]);
    cx = x;
    cy = y;
  };
  const close = () => {
    if (ring.length > 1) {
      const first = ring[0]!;
      const last = ring[ring.length - 1]!;
      if (Math.abs(first[0] - last[0]) < 1e-9 && Math.abs(first[1] - last[1]) < 1e-9) ring.pop();
    }
    if (ring.length > 2) rings.push(ring);
    ring = [];
  };
  for (const command of commands) {
    switch (command.type) {
      case "M":
        close();
        push(command.x, command.y);
        break;
      case "L":
        push(command.x, command.y);
        break;
      case "Q": {
        const { x1, y1, x, y } = command;
        const length = Math.hypot(x1 - cx, y1 - cy) + Math.hypot(x - x1, y - y1);
        const segments = Math.min(20, Math.max(2, Math.ceil(length / step)));
        const x0 = cx;
        const y0 = cy;
        for (let index = 1; index <= segments; index++) {
          const t = index / segments;
          const u = 1 - t;
          push(u * u * x0 + 2 * u * t * x1 + t * t * x, u * u * y0 + 2 * u * t * y1 + t * t * y);
        }
        break;
      }
      case "C": {
        const { x1, y1, x2, y2, x, y } = command;
        const length = Math.hypot(x1 - cx, y1 - cy) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(x - x2, y - y2);
        const segments = Math.min(24, Math.max(2, Math.ceil(length / step)));
        const x0 = cx;
        const y0 = cy;
        for (let index = 1; index <= segments; index++) {
          const t = index / segments;
          const u = 1 - t;
          push(
            u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x,
            u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y,
          );
        }
        break;
      }
      case "Z":
        close();
        break;
    }
  }
  close();

  if (rings.length === 0) {
    cache.set(char, null);
    return null;
  }
  let xMin = Infinity;
  let xMax = -Infinity;
  let yMin = Infinity;
  let yMax = -Infinity;
  for (const r of rings) {
    for (const [x, y] of r) {
      xMin = Math.min(xMin, x);
      xMax = Math.max(xMax, x);
      yMin = Math.min(yMin, y);
      yMax = Math.max(yMax, y);
    }
  }
  const glyph = { rings, xMin, xMax, yMin, yMax };
  cache.set(char, glyph);
  return glyph;
}

// ---------------------------------------------------------------------------------
// Word / row metrics

type WordMetrics = {
  word: number;
  text: string;
  /** Letters (null = space) in order. */
  glyphs: ({ glyph: Glyph; char: string; index: number } | null)[];
  /** Sum of the ink widths (cap units). */
  ink: number;
  letterGaps: number;
  spaces: number;
  yLo: number;
  yHi: number;
  importance: number;
};

function measureWord(font: Font, text: string, word: number, importance: number): WordMetrics {
  const glyphs: WordMetrics["glyphs"] = [];
  let ink = 0;
  let letters = 0;
  let spaces = 0;
  let yLo = 0;
  let yHi = 1;
  for (const [index, char] of Array.from(text).entries()) {
    const glyph = char.trim() ? getGlyph(font, char) : null;
    if (!glyph) {
      if (glyphs.length > 0 && glyphs[glyphs.length - 1] !== null) {
        glyphs.push(null);
        spaces++;
      }
      continue;
    }
    glyphs.push({ glyph, char, index });
    ink += glyph.xMax - glyph.xMin;
    letters++;
    yLo = Math.min(yLo, glyph.yMin);
    yHi = Math.max(yHi, glyph.yMax);
  }
  while (glyphs.length > 0 && glyphs[glyphs.length - 1] === null) {
    glyphs.pop();
    spaces--;
  }
  return {
    word,
    text,
    glyphs,
    ink: Math.max(ink, 1e-3),
    letterGaps: Math.max(0, letters - 1 - spaces),
    spaces,
    yLo,
    yHi,
    importance,
  };
}

type RowContent = {
  words: WordMetrics[];
  ink: number;
  letterGaps: number;
  wordGaps: number;
  span: number;
  yLo: number;
  yHi: number;
  importance: number;
};

function rowContent(words: WordMetrics[]): RowContent {
  const yLo = Math.min(...words.map((word) => word.yLo));
  const yHi = Math.max(...words.map((word) => word.yHi));
  return {
    words,
    ink: words.reduce((sum, word) => sum + word.ink, 0),
    letterGaps: words.reduce((sum, word) => sum + word.letterGaps, 0),
    wordGaps: words.length - 1 + words.reduce((sum, word) => sum + word.spaces, 0),
    span: yHi - yLo,
    yLo,
    yHi,
    importance: Math.max(...words.map((word) => word.importance)),
  };
}

// ---------------------------------------------------------------------------------
// Layout

type TextArea = {
  halfHeight: number;
  /** Usable half width of the text at height y. */
  halfWidthAt: (y: number) => number;
  round: boolean;
};

function getTextArea(panel: PanelShape, options: LayoutOptions): TextArea {
  const inset = options.borderWidth + options.leadWidth / 2 + options.gapLeads * options.leadWidth;
  if (panel.kind === "rect") {
    const halfWidth = panel.halfWidth - inset;
    return { halfHeight: panel.halfHeight - inset, halfWidthAt: () => halfWidth, round: false };
  }
  const radius = panel.radius - inset;
  return {
    halfHeight: radius * options.circleFill,
    halfWidthAt: (y) => Math.sqrt(Math.max(0, radius * radius - y * y)),
    round: true,
  };
}

/** Narrowest and mean half width over a band (they differ only for round panels). */
function bandWidths(area: TextArea, y0: number, y1: number) {
  let minimum = Infinity;
  let sum = 0;
  const samples = 9;
  for (let index = 0; index < samples; index++) {
    const width = area.halfWidthAt(y0 + ((y1 - y0) * index) / (samples - 1));
    minimum = Math.min(minimum, width);
    sum += width;
  }
  return { minimum, mean: sum / samples };
}

function effectiveHalfWidth(area: TextArea, y0: number, y1: number, warp: number) {
  const { minimum, mean } = bandWidths(area, y0, y1);
  return area.round ? minimum + (mean - minimum) * warp : minimum;
}

function horizontalGaps(row: RowContent, height: number, options: LayoutOptions) {
  const gap = options.gapLeads * options.leadWidth;
  const letterGap = Math.max(gap, options.letterSpacing * height);
  const wordGap = Math.max(gap * 2, options.wordSpacing * height);
  return { letterGap, wordGap, total: row.letterGaps * letterGap + row.wordGaps * wordGap };
}

/** Row height at which the row, filled to `width`, has horizontal/vertical ratio `stretch`. */
function heightForStretch(row: RowContent, width: number, stretch: number, options: LayoutOptions) {
  // h depends on the gaps, which depend on h: two fixed-point steps are plenty.
  let height = (width * row.span) / (stretch * row.ink);
  for (let step = 0; step < 3; step++) {
    const free = width - horizontalGaps(row, height, options).total;
    height = Math.max(1e-4, (free * row.span) / (stretch * row.ink));
  }
  return height;
}

function orderWords(words: readonly string[], options: LayoutOptions) {
  const order = words.map((_, index) => index);
  if (options.shuffle) {
    const keys = words.map((word, index) => hashString(`${word}|${options.seed}|${index}`));
    order.sort((a, b) => keys[a]! - keys[b]!);
  }
  return order;
}

/**
 * Splits the (ordered) words into rows. For each row count R the DP minimises the
 * squared log mismatch between each row's natural height (at the preferred stretch)
 * and its target height (equal share, raised for important rows).
 */
function chooseRows(metrics: WordMetrics[], area: TextArea, options: LayoutOptions) {
  const count = metrics.length;
  const meanLogImportance = metrics.reduce((sum, word) => sum + Math.log(word.importance), 0) / count;
  const total = area.halfHeight * 2;
  const minRowHeight = options.leadWidth * 9;
  let best: { rows: RowContent[]; cost: number } | null = null;

  for (let rowCount = 1; rowCount <= count; rowCount++) {
    const rowGap = Math.max(options.gapLeads * options.leadWidth, (options.rowSpacing * total) / rowCount);
    const share = (total - rowGap * (rowCount - 1)) / rowCount;
    if (share < minRowHeight) break;
    const widths = Array.from({ length: rowCount }, (_, row) => {
      const y1 = area.halfHeight - row * (share + rowGap);
      return 2 * effectiveHalfWidth(area, y1 - share, y1, options.warp);
    });
    const dp = Array.from({ length: rowCount + 1 }, () => new Float64Array(count + 1).fill(Infinity));
    const from = Array.from({ length: rowCount + 1 }, () => new Int32Array(count + 1).fill(-1));
    dp[0]![0] = 0;
    for (let row = 1; row <= rowCount; row++) {
      for (let end = row; end <= count - (rowCount - row); end++) {
        for (let start = row - 1; start < end; start++) {
          const previous = dp[row - 1]![start]!;
          if (!Number.isFinite(previous)) continue;
          const content = rowContent(metrics.slice(start, end));
          const natural = heightForStretch(content, widths[row - 1]!, options.preferredStretch, options);
          const boost = Math.exp((Math.log(content.importance) - meanLogImportance) * options.emphasis);
          const cost = Math.log(natural / (share * boost)) ** 2 + (content.words.length > 3 ? 0.3 : 0);
          if (previous + cost < dp[row]![end]!) {
            dp[row]![end] = previous + cost;
            from[row]![end] = start;
          }
        }
      }
    }
    const cost = dp[rowCount]![count]! + rowCount * 0.01;
    if (!Number.isFinite(cost)) continue;
    if (!best || cost < best.cost) {
      const rows: RowContent[] = [];
      let end = count;
      for (let row = rowCount; row > 0; row--) {
        const start = from[row]![end]!;
        rows.unshift(rowContent(metrics.slice(start, end)));
        end = start;
      }
      best = { rows, cost };
    }
  }
  return best?.rows ?? [rowContent(metrics)];
}

/** Final row heights: natural size blended with importance, clamped to the stretch limits. */
function solveRowHeights(rows: RowContent[], area: TextArea, options: LayoutOptions) {
  const total = area.halfHeight * 2;
  const rowGap = Math.max(options.gapLeads * options.leadWidth, (options.rowSpacing * total) / rows.length);
  const available = total - rowGap * (rows.length - 1);
  const meanLogImportance = rows.reduce((sum, row) => sum + Math.log(row.importance), 0) / rows.length;
  const bands = (heights: number[]) => {
    const used = heights.reduce((sum, height) => sum + height, 0);
    let top = area.halfHeight - (available - used) / 2;
    return heights.map((height) => {
      const band = { y1: top, y0: top - height };
      top -= height + rowGap;
      return band;
    });
  };

  let heights = rows.map(() => available / rows.length);
  for (let refine = 0; refine < 4; refine++) {
    const widths = bands(heights).map((band) => 2 * effectiveHalfWidth(area, band.y0, band.y1, options.warp));
    const wanted = rows.map((row, index) => {
      const natural = heightForStretch(row, widths[index]!, options.preferredStretch, options);
      const boost = Math.exp((Math.log(row.importance) - meanLogImportance) * options.emphasis);
      return Math.sqrt(natural * (available / rows.length) * boost) * boost ** 0.5;
    });
    const lower = rows.map((row, index) => heightForStretch(row, widths[index]!, options.maxStretch, options));
    const upper = rows.map((row, index) => heightForStretch(row, widths[index]!, options.minStretch, options));
    // Scale the free rows to fill the height; rows at a limit stay clamped.
    let next = [...wanted];
    const fixed = new Array<boolean>(rows.length).fill(false);
    for (let pass = 0; pass < rows.length + 1; pass++) {
      const fixedSum = next.reduce((sum, height, index) => sum + (fixed[index] ? height : 0), 0);
      const freeSum = next.reduce((sum, height, index) => sum + (fixed[index] ? 0 : height), 0);
      if (freeSum <= 0) break;
      const scale = Math.max(0, available - fixedSum) / freeSum;
      let changed = false;
      next = next.map((height, index) => {
        if (fixed[index]) return height;
        const scaled = height * scale;
        const clamped = Math.min(upper[index]!, Math.max(lower[index]!, scaled));
        if (clamped !== scaled) {
          fixed[index] = true;
          changed = true;
        }
        return clamped;
      });
      if (!changed) break;
    }
    heights = next;
  }
  return { heights, bands: bands(heights) };
}

/** Subdivides long edges so the envelope warp can bend straight strokes. */
function densify(ring: Ring, maxLength: number): Ring {
  const output: Ring = [];
  for (let index = 0; index < ring.length; index++) {
    const a = ring[index]!;
    const b = ring[(index + 1) % ring.length]!;
    output.push(a);
    const steps = Math.floor(Math.hypot(b[0] - a[0], b[1] - a[1]) / maxLength);
    for (let step = 1; step <= steps; step++) {
      const t = step / (steps + 1);
      output.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  return output;
}

export function parseImportance(text: string): Record<string, number> {
  const importance: Record<string, number> = {};
  for (const part of text.split(/[,;\n]/)) {
    const [word, weight] = part.split(":");
    const value = Number(weight);
    if (word?.trim() && Number.isFinite(value) && value > 0) {
      importance[word.trim().toLocaleUpperCase("nl-BE")] = value;
    }
  }
  return importance;
}

/** Lays out all words as glyph polygons inside the panel. */
export function layoutText(
  font: Font,
  words: readonly string[],
  panel: PanelShape,
  options: LayoutOptions,
): TextLayout {
  const area = getTextArea(panel, options);
  const order = orderWords(words, options);
  const metrics = order.map((index) =>
    measureWord(font, words[index]!, index, options.importance[words[index]!] ?? 1));
  const usable = metrics.filter((word) => word.glyphs.some(Boolean));
  if (usable.length === 0) return { letters: [], rows: [] };

  const rows = chooseRows(usable, area, options);
  const { bands } = solveRowHeights(rows, area, options);
  const letters: LetterShape[] = [];
  const textRows: TextRow[] = [];

  for (const [rowIndex, row] of rows.entries()) {
    const band = bands[rowIndex]!;
    const height = band.y1 - band.y0;
    const reference = bandWidths(area, band.y0, band.y1).minimum;
    const { letterGap, wordGap, total } = horizontalGaps(row, height, options);
    let sy = height / row.span;
    let sx = (2 * reference - total) / row.ink;
    if (sx / sy < options.minStretch) sy = sx / options.minStretch;
    if (sx / sy > options.maxStretch) sx = sy * options.maxStretch;
    const contentWidth = sx * row.ink + total;
    const yMid = (band.y0 + band.y1) / 2;
    const glyphMid = (row.yLo + row.yHi) / 2;
    const warp = area.round ? options.warp : 0;

    const place = ([gx, gy]: Vec2, x0: number, glyph: Glyph): Vec2 => {
      const x = x0 + (gx - glyph.xMin) * sx;
      const y = yMid + (gy - glyphMid) * sy;
      if (warp <= 0) return [x, y];
      const factor = area.halfWidthAt(y) / Math.max(reference, 1e-6);
      return [x * (1 + (factor - 1) * warp), y];
    };

    let cursor = -contentWidth / 2;
    for (const [wordIndex, word] of row.words.entries()) {
      if (wordIndex > 0) cursor += wordGap;
      for (const [slot, entry] of word.glyphs.entries()) {
        if (entry === null) {
          cursor += wordGap;
          continue;
        }
        if (slot > 0 && word.glyphs[slot - 1] !== null) cursor += letterGap;
        const { glyph, char, index } = entry;
        const rings = glyph.rings.map((ring) => {
          const source = warp > 0 ? densify(ring, 0.03) : ring;
          return source.map((point) => place(point, cursor, glyph));
        });
        // Normalise the font's contour winding into polygons with holes.
        const polygons = booleanPolygons("union", rings.map(toPath));
        letters.push({ word: word.word, index, char, polygons });
        cursor += (glyph.xMax - glyph.xMin) * sx;
      }
    }
    textRows.push({ words: row.words.map((word) => word.word), y0: band.y0, y1: band.y1, stretch: sx / sy });
  }
  return { letters, rows: textRows };
}
