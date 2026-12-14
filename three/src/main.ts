/**
 * Stained-glass window display.
 *
 *   words ─► geometry worker (layout.ts → partition.ts) ─► pieces + solder joints
 *         ─► sdf.ts (GPU id map + jump flood) ─► ids / lead distance field
 *         ─► display shader (flatShader.glsl now, glassShader.glsl in step 2)
 *         ─► projection mapper
 */
import * as THREE from "three";
import { ProjectionMapper, ProjectionMapperGUI } from "three-projection-mapper";
import "./style.css";
import {
  addWordEvents,
  addWord as storeWord,
  normalizeShardWord,
  normalizeWords,
  readWindowWords,
  replaceWithArchive,
  subscribeToWindowWords,
} from "./word-state";
import { ARRIVAL_TIMING, ShardArrival, arrivingPieces, landTime } from "./glass/arrival";
import { onSoundState, playArrival, playTink, toggleMute, unlockSound } from "./glass/sound";
import { connectBrowserDevice } from "../../shared/browser-client";
import type { PanelShape } from "./glass/geom";
import { DEFAULT_LAYOUT_OPTIONS, parseImportance, type LayoutOptions } from "./glass/layout";
import { DEFAULT_PARTITION_OPTIONS, type Partition, type PartitionOptions } from "./glass/partition";
import { buildLeadField, type LeadField } from "./glass/sdf";
import { buildPieceTable } from "./glass/palette";
import { resolveFontUrl } from "./glass/fonts";
import { createGui, loadConfig, type GlassConfig } from "./glass/gui";
import type { GeometryRequest, GeometryResponse } from "./glass/geometry-worker";
import flatFragment from "./glass/flatShader.glsl?raw";

/** How long (seconds) the newest word glows after it has been added. */
const HIGHLIGHT_DURATION = 7;
const FADE_DURATION = 0.9;
const VIEW_MODES = { flat: 0, types: 1, pieces: 2, distance: 3 } as const;

let words = readWindowWords();
const config = loadConfig();

const app = document.querySelector<HTMLDivElement>("#app");
if (!app) throw new Error("The glass window app container was not found.");

const renderer = new THREE.WebGLRenderer({ antialias: false, alpha: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.domElement.setAttribute("aria-label", "Een kleurrijk glas-in-loodraam");
app.appendChild(renderer.domElement);

function makeScreenTarget() {
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  const target = new THREE.WebGLRenderTarget(size.x, size.y, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: false,
  });
  target.texture.colorSpace = THREE.SRGBColorSpace;
  return target;
}

const projectionTarget = makeScreenTarget();
const snapshotTarget = makeScreenTarget();

function getPanel(shape: GlassConfig["shape"]): PanelShape {
  const aspect = window.innerWidth / window.innerHeight;
  return shape === "circle"
    ? { kind: "circle", radius: 0.445 }
    : { kind: "rect", halfWidth: Math.min(aspect * 0.47, 0.76), halfHeight: 0.445 };
}

const emptyTexture = new THREE.DataTexture(new Uint8Array(4), 1, 1);
emptyTexture.needsUpdate = true;

const material = new THREE.ShaderMaterial({
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
  `,
  fragmentShader: flatFragment,
  uniforms: {
    uIds: { value: emptyTexture },
    uField: { value: emptyTexture },
    uPieces: { value: emptyTexture },
    uPrevious: { value: snapshotTarget.texture },
    uFieldMin: { value: new THREE.Vector2() },
    uFieldSize: { value: new THREE.Vector2(1, 1) },
    uResolution: { value: new THREE.Vector2(window.innerWidth, window.innerHeight) },
    uPanelKind: { value: 0 },
    uPanelHalf: { value: new THREE.Vector2(0.5, 0.4) },
    uView: { value: VIEW_MODES[config.view] },
    uHasField: { value: 0 },
    uFade: { value: 1 },
    uHighlightWord: { value: -1 },
    uHighlight: { value: 0 },
    uLeadWidth: { value: config.leadWidth },
    uTime: { value: 0 },
    uMotion: { value: 1 },
    uArriveWord: { value: -1 },
    uArriveAge: { value: 1e6 },
    uArrive: { value: new THREE.Vector3(ARRIVAL_TIMING.letterStep, ARRIVAL_TIMING.jitter, ARRIVAL_TIMING.flight) },
  },
  depthTest: false,
  depthWrite: false,
});

const scene = new THREE.Scene();
const camera = new THREE.Camera();
scene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), material));

const copyMaterial = new THREE.ShaderMaterial({
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D uSource;
    varying vec2 vUv;
    void main() { gl_FragColor = texture2D(uSource, vUv); }
  `,
  uniforms: { uSource: { value: projectionTarget.texture } },
  depthTest: false,
  depthWrite: false,
});
const copyScene = new THREE.Scene();
copyScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), copyMaterial));

