import { FilesetResolver, PoseLandmarker } from "@mediapipe/tasks-vision";

export type Pt = { x: number; y: number }; // genormaliseerd 0..1 in camerabeeld

export type TrackerState =
  | { kind: "empty" } // niemand op de lijn
  | { kind: "tooMany"; count: number } // >1 persoon -> pauze
  | { kind: "tracking"; t: number; dwell: number } // t = 0..1, dwell = 0..1 voortgang lock-in
  | { kind: "locked"; t: number }; // keuze vastgelegd

/**
 * Links/rechts-grens op de gekalibreerde lijn (t = 0 linker-, t = 1
 * rechteruiteinde, gezien vanuit de camera achter de bezoekers).
 * Tussen LEFT_MAX_T en RIGHT_MIN_T ligt de dead-zone: daar telt geen keuze.
 */
export const LEFT_MAX_T = 0.4;
export const RIGHT_MIN_T = 0.6;

export function sideForPosition(t: number): "left" | "right" | null {
  if (!Number.isFinite(t)) return null;
  if (t < LEFT_MAX_T) return "left";
  if (t > RIGHT_MIN_T) return "right";
  return null;
}

export interface TrackerOptions {
  lineA: Pt; // linker uiteinde lijn in camerabeeld
  lineB: Pt; // rechter uiteinde lijn in camerabeeld
  maxOffLine?: number; // max. loodrechte afstand voeten <-> lijn (genormaliseerd), anders "niet op de lijn"
  stillRadius?: number; // hoeveel t mag schommelen en toch als "stilstaan" tellen
  lockMs?: number; // duur stilstaan voor lock-in
  smoothing?: number; // 0..1, hoger = rustiger maar trager (gedefinieerd per frame @30fps)
  onState?: (s: TrackerState) => void;
  onLock?: (t: number) => void;
  /** Mag op deze positie worden vastgelegd? Zo niet, dan blijft de stilstandsteller op 0 (dead-zone). */
  lockable?: (t: number) => boolean;
  /** Wordt aangeroepen als posedetectie herhaaldelijk faalt (bv. geen WebGL). */
  onError?: (message: string) => void;
}

