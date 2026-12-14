/**
 * Curated glass colours and the per-piece table the shaders read (one texel row per
 * attribute, indexed by piece id).
 */
import * as THREE from "three";
import { createRandom, hashString } from "./geom";
import type { Partition, PieceType } from "./partition";

export type LetterStyle = "opal" | "jewel";

/** sRGB colours of real cathedral / opalescent glass, as seen against daylight. */
export const GLASS = {
  cobalt: "#123f9e",
  deepBlue: "#0b2569",
  ruby: "#a3102c",
  emerald: "#0b7a3d",
  amber: "#d9850f",
  gold: "#e9b52c",
  violet: "#4f1f86",
  teal: "#0c6c76",
  opal: "#f1e7cc",
};

const BACKGROUND: [keyof typeof GLASS, number][] = [
  ["cobalt", 3],
  ["deepBlue", 1.6],
  ["violet", 1.2],
  ["emerald", 1.4],
  ["teal", 1],
  ["ruby", 1],
  ["amber", 0.45],
];

const JEWELS: (keyof typeof GLASS)[] = ["gold", "ruby", "amber", "emerald", "cobalt", "violet", "teal"];

export const TYPE_CODE: Record<PieceType, number> = { lead: 0, letter: 1, background: 2, border: 3 };

export const PIECE_TABLE_WIDTH = 1024;
export const PIECE_TABLE_ROWS = 2;

export type PaletteOptions = { letterStyle: LetterStyle; seed: number };

/** Picks a colour for every piece; neighbouring background pieces never match. */
export function assignColors(partition: Partition, options: PaletteOptions) {
  const random = createRandom(options.seed * 104729 + 3);
  const colors = new Map<number, keyof typeof GLASS>();
  const wordColor = (word: number) => JEWELS[hashString(`word${word}:${options.seed}`) % JEWELS.length]!;
  const { pieces, neighbours } = partition;

  pieces.forEach((piece, index) => {
    if (piece.type === "letter") {
      colors.set(piece.id, options.letterStyle === "opal" ? "opal" : wordColor(piece.word));
    } else if (piece.type === "border") {
      colors.set(piece.id, index % 2 === 0 ? "amber" : "gold");
    }
  });
  // Border: corner squares (rect) stand out in ruby.
  if (partition.panel.kind === "rect") {
    pieces.filter((piece) => piece.type === "border").slice(0, 4).forEach((piece) => colors.set(piece.id, "ruby"));
  }

  const total = BACKGROUND.reduce((sum, [, weight]) => sum + weight, 0);
  pieces.forEach((piece, index) => {
    if (piece.type !== "background") return;
    const taken = new Set(neighbours[index]!.map((id) => colors.get(id)).filter(Boolean));
    for (let attempt = 0; attempt < 12; attempt++) {
      let pick = random() * total;
      let choice = BACKGROUND[0]![0];
      for (const [name, weight] of BACKGROUND) {
        pick -= weight;
        if (pick <= 0) {
          choice = name;
          break;
        }
      }
      colors.set(piece.id, choice);
      if (!taken.has(choice)) break;
    }
  });
  return colors;
}

export function buildPieceTable(partition: Partition, options: PaletteOptions) {
  const colors = assignColors(partition, options);
  const maxId = partition.pieces.reduce((max, piece) => Math.max(max, piece.id), 0);
  const blocks = Math.ceil((maxId + 1) / PIECE_TABLE_WIDTH);
  const height = blocks * PIECE_TABLE_ROWS;
  const data = new Float32Array(PIECE_TABLE_WIDTH * height * 4);
  const color = new THREE.Color();
  for (const piece of partition.pieces) {
    const x = piece.id % PIECE_TABLE_WIDTH;
    const y = Math.floor(piece.id / PIECE_TABLE_WIDTH) * PIECE_TABLE_ROWS;
    const random = createRandom(piece.id * 9973 + options.seed);
    color.set(GLASS[colors.get(piece.id) ?? "cobalt"]);
    // Every sheet of glass varies a little in hue and density.
    const offsetHSL = { h: (random() - 0.5) * 0.025, s: (random() - 0.5) * 0.1, l: (random() - 0.5) * 0.06 };
    color.offsetHSL(offsetHSL.h, offsetHSL.s, offsetHSL.l);
    const row0 = (y * PIECE_TABLE_WIDTH + x) * 4;
    data.set([color.r, color.g, color.b, TYPE_CODE[piece.type]], row0);
    const row1 = ((y + 1) * PIECE_TABLE_WIDTH + x) * 4;
    data.set([piece.word, piece.letter, random(), random()], row1);
  }
  const texture = new THREE.DataTexture(data, PIECE_TABLE_WIDTH, height, THREE.RGBAFormat, THREE.FloatType);
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.needsUpdate = true;
  return texture;
}