// Overlay voor vliegende scherven, in paneeleenheden (y omhoog, schermhoogte = 1).
const overlayScene = new THREE.Scene();
const overlayCamera = new THREE.OrthographicCamera(-0.5, 0.5, 0.5, -0.5, -1, 1);
function updateOverlayCamera() {
  const aspect = window.innerWidth / window.innerHeight;
  overlayCamera.left = -aspect / 2;
  overlayCamera.right = aspect / 2;
  overlayCamera.updateProjectionMatrix();
}
updateOverlayCamera();

const projectionMapper = new ProjectionMapper(renderer, projectionTarget.texture, {
  appId: "stained-glass-window",
  canvasBoundary: true,
  zoom: 0.85,
});
const projectionGui = new ProjectionMapperGUI(projectionMapper, {
  title: "Glas-in-lood projectie",
  anchor: "right",
});

// ---------------------------------------------------------------------------------
// Geometry (worker) → lead field (GPU)

const worker = new Worker(new URL("./glass/geometry-worker.ts", import.meta.url), { type: "module" });
let requestId = 0;
let partition: Partition | null = null;
let partitionWords: string[] = [];
let leadField: LeadField | null = null;
let pieceTable: THREE.DataTexture | null = null;
let fadeStart = -Infinity;
let geometryTimer: ReturnType<typeof setTimeout> | undefined;
let lastRows: { words: number[]; stretch: number }[] = [];

function layoutOptions(currentWords: readonly string[]): LayoutOptions {
  const importance = parseImportance(config.importance);
  const newest = currentWords[currentWords.length - 1];
  if (newest && currentWords.length > 1) importance[newest] = (importance[newest] ?? 1) * config.newestBoost;
  return {
    ...DEFAULT_LAYOUT_OPTIONS,
    leadWidth: config.leadWidth,
    borderWidth: config.borderWidth,
    gapLeads: config.gapLeads,
    letterSpacing: config.letterSpacing,
    wordSpacing: config.wordSpacing,
    rowSpacing: config.rowSpacing,
    preferredStretch: config.preferredStretch,
    importance,
    emphasis: config.emphasis,
    warp: config.warp,
    shuffle: config.shuffle,
    seed: config.seed,
  };
}

function partitionOptions(): PartitionOptions {
  return {
    ...DEFAULT_PARTITION_OPTIONS,
    leadWidth: config.leadWidth,
    borderWidth: config.borderWidth,
    cellSize: config.cellSize,
    lloydIterations: config.lloydIterations,
    minAngle: config.minAngle,
    shardsMin: Math.min(config.shardsMin, config.shardsMax),
    shardsMax: Math.max(config.shardsMin, config.shardsMax),
    thinLeads: config.thinLeads,
    seed: config.seed,
  };
}

function requestGeometry(nextWords: readonly string[]) {
  const id = ++requestId;
  const request: GeometryRequest = {
    id,
    words: [...nextWords],
    panel: getPanel(config.shape),
    fontUrl: resolveFontUrl(config.font),
    layout: layoutOptions(nextWords),
    partition: partitionOptions(),
  };
  pendingWords.set(id, [...nextWords]);
  worker.postMessage(request);
}

function scheduleGeometry(delay = 200) {
  clearTimeout(geometryTimer);
  geometryTimer = setTimeout(() => requestGeometry(words), delay);
}

const pendingWords = new Map<number, string[]>();

worker.addEventListener("message", (event: MessageEvent<GeometryResponse>) => {
  const response = event.data;
  const responseWords = pendingWords.get(response.id);
  pendingWords.delete(response.id);
  if (response.id !== requestId || !responseWords) return;
  if ("error" in response) {
    console.error("Could not build the stained-glass geometry.", response.error);
    gui.setStats(`Error: ${response.error}`);
    return;
  }
  partition = response.partition;
  partitionWords = responseWords;
  lastRows = response.rows;
  rebuildField();
  activatePendingHighlight();
});
worker.addEventListener("error", (event) => console.error("The geometry worker failed.", event.message));

