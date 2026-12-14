/**
 * Scherf-fly-in: wanneer een nieuw woord binnenkomt, vliegen de glasscherven
 * van dat woord één voor één (letter per letter, van links naar rechts) vanuit
 * de rand naar hun plek en nestelen zich in het raam.
 *
 * De vliegende scherven zijn losse meshes in een overlay-scene. De shader
 * houdt dezelfde stukken tot hun landing donker (lege plek in het lood) en
 * onthult ze precies wanneer de scherf landt; daarom moet `landTime` gelijk
 * blijven aan de formule in flatShader.glsl.
 */
import * as THREE from "three";
import type { Partition, Piece } from "./partition";
import { PIECE_TABLE_ROWS, PIECE_TABLE_WIDTH } from "./palette";

export const ARRIVAL_TIMING = {
  /** Vertraging tussen opeenvolgende letters (s). */
  letterStep: 0.11,
  /** Extra willekeurige spreiding per scherf binnen een letter (s). */
  jitter: 0.25,
  /** Vliegduur van één scherf (s). */
  flight: 1.1,
  /** Na de landing: overgang van vliegende scherf naar vast glas (s). */
  settle: 0.35,
};

const GOLDEN = 0.61803398875;

const fract = (value: number) => value - Math.floor(value);

/** Moment (s na de start) waarop een scherf landt; gelijk aan de shaderformule. */
export function landTime(piece: Pick<Piece, "id" | "letter">) {
  return piece.letter * ARRIVAL_TIMING.letterStep
    + fract(piece.id * GOLDEN) * ARRIVAL_TIMING.jitter
    + ARRIVAL_TIMING.flight;
}

/** Totale duur van de aankomst van een woord met deze scherven. */
export function arrivalDuration(pieces: readonly Pick<Piece, "id" | "letter">[]) {
  return pieces.reduce((max, piece) => Math.max(max, landTime(piece)), 0) + ARRIVAL_TIMING.settle;
}

function hash(id: number, salt: number) {
  return fract(Math.sin(id * 12.9898 + salt * 78.233) * 43758.5453);
}

const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;
function easeOutBack(t: number) {
  const c1 = 1.4;
  const c3 = c1 + 1;
  return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
}

interface FlyingShard {
  piece: Piece;
  mesh: THREE.Mesh<THREE.ShapeGeometry, THREE.MeshBasicMaterial>;
  glow: THREE.Mesh<THREE.ShapeGeometry, THREE.MeshBasicMaterial>;
  from: THREE.Vector2;
  spin: number;
  delay: number;
  land: number;
}

/** De letterscherven van woord `wordIndex`, in landingsvolgorde. */
export function arrivingPieces(partition: Partition, wordIndex: number) {
  return partition.pieces
    .filter((piece) => piece.type === "letter" && piece.word === wordIndex)
    .sort((a, b) => landTime(a) - landTime(b));
}

export class ShardArrival {
  readonly group = new THREE.Group();
  readonly duration: number;
  private readonly shards: FlyingShard[] = [];

  constructor(pieces: readonly Piece[], pieceTable: THREE.DataTexture) {
    const table = (pieceTable.image as { data: Float32Array }).data;
    for (const piece of pieces) {
      const shape = toShape(piece);
      if (!shape) continue;
      const geometry = new THREE.ShapeGeometry(shape);
      const index = ((Math.floor(piece.id / PIECE_TABLE_WIDTH) * PIECE_TABLE_ROWS) * PIECE_TABLE_WIDTH
        + (piece.id % PIECE_TABLE_WIDTH)) * 4;
      const color = new THREE.Color(table[index] ?? 1, table[index + 1] ?? 1, table[index + 2] ?? 1);
      const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        depthTest: false,
      }));
      const glow = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
        color: new THREE.Color(1, 0.82, 0.5),
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        depthTest: false,
      }));
      glow.scale.setScalar(1.35);
      mesh.add(glow);
      mesh.visible = false;
      this.group.add(mesh);

      const angle = hash(piece.id, 1) * Math.PI * 2;
      const distance = 0.55 + 0.4 * hash(piece.id, 2);
      const land = landTime(piece);
      this.shards.push({
        piece,
        mesh,
        glow,
        from: new THREE.Vector2(Math.cos(angle), Math.sin(angle)).multiplyScalar(distance),
        spin: (hash(piece.id, 3) - 0.5) * 5,
        delay: land - ARRIVAL_TIMING.flight,
        land,
      });
    }
    this.duration = arrivalDuration(pieces);
  }

  /** Zet alle scherven op tijdstip `age` (s sinds de start). Geeft false als alles geland is. */
  update(age: number) {
    for (const shard of this.shards) {
      const { mesh, glow, piece } = shard;
      if (age < shard.delay || age > shard.land + ARRIVAL_TIMING.settle) {
        mesh.visible = false;
        continue;
      }
      mesh.visible = true;
      const t = Math.min(1, (age - shard.delay) / ARRIVAL_TIMING.flight);
      const travel = easeOutCubic(t);
      const [cx, cy] = piece.centroid;
      mesh.position.set(
        cx + shard.from.x * (1 - travel),
        cy + shard.from.y * (1 - travel),
        0,
      );
      mesh.rotation.z = shard.spin * (1 - travel);
      mesh.scale.setScalar(1.9 - 0.9 * easeOutBack(t));
      const settled = Math.max(0, (age - shard.land) / ARRIVAL_TIMING.settle);
      mesh.material.opacity = Math.min(1, t * 5) * (1 - settled);
      glow.material.opacity = (0.35 * (1 - t) + 0.5 * Math.exp(-Math.max(0, age - shard.land) * 9) * (t >= 1 ? 1 : 0))
        * (1 - settled);
    }
    return age <= this.duration;
  }

  dispose() {
    const geometries = new Set<THREE.BufferGeometry>();
    for (const shard of this.shards) {
      geometries.add(shard.mesh.geometry);
      shard.mesh.material.dispose();
      shard.glow.material.dispose();
    }
    for (const geometry of geometries) geometry.dispose();
    this.group.removeFromParent();
  }
}

/** Polygoon (buitenring + gaten) als THREE.Shape, gecentreerd op het zwaartepunt. */
function toShape(piece: Piece) {
  const [outer, ...holes] = piece.polygon;
  if (!outer || outer.length < 3) return null;
  const [cx, cy] = piece.centroid;
  const toPoints = (ring: readonly [number, number][]) => ring.map(([x, y]) => new THREE.Vector2(x - cx, y - cy));
  const shape = new THREE.Shape(toPoints(outer));
  for (const hole of holes) {
    if (hole.length >= 3) shape.holes.push(new THREE.Path(toPoints(hole)));
  }
  return shape;
}
