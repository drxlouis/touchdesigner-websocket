/**
 * LEAD FIELD (GPU): rasterises the pieces and derives the lead came from them.
 *
 *  1. id map      every piece drawn with its id (RGBA8, no AA). Uncovered space (thin
 *                 gaps, trimmed tips, outside) and solder discs keep id 0 = lead.
 *  2. jump flood  seeds on every id boundary → distance d1 to the nearest piece edge.
 *  3. lead mask   lead = id 0 | outside | d1 < half came | inside the outer came.
 *  4. jump flood  seeds on the lead/glass interface → signed distance s
 *                 (s > 0 in glass, s < 0 in lead) and its gradient.
 *
 * Output: `ids` (nearest) and `field` = (s, ∂s/∂x, ∂s/∂y, d1) in panel units (linear).
 */
import * as THREE from "three";
import { panelBounds, type PanelShape } from "./geom";
import type { Partition } from "./partition";

export type FieldOptions = {
  /** Texels along the longest side of the panel. */
  resolution: number;
  leadWidth: number;
  /** Width of the outer came (panel units). */
  outerCame: number;
  /** Extra radius of the solder joints, in lead widths. */
  solder: number;
};

export type LeadField = {
  ids: THREE.WebGLRenderTarget;
  field: THREE.WebGLRenderTarget;
  /** Panel-space rectangle covered by the textures. */
  min: THREE.Vector2;
  size: THREE.Vector2;
  dispose: () => void;
};