// Moet overeenkomen met de geïnstalleerde @mediapipe/tasks-vision versie,
// anders past de wasm niet bij de JS-bundle.
const MEDIAPIPE_VERSION = "1.2.3";
const CDN_WASM_URL = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}/wasm`;
const CDN_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";
// Lokaal geserveerd door takeaside/server.ts; werkt zonder internet.
const LOCAL_WASM_PATH = "/mediapipe/wasm";
const LOCAL_MODEL_PATH = "/mediapipe/models/pose_landmarker_lite.task";

/** Kies lokale MediaPipe-assets als de appserver ze aanbiedt, anders de CDN. */
export async function resolveMediapipeAssets(
  origin: string = location.origin,
  fetcher: typeof fetch = fetch,
): Promise<{ wasmUrl: string; modelUrl: string; source: "local" | "cdn" }> {
  const available = async (path: string) => {
    try {
      const response = await fetcher(`${origin}${path}`, { method: "HEAD" });
      return response.ok;
    } catch {
      return false;
    }
  };
  const [wasm, model] = await Promise.all([
    available(`${LOCAL_WASM_PATH}/vision_wasm_internal.wasm`),
    available(LOCAL_MODEL_PATH),
  ]);
  return {
    wasmUrl: wasm ? `${origin}${LOCAL_WASM_PATH}` : CDN_WASM_URL,
    modelUrl: model ? `${origin}${LOCAL_MODEL_PATH}` : CDN_MODEL_URL,
    source: wasm && model ? "local" : "cdn",
  };
}

const CALIB_KEY = "line-tracker-calib";

const isPt = (p: unknown): p is Pt =>
  !!p &&
  typeof (p as Pt).x === "number" &&
  typeof (p as Pt).y === "number" &&
  Number.isFinite((p as Pt).x) &&
  Number.isFinite((p as Pt).y);

export function loadCalibration(): { lineA: Pt; lineB: Pt } | null {
  try {
    const raw = localStorage.getItem(CALIB_KEY);
    if (!raw) return null;
    const c = JSON.parse(raw);
    return isPt(c?.lineA) && isPt(c?.lineB)
      ? { lineA: c.lineA, lineB: c.lineB }
      : null;
  } catch {
    return null;
  }
}

export function saveCalibration(lineA: Pt, lineB: Pt) {
  try {
    localStorage.setItem(CALIB_KEY, JSON.stringify({ lineA, lineB }));
  } catch {
    /* ignore */
  }
}

export function clearCalibration() {
  try {
    localStorage.removeItem(CALIB_KEY);
  } catch {
    /* ignore */
  }
}

/** Projecteer punt P op lijnstuk AB. Geeft t (0..1) en loodrechte afstand terug. */
export function projectOnLine(p: Pt, a: Pt, b: Pt) {
  const abx = b.x - a.x,
    aby = b.y - a.y;
  const len2 = abx * abx + aby * aby || 1e-9;
  const raw = ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2;
  const t = Math.min(1, Math.max(0, raw));
  const cx = a.x + t * abx,
    cy = a.y + t * aby;
  const dist = Math.hypot(p.x - cx, p.y - cy);
  return { t, raw, dist };
}

export class LineTracker {
  private landmarker: PoseLandmarker | null = null;
  private stream: MediaStream | null = null;
  private video: HTMLVideoElement;
  private opts: Required<Omit<TrackerOptions, "onState" | "onLock" | "onError" | "lockable">> &
    TrackerOptions;
  private smoothT: number | null = null;
  private anchorT = 0;
  private anchorTime = 0;
  private lastTick = 0;
  private locked = false;
  private running = false;
  private rafId = 0;
  private lastVideoTime = -1;
  private consecutiveFailures = 0;

  constructor(video: HTMLVideoElement, opts: TrackerOptions) {
    this.video = video;
    this.opts = {
      maxOffLine: 0.12,
      stillRadius: 0.04,
      lockMs: 5000,
      smoothing: 0.75,
      ...opts,
    };
  }

  /** Start alleen de camera (nodig vóór kalibratie, anders klik je op een zwart beeld). */
  async startCamera(deviceId?: string) {
    if (this.stream) return;
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        width: { ideal: 1280 },
        height: { ideal: 720 },
        frameRate: { ideal: 30 },
      },
      audio: false,
    });
    this.video.srcObject = this.stream;
    this.video.muted = true;
    this.video.playsInline = true;
    await this.video.play();
  }

  async init(deviceId?: string) {
    await this.startCamera(deviceId);
    if (this.landmarker) return;

    const assets = await resolveMediapipeAssets();
    if (assets.source !== "local") {
      console.warn("[LineTracker] lokale MediaPipe-assets ontbreken; CDN wordt gebruikt (internet nodig).");
    }
    const vision = await FilesetResolver.forVisionTasks(assets.wasmUrl);
    const create = (delegate: "GPU" | "CPU") =>
      PoseLandmarker.createFromOptions(vision, {
        baseOptions: { modelAssetPath: assets.modelUrl, delegate },
        runningMode: "VIDEO",
        numPoses: 3, // >1 nodig om "te veel personen" te kunnen zien
        minPoseDetectionConfidence: 0.5,
        minTrackingConfidence: 0.5,
      });
    // Op een virtueel scherm (Xvfb) is WebGL softwarematig (SwiftShader of
    // llvmpipe); de GPU-delegate is daar veel trager dan XNNPACK op de CPU.
    if (hasSoftwareWebGL()) {
      console.info("[LineTracker] software-WebGL gedetecteerd; CPU-delegate wordt gebruikt.");
      this.landmarker = await create("CPU");
      return;
    }
    try {
      this.landmarker = await create("GPU");
    } catch (err) {
      console.warn("[LineTracker] GPU delegate faalde, val terug op CPU", err);
      this.landmarker = await create("CPU");
    }
  }

  setLine(a: Pt, b: Pt) {
    this.opts.lineA = a;
    this.opts.lineB = b;
    saveCalibration(a, b);
  }

  /** Na een lock-in: klaarzetten voor de volgende stelling. */
  nextStatement() {
    this.locked = false;
    this.resetDwell(performance.now());
  }

  start() {
    if (this.running) return;
    if (!this.landmarker) throw new Error("LineTracker: roep eerst init() aan");
    this.running = true;
    this.resetDwell(performance.now());
    const loop = () => {
      if (!this.running) return;
      try {
        this.tick();
        this.consecutiveFailures = 0;
      } catch (err) {
        this.consecutiveFailures += 1;
        // Niet elke frame loggen: dat legt een trage Pi verder plat.
        if (this.consecutiveFailures <= 3 || this.consecutiveFailures % 300 === 0) {
          console.error("[LineTracker] tick fout", err);
        }
        if (this.consecutiveFailures === 30) {
          this.opts.onError?.(
            `Posedetectie faalt herhaaldelijk: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      this.rafId = requestAnimationFrame(loop);
    };
    this.rafId = requestAnimationFrame(loop);
  }

  stop() {
    this.running = false;
    cancelAnimationFrame(this.rafId);
  }

  /** Alles vrijgeven: loop, camera en model. */
  destroy() {
    this.stop();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
    this.landmarker?.close();
    this.landmarker = null;
  }

  private resetDwell(now: number) {
    this.smoothT = null;
    this.anchorTime = now;
  }

  /** Voetpunt = midden van hielen/enkels (zichtbaar van achteren). */
  private feetPoint(
    lm: { x: number; y: number; visibility?: number }[],
  ): Pt | null {
    const ids = [29, 30, 27, 28]; // L-hiel, R-hiel, L-enkel, R-enkel
    const pts = ids
      .map((i) => lm[i])
      .filter(
        (p): p is { x: number; y: number; visibility?: number } =>
          !!p && (p.visibility ?? 1) > 0.4,
      );
    if (pts.length === 0) return null;
    return {
      x: pts.reduce((s, p) => s + p.x, 0) / pts.length,
      y: pts.reduce((s, p) => s + p.y, 0) / pts.length,
    };
  }

  private emit(s: TrackerState) {
    this.opts.onState?.(s);
  }

  private tick() {
    const landmarker = this.landmarker;
    if (
      !landmarker ||
      this.video.readyState < 2 ||
      this.video.currentTime === this.lastVideoTime
    )
      return;
    this.lastVideoTime = this.video.currentTime;

    const now = performance.now();
    const dt = this.lastTick ? now - this.lastTick : 33;
    this.lastTick = now;

    const res = landmarker.detectForVideo(this.video, now);
    const { lineA, lineB, maxOffLine, stillRadius, lockMs, smoothing } =
      this.opts;

    // Alleen personen waarvan de voeten op/naast de lijn staan tellen mee.
    const onLine = res.landmarks
      .map((lm) => this.feetPoint(lm))
      .filter((p): p is Pt => !!p)
      .map((p) => projectOnLine(p, lineA, lineB))
      .filter((r) => r.dist <= maxOffLine && r.raw > -0.1 && r.raw < 1.1);

    if (onLine.length === 0) {
      this.resetDwell(now);
      if (!this.locked) this.emit({ kind: "empty" });
      return;
    }
    if (onLine.length > 1) {
      this.resetDwell(now); // lock-in timer resetten
      this.emit({ kind: "tooMany", count: onLine.length });
      return;
    }
    if (this.locked) return; // wacht op nextStatement()

    const t = onLine[0]!.t;
    if (this.smoothT === null) {
      // Eerste meting na reset: anker hier leggen, timer loopt vanaf nu.
      this.smoothT = t;
      this.anchorT = t;
      this.anchorTime = now;
    } else {
      // Framerate-onafhankelijke EMA (smoothing is gedefinieerd per 33ms frame).
      const k = Math.pow(smoothing, dt / 33);
      this.smoothT = k * this.smoothT + (1 - k) * t;
    }

    // Stilstaan-detectie: blijft t binnen stillRadius rond het ankerpunt?
    if (Math.abs(this.smoothT - this.anchorT) > stillRadius) {
      this.anchorT = this.smoothT;
      this.anchorTime = now;
    }
    if (this.opts.lockable && !this.opts.lockable(this.smoothT)) {
      this.anchorT = this.smoothT;
      this.anchorTime = now;
    }
    const dwell = Math.min(1, (now - this.anchorTime) / lockMs);

    if (dwell >= 1) {
      this.locked = true;
      this.emit({ kind: "locked", t: this.smoothT });
      this.opts.onLock?.(this.smoothT);
    } else {
      this.emit({ kind: "tracking", t: this.smoothT, dwell });
    }
  }
}