function startFade() {
  // Freeze the current picture and cross-fade from it to the new window.
  renderer.setRenderTarget(snapshotTarget);
  renderer.render(copyScene, camera);
  renderer.setRenderTarget(null);
  fadeStart = performance.now() / 1000;
}

function rebuildField() {
  if (!partition) return;
  const started = performance.now();
  const next = buildLeadField(renderer, partition, {
    resolution: config.resolution,
    leadWidth: config.leadWidth,
    outerCame: config.leadWidth * config.outerCame,
    solder: config.solder,
  });
  const fieldTime = performance.now() - started;
  if (material.uniforms.uHasField.value > 0.5) startFade();
  leadField?.dispose();
  leadField = next;
  rebuildPalette(false);

  const panel = partition.panel;
  material.uniforms.uIds.value = next.ids.texture;
  material.uniforms.uField.value = next.field.texture;
  material.uniforms.uFieldMin.value.copy(next.min);
  material.uniforms.uFieldSize.value.copy(next.size);
  material.uniforms.uPanelKind.value = panel.kind === "circle" ? 1 : 0;
  material.uniforms.uPanelHalf.value.set(
    panel.kind === "circle" ? panel.radius : panel.halfWidth,
    panel.kind === "circle" ? panel.radius : panel.halfHeight,
  );
  material.uniforms.uLeadWidth.value = config.leadWidth;
  material.uniforms.uHasField.value = 1;

  const stats = partition.stats;
  const rows = lastRows.map((row) => `${row.words.map((w) => partitionWords[w]).join(" ")} ×${row.stretch.toFixed(2)}`);
  gui.setStats([
    `${stats.pieces} pieces: ${stats.letterShards} letter shards, ${stats.backgroundPieces} background`,
    `${stats.junctions} solder joints, ${stats.merges} merges, ${stats.trimmedTips} trimmed tips`,
    `geometry ${Math.round(stats.totalTime + (stats.layoutTime ?? 0))} ms, field ${Math.round(fieldTime)} ms`,
    ...rows,
  ].join("\n"));
}

function rebuildPalette(fade = true) {
  if (!partition) return;
  if (fade && material.uniforms.uHasField.value > 0.5) startFade();
  pieceTable?.dispose();
  pieceTable = buildPieceTable(partition, { letterStyle: config.letterStyle, seed: config.paletteSeed });
  material.uniforms.uPieces.value = pieceTable;
}

function exportPieces() {
  if (!partition) return;
  const data = {
    words: partitionWords,
    panel: partition.panel,
    leadWidth: config.leadWidth,
    pieces: partition.pieces.map(({ id, type, polygon, word, letter }) => ({ id, type, word, letter, polygon })),
    junctions: partition.junctions,
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "stained-glass-pieces.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const gui = createGui(config, {
  geometry: () => scheduleGeometry(),
  field: () => rebuildField(),
  palette: () => rebuildPalette(),
  view: () => {
    material.uniforms.uView.value = VIEW_MODES[config.view];
  },
  exportPieces,
});

// ---------------------------------------------------------------------------------
// Words, highlight and public API

let pendingHighlightIndex: number | null = null;
let latestIndex = -1;
let highlightStartedAt = Number.NEGATIVE_INFINITY;

let arrival: ShardArrival | null = null;
let arrivalStartedAt = Number.NEGATIVE_INFINITY;

function activatePendingHighlight() {
  if (pendingHighlightIndex === null) return;
  const index = pendingHighlightIndex;
  pendingHighlightIndex = null;
  latestIndex = index;
  const now = performance.now() / 1000;
  const pieces = partition && pieceTable ? arrivingPieces(partition, index) : [];
  if (pieces.length === 0 || !pieceTable) {
    highlightStartedAt = now;
    return;
  }
  // Nieuw woord: scherven vliegen in, daarna gloeit het woord nog even na.
  arrival?.dispose();
  const reducedMotion = motionPreference.matches;
  arrival = reducedMotion ? null : new ShardArrival(pieces, pieceTable);
  if (arrival) overlayScene.add(arrival.group);
  arrivalStartedAt = now;
  material.uniforms.uArriveWord.value = index;
  const duration = pieces.reduce((max, piece) => Math.max(max, landTime(piece)), 0) + ARRIVAL_TIMING.settle;
  highlightStartedAt = now + duration;
  scheduleArrivalSound(pieces);
}