const fullscreenVertex = /* glsl */ `
  void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

const idVertex = /* glsl */ `
  attribute float aId;
  flat varying int vId;
  void main() {
    vId = int(aId + 0.5);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const idFragment = /* glsl */ `
  flat varying int vId;
  void main() {
    gl_FragColor = vec4(float(vId % 256) / 255.0, float(vId / 256) / 255.0, 0.0, 1.0);
  }
`;

const common = /* glsl */ `
  uniform ivec2 uSize;
  ivec2 clampTexel(ivec2 p) { return clamp(p, ivec2(0), uSize - 1); }
`;

const idHelpers = /* glsl */ `
  uniform sampler2D uIds;
  int idAt(ivec2 p) {
    vec2 c = texelFetch(uIds, clampTexel(p), 0).rg;
    return int(c.r * 255.0 + 0.5) + 256 * int(c.g * 255.0 + 0.5);
  }
`;

const DIRECTIONS = /* glsl */ `
  const ivec2 DIRS[4] = ivec2[4](ivec2(1, 0), ivec2(-1, 0), ivec2(0, 1), ivec2(0, -1));
`;

/** Seeds halfway between two texels with different ids. */
const seedIdFragment = /* glsl */ `
  ${common}
  ${idHelpers}
  ${DIRECTIONS}
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy);
    int id = idAt(p);
    vec2 seed = vec2(-1.0);
    for (int i = 0; i < 4; i++) {
      ivec2 q = p + DIRS[i];
      if (q != clampTexel(q)) continue;
      if (idAt(q) != id) { seed = vec2(p) + 0.5 + vec2(DIRS[i]) * 0.5; break; }
    }
    gl_FragColor = vec4(seed, 0.0, 1.0);
  }
`;

const jumpFloodFragment = /* glsl */ `
  ${common}
  uniform sampler2D uSeeds;
  uniform int uStep;
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy);
    vec2 centre = vec2(p) + 0.5;
    vec2 best = vec2(-1.0);
    float bestDistance = 1e20;
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        ivec2 q = p + ivec2(x, y) * uStep;
        if (q != clampTexel(q)) continue;
        vec2 seed = texelFetch(uSeeds, q, 0).xy;
        if (seed.x < 0.0) continue;
        vec2 delta = seed - centre;
        float distance = dot(delta, delta);
        if (distance < bestDistance) { bestDistance = distance; best = seed; }
      }
    }
    gl_FragColor = vec4(best, 0.0, 1.0);
  }
`;

const panelHelpers = /* glsl */ `
  uniform int uPanelKind;
  uniform vec2 uPanelHalf;
  uniform vec2 uMin;
  uniform float uTexel;
  float panelDistance(vec2 p) {
    if (uPanelKind == 1) return length(p) - uPanelHalf.x;
    vec2 d = abs(p) - uPanelHalf;
    return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0);
  }
`;

const maskFragment = /* glsl */ `
  ${common}
  ${idHelpers}
  ${panelHelpers}
  uniform sampler2D uSeeds;
  uniform float uHalfLead;
  uniform float uOuterCame;
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy);
    vec2 centre = vec2(p) + 0.5;
    vec2 seed = texelFetch(uSeeds, p, 0).xy;
    float edge = seed.x < 0.0 ? 1e3 : length(seed - centre) * uTexel;
    int id = idAt(p);
    vec2 world = uMin + centre * uTexel;
    bool lead = id == 0 || edge < uHalfLead
      || panelDistance(world) > -uOuterCame;
    gl_FragColor = vec4(lead ? 1.0 : 0.0, edge, 0.0, 1.0);
  }
`;

const seedMaskFragment = /* glsl */ `
  ${common}
  ${DIRECTIONS}
  uniform sampler2D uMask;
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy);
    float lead = texelFetch(uMask, p, 0).r;
    vec2 seed = vec2(-1.0);
    for (int i = 0; i < 4; i++) {
      ivec2 q = p + DIRS[i];
      if (q != clampTexel(q)) continue;
      if (texelFetch(uMask, q, 0).r != lead) { seed = vec2(p) + 0.5 + vec2(DIRS[i]) * 0.5; break; }
    }
    gl_FragColor = vec4(seed, 0.0, 1.0);
  }
`;

const finalFragment = /* glsl */ `
  ${common}
  uniform sampler2D uSeeds;
  uniform sampler2D uMask;
  uniform float uTexel;
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy);
    vec2 centre = vec2(p) + 0.5;
    vec2 mask = texelFetch(uMask, p, 0).rg;
    vec2 seed = texelFetch(uSeeds, p, 0).xy;
    float sign = mask.r > 0.5 ? -1.0 : 1.0;
    if (seed.x < 0.0) {
      gl_FragColor = vec4(sign, 0.0, 0.0, mask.g);
      return;
    }
    vec2 delta = centre - seed;
    float distance = length(delta);
    vec2 gradient = distance > 1e-4 ? delta / distance * sign : vec2(0.0);
    gl_FragColor = vec4(distance * uTexel * sign, gradient, mask.g);
  }
`;

function makeTarget(width: number, height: number, type: THREE.TextureDataType, linear = false) {
  const target = new THREE.WebGLRenderTarget(width, height, {
    type,
    format: THREE.RGBAFormat,
    minFilter: linear ? THREE.LinearFilter : THREE.NearestFilter,
    magFilter: linear ? THREE.LinearFilter : THREE.NearestFilter,
    depthBuffer: false,
    generateMipmaps: false,
  });
  target.texture.colorSpace = THREE.NoColorSpace;
  return target;
}

/** Triangulates every piece into one mesh with a per-vertex piece id. */
function buildIdGeometry(partition: Partition, options: FieldOptions) {
  const positions: number[] = [];
  const ids: number[] = [];
  const addPolygon = (rings: [number, number][][], id: number) => {
    const contour = rings[0]!.map(([x, y]) => new THREE.Vector2(x, y));
    const holes = rings.slice(1).map((ring) => ring.map(([x, y]) => new THREE.Vector2(x, y)));
    const triangles = THREE.ShapeUtils.triangulateShape(contour, holes);
    const all = [...contour, ...holes.flat()];
    for (const triangle of triangles) {
      for (const vertex of triangle) {
        positions.push(all[vertex]!.x, all[vertex]!.y, 0);
        ids.push(id);
      }
    }
  };
  for (const piece of partition.pieces) {
    addPolygon(piece.polygon, piece.type === "lead" ? 0 : piece.id);
  }
  // Solder joints: small lead discs; the came's half width is added around them.
  const radius = options.leadWidth * options.solder;
  if (radius > 0) {
    for (const [x, y] of partition.junctions) {
      const disc: [number, number][] = Array.from({ length: 14 }, (_, step) => {
        const angle = (step / 14) * Math.PI * 2;
        return [x + Math.cos(angle) * radius, y + Math.sin(angle) * radius * 0.85];
      });
      addPolygon([disc], 0);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute("aId", new THREE.Float32BufferAttribute(ids, 1));
  return geometry;
}

function panelUniforms(panel: PanelShape) {
  return panel.kind === "circle"
    ? { kind: 1, half: new THREE.Vector2(panel.radius, panel.radius) }
    : { kind: 0, half: new THREE.Vector2(panel.halfWidth, panel.halfHeight) };
}

export function buildLeadField(
  renderer: THREE.WebGLRenderer,
  partition: Partition,
  options: FieldOptions,
): LeadField {
  const bounds = panelBounds(partition.panel);
  const margin = options.leadWidth * 4;
  const min = new THREE.Vector2(bounds.minX - margin, bounds.minY - margin);
  const extent = new THREE.Vector2(bounds.maxX - bounds.minX + 2 * margin, bounds.maxY - bounds.minY + 2 * margin);
  const texel = Math.max(extent.x, extent.y) / options.resolution;
  const width = Math.ceil(extent.x / texel);
  const height = Math.ceil(extent.y / texel);
  const size = new THREE.Vector2(width * texel, height * texel);
  const panel = panelUniforms(partition.panel);

  const previousTarget = renderer.getRenderTarget();
  const previousClear = renderer.getClearColor(new THREE.Color());
  const previousAlpha = renderer.getClearAlpha();
  const previousAutoClear = renderer.autoClear;
  renderer.autoClear = true;

  // 1. id map, cleared to 0 (= lead). The outside of the panel is lead too; the mask
  //    pass adds it analytically, together with the wider outer came.
  const ids = makeTarget(width, height, THREE.UnsignedByteType);
  const idScene = new THREE.Scene();
  const idCamera = new THREE.OrthographicCamera(min.x, min.x + size.x, min.y + size.y, min.y, -1, 1);
  const idMaterial = new THREE.ShaderMaterial({ vertexShader: idVertex, fragmentShader: idFragment });
  const idGeometry = buildIdGeometry(partition, options);
  idScene.add(new THREE.Mesh(idGeometry, idMaterial));
  renderer.setClearColor(0x000000, 1);
  renderer.setRenderTarget(ids);
  renderer.clear();
  renderer.render(idScene, idCamera);

  // Fullscreen passes.
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  const passScene = new THREE.Scene();
  passScene.add(quad);
  const passCamera = new THREE.Camera();
  const materials: THREE.ShaderMaterial[] = [];
  const pass = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>, target: THREE.WebGLRenderTarget) => {
    const material = new THREE.ShaderMaterial({
      vertexShader: fullscreenVertex,
      fragmentShader,
      uniforms: { ...uniforms, uSize: { value: new THREE.Vector2(width, height) } },
    });
    materials.push(material);
    quad.material = material;
    renderer.setRenderTarget(target);
    renderer.render(passScene, passCamera);
  };

  const seedsA = makeTarget(width, height, THREE.FloatType);
  const seedsB = makeTarget(width, height, THREE.FloatType);
  const jumpFlood = () => {
    let source = seedsA;
    let destination = seedsB;
    let step = 1;
    while (step * 2 < Math.max(width, height)) step *= 2;
    const steps: number[] = [];
    for (; step >= 1; step = Math.floor(step / 2)) steps.push(step);
    steps.push(1);
    for (const value of steps) {
      pass(jumpFloodFragment, { uSeeds: { value: source.texture }, uStep: { value: value } }, destination);
      [source, destination] = [destination, source];
    }
    return source;
  };

  // 2. distance to the piece edges.
  pass(seedIdFragment, { uIds: { value: ids.texture } }, seedsA);
  let flooded = jumpFlood();
  if (flooded !== seedsA) copyInto(flooded, seedsA);

  // 3. lead mask.
  const mask = makeTarget(width, height, THREE.FloatType);
  pass(maskFragment, {
    uIds: { value: ids.texture },
    uSeeds: { value: seedsA.texture },
    uHalfLead: { value: options.leadWidth / 2 },
    uOuterCame: { value: options.outerCame },
    uPanelKind: { value: panel.kind },
    uPanelHalf: { value: panel.half },
    uMin: { value: min },
    uTexel: { value: texel },
  }, mask);

  // 4. signed distance to the lead/glass interface.
  pass(seedMaskFragment, { uMask: { value: mask.texture } }, seedsA);
  flooded = jumpFlood();
  const field = makeTarget(width, height, THREE.HalfFloatType, true);
  pass(finalFragment, {
    uSeeds: { value: flooded.texture },
    uMask: { value: mask.texture },
    uTexel: { value: texel },
  }, field);

  function copyInto(source: THREE.WebGLRenderTarget, destination: THREE.WebGLRenderTarget) {
    pass(/* glsl */ `
      ${common}
      uniform sampler2D uSource;
      void main() { gl_FragColor = texelFetch(uSource, ivec2(gl_FragCoord.xy), 0); }
    `, { uSource: { value: source.texture } }, destination);
  }

  renderer.setRenderTarget(previousTarget);
  renderer.setClearColor(previousClear, previousAlpha);
  renderer.autoClear = previousAutoClear;
  seedsA.dispose();
  seedsB.dispose();
  mask.dispose();
  idGeometry.dispose();
  idMaterial.dispose();
  quad.geometry.dispose();
  for (const material of materials) material.dispose();

  return {
    ids,
    field,
    min,
    size,
    dispose: () => {
      ids.dispose();
      field.dispose();
    },
  };
}