/** True als WebGL alleen softwarematig beschikbaar is (geen echte GPU). */
export function hasSoftwareWebGL(): boolean {
  try {
    const gl = document.createElement("canvas").getContext("webgl2")
      ?? document.createElement("canvas").getContext("webgl");
    if (!gl) return true;
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const renderer = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return /swiftshader|llvmpipe|softpipe|software/i.test(renderer);
  } catch {
    return false;
  }
}

/**
 * Rechthoek van het echte videobeeld binnen het <video>-element, rekening
 * houdend met object-fit (contain/cover) zodat klik-coördinaten overeenkomen
 * met de genormaliseerde coördinaten van MediaPipe.
 */
function videoContentRect(video: HTMLVideoElement) {
  const r = video.getBoundingClientRect();
  const vw = video.videoWidth || r.width;
  const vh = video.videoHeight || r.height;
  const fit = getComputedStyle(video).objectFit;
  let scale: number;
  if (fit === "cover") scale = Math.max(r.width / vw, r.height / vh);
  else if (fit === "fill") return r;
  else scale = Math.min(r.width / vw, r.height / vh); // contain (video default)
  const w = vw * scale,
    h = vh * scale;
  return {
    left: r.left + (r.width - w) / 2,
    top: r.top + (r.height - h) / 2,
    width: w,
    height: h,
  };
}