/** Een warme aanzwelling en één zacht glastikje per letter die landt. */
function scheduleArrivalSound(pieces: ReturnType<typeof arrivingPieces>) {
  playArrival();
  const firstPerLetter = new Map<number, number>();
  for (const piece of pieces) {
    const land = landTime(piece);
    const current = firstPerLetter.get(piece.letter);
    if (current === undefined || land < current) firstPerLetter.set(piece.letter, land);
  }
  [...firstPerLetter.entries()]
    .sort((a, b) => a[1] - b[1])
    .forEach(([letter, land], order) => playTink(land, letter + (order % 2) * 2, 0.9));
}

function getAppendedWordIndex(previousWords: readonly string[], nextWords: readonly string[]) {
  if (nextWords.length <= previousWords.length) return null;
  if (!previousWords.every((word, index) => nextWords[index] === word)) return null;
  return nextWords.length - 1;
}

function setWords(nextWords: readonly string[]) {
  words = normalizeWords(nextWords);
  requestGeometry(words);
}

/**
 * Public API: adds one term to the window. The term is normalized to at most 20
 * characters, saved, broadcast to other tabs, and the new word glows for a while.
 */
export async function addWord(word: string) {
  const normalizedWord = normalizeShardWord(word);
  const nextWords = storeWord(normalizedWord);
  pendingHighlightIndex = nextWords.length - 1;
  setWords(nextWords);
  return normalizedWord;
}

declare global {
  interface Window {
    stainedGlass: {
      addWord: typeof addWord;
      syncWordEvents: typeof syncWordEvents;
      getWords: () => string[];
      getPieces: () => Partition | null;
    };
  }
}

window.stainedGlass = {
  addWord,
  syncWordEvents,
  getWords: () => [...words],
  getPieces: () => partition,
};

function syncWordEvents(events: readonly { wordEventId: string; word: string }[]) {
  const result = addWordEvents(events);
  if (result.addedCount > 0) {
    pendingHighlightIndex = result.words.length - 1;
    setWords(result.words);
  }
  return result;
}

let archiveSyncedOnce = false;

/**
 * Het archief op de MacBook is de bron: het raam toont precies die woorden.
 * Bij de eerste sync na het laden geen animatie; daarna (na een reconnect)
 * vliegt het laatste nieuwe woord in.
 */
function syncArchive(events: readonly { wordEventId: string; word: string }[]) {
  const result = replaceWithArchive(events);
  if (result.changed) {
    pendingHighlightIndex = archiveSyncedOnce && result.addedCount > 0 ? result.words.length - 1 : null;
    setWords(result.words);
  }
  archiveSyncedOnce = true;
  return result;
}

subscribeToWindowWords((nextWords) => {
  pendingHighlightIndex = getAppendedWordIndex(words, nextWords);
  setWords(nextWords);
});
setWords(words);

let visualDevice: ReturnType<typeof connectBrowserDevice> | null = null;
visualDevice = connectBrowserDevice({
  role: "visual",
  device: "three-visual",
  capabilities: ["visual.words", "visual.archive_sync"],
  mode: "live",
  onConnection(connected) {
    if (connected) {
      visualDevice?.send("visual.state", {
        state: "ready",
        activeSessionId: null,
        displayedWordCount: words.length,
      });
    }
  },
  onError(message) {
    console.error("[stained-glass] WebSocket-protocolfout.", message);
  },
  onMessage(message) {
    if (message.type === "visual.archive_sync") {
      try {
        syncArchive(message.payload.events);
        visualDevice?.send("visual.archive_ack", {
          syncId: message.payload.syncId,
          status: "accepted",
          wordCount: words.length,
        });
      } catch (error) {
        console.error("[stained-glass] Archiefsynchronisatie is mislukt.", error);
        visualDevice?.send("visual.archive_ack", {
          syncId: message.payload.syncId,
          status: "rejected",
          wordCount: words.length,
          reason: error instanceof Error ? error.message.slice(0, 120) : "Ongeldige archiefdata.",
        });
      }
    } else if (message.type === "visual.word_add") {
      try {
        syncWordEvents([{
          wordEventId: message.payload.wordEventId,
          word: message.payload.word,
        }]);
        visualDevice?.send("visual.ack", {
          wordEventId: message.payload.wordEventId,
          status: "accepted",
        });
      } catch (error) {
        console.error("[stained-glass] Het nieuwe woord is niet opgeslagen.", error);
        visualDevice?.send("visual.ack", {
          wordEventId: message.payload.wordEventId,
          status: "rejected",
          reason: error instanceof Error ? error.message.slice(0, 120) : "Woord kon niet worden opgeslagen.",
        });
      }
    } else if (message.type === "relay.error") {
      console.error("[stained-glass] Relayfout.", message.payload.code, message.payload.message);
    }
  },
});