/**
 * Eenvoudige kalibratie: toon de video, klik eerst het linker- en dan het
 * rechteruiteinde van de tape-lijn. Resultaat wordt in localStorage bewaard.
 * Camera moet al lopen (tracker.startCamera()).
 * Zet `mirrored` op true als de video met CSS gespiegeld getoond wordt.
 */
export function calibrateByClicks(
  video: HTMLVideoElement,
  {
    mirrored = false,
    onPoint,
    signal,
  }: {
    mirrored?: boolean;
    /** Wordt na elke geldige klik aangeroepen, voor directe feedback. */
    onPoint?: (points: readonly Pt[]) => void;
    /** Breekt de kalibratie af; de promise wordt dan verworpen. */
    signal?: AbortSignal;
  } = {},
): Promise<{ lineA: Pt; lineB: Pt }> {
  return new Promise((resolve, reject) => {
    const pts: Pt[] = [];
    const cleanup = () => {
      video.removeEventListener("click", handler);
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException("Kalibratie geannuleerd", "AbortError"));
    };
    const handler = (e: MouseEvent) => {
      const r = videoContentRect(video);
      let x = (e.clientX - r.left) / r.width;
      const y = (e.clientY - r.top) / r.height;
      if (x < 0 || x > 1 || y < 0 || y > 1) return; // klik naast het beeld
      if (mirrored) x = 1 - x;
      pts.push({ x, y });
      onPoint?.(pts);
      if (pts.length === 2) {
        cleanup();
        // Zorg dat A altijd links ligt (t=0 = links), ook als men rechts begon.
        const [a, b] = pts[0]!.x <= pts[1]!.x ? pts : [pts[1]!, pts[0]!];
        saveCalibration(a!, b!);
        resolve({ lineA: a!, lineB: b! });
      }
    };
    if (signal?.aborted) return onAbort();
    signal?.addEventListener("abort", onAbort);
    video.addEventListener("click", handler);
  });
}

/*
Gebruik (bv. in terminal.ts):

  const video = document.querySelector("video")!;
  const tracker = new LineTracker(video, {
    lineA: { x: 0, y: 0.9 },
    lineB: { x: 1, y: 0.9 },
    onState: (s) => updateTerminalUI(s), // live positie + lock-in balk
    onLock: (t) => {
      saveAnswer(currentStatement, t); // 0 = links ("oneens"), 1 = rechts ("eens")
      setTimeout(() => {
        showNextStatement();
        tracker.nextStatement();
      }, 1500);
    },
  });

  await tracker.startCamera();                // eerst beeld, dan pas kalibreren
  const calib = loadCalibration() ?? (await calibrateByClicks(video));
  tracker.setLine(calib.lineA, calib.lineB);
  await tracker.init();
  tracker.start();
*/