window.addEventListener("beforeunload", () => visualDevice?.close());

// Geluid mag pas na een klik/toets (autoplay-beleid); daarna blijft het aan.
const soundButton = document.querySelector<HTMLButtonElement>("#sound-toggle");
onSoundState((state) => {
  if (!soundButton) return;
  soundButton.hidden = state === "on" || state === "unsupported";
  soundButton.textContent = state === "muted" ? "🔇 Geluid uit (M)" : "🔊 Klik om geluid aan te zetten";
});
soundButton?.addEventListener("click", () => {
  void unlockSound().then(() => {
    if (soundButton.textContent?.includes("uit")) toggleMute();
  });
});
const unlock = () => void unlockSound();
window.addEventListener("pointerdown", unlock);
window.addEventListener("keydown", unlock);

let resizeTimer: ReturnType<typeof setTimeout> | undefined;
window.addEventListener("resize", () => {
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  projectionTarget.setSize(size.x, size.y);
  snapshotTarget.setSize(size.x, size.y);
  projectionMapper.resize(window.innerWidth, window.innerHeight);
  material.uniforms.uResolution.value.set(window.innerWidth, window.innerHeight);
  updateOverlayCamera();
  clearTimeout(resizeTimer);
  // The rectangle's width follows the screen, so the lettering is laid out again.
  resizeTimer = setTimeout(() => requestGeometry(words), 250);
});

/** 0..1 glow of the newest word: fade in, gentle pulse, slow fade out. */
function getHighlightStrength(now: number, reducedMotion: boolean) {
  const age = now - highlightStartedAt;
  if (latestIndex < 0 || age < 0 || age > HIGHLIGHT_DURATION) return 0;
  const fadeIn = Math.min(1, age / 0.5);
  const fadeOut = 1 - Math.max(0, (age - (HIGHLIGHT_DURATION - 2)) / 2);
  const pulse = reducedMotion ? 0.8 : 0.65 + 0.35 * (0.5 + 0.5 * Math.sin(age * Math.PI * 1.4));
  return fadeIn * fadeOut * fadeOut * pulse;
}

const motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");

window.addEventListener("keydown", (event) => {
  if (
    event.target instanceof Element
    && event.target.closest("input, textarea, select, button, [contenteditable='true']")
  ) {
    return;
  }
  switch (event.key.toLocaleLowerCase()) {
    case "g":
    case "p":
      projectionGui.toggle();
      break;
    case "t":
      projectionGui.toggleTestCard();
      break;
    case "w":
      projectionGui.toggleWarpUI();
      break;
    case "c":
      gui.toggle();
      break;
    case "m":
      toggleMute();
      break;
    default:
      return;
  }
  event.preventDefault();
});

function animate() {
  requestAnimationFrame(animate);
  const now = performance.now() / 1000;
  const fade = motionPreference.matches ? 1 : Math.min(1, (now - fadeStart) / FADE_DURATION);
  material.uniforms.uFade.value = fade * fade * (3 - 2 * fade);
  const highlight = getHighlightStrength(now, motionPreference.matches);
  material.uniforms.uHighlightWord.value = highlight > 0 ? latestIndex : -1;
  material.uniforms.uHighlight.value = highlight;
  material.uniforms.uTime.value = now;
  material.uniforms.uMotion.value = motionPreference.matches ? 0 : 1;
  const arrivalAge = now - arrivalStartedAt;
  material.uniforms.uArriveAge.value = arrivalAge;
  if (arrival && !arrival.update(arrivalAge)) {
    arrival.dispose();
    arrival = null;
  }
  if (!arrival && material.uniforms.uArriveWord.value >= 0
    && arrivalAge > ARRIVAL_TIMING.flight + 20 * ARRIVAL_TIMING.letterStep + ARRIVAL_TIMING.jitter + 1) {
    material.uniforms.uArriveWord.value = -1;
  }

  renderer.setRenderTarget(projectionTarget);
  renderer.render(scene, camera);
  if (arrival) {
    renderer.autoClear = false;
    renderer.render(overlayScene, overlayCamera);
    renderer.autoClear = true;
  }
  renderer.setRenderTarget(null);
  projectionMapper.render();
}
animate();
