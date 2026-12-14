import {
  LEFT_MAX_T,
  LineTracker,
  RIGHT_MIN_T,
  calibrateByClicks,
  loadCalibration,
  sideForPosition,
  type Pt,
  type TrackerState,
} from "./main.ts";
import { connectBrowserDevice } from "../shared/browser-client";
import { createUuid } from "../shared/uuid";

const video = document.querySelector("video")!;
const canvas = document.querySelector("canvas")!;
const ctx = canvas.getContext("2d")!;
const connectionEl = document.getElementById("connection")!;
const sessionEl = document.getElementById("session")!;
const statusEl = document.getElementById("camera-status")!;
const barEl = document.querySelector<HTMLDivElement>("#bar > div")!;

let line: { lineA: Pt; lineB: Pt } | null = null;
let lastT: number | null = null;
let tracker: LineTracker | null = null;
let trackerReady = false;
let collecting = false;
let calibrating = false;
let calibrationPoints: readonly Pt[] = [];
let calibrationAbort: AbortController | null = null;
let sessionId: string | null = null;
let activeQuestionIndex: number | null = null;
let activeQuestion: { id: string; count: number; left: string; right: string } | null = null;
let pendingAnswerId: string | null = null;
let lastStateKey = "";
let lastStateSentAt = 0;

const device = connectBrowserDevice({
  role: "camera",
  device: "takeaside-pi-a",
  capabilities: ["camera.line_tracker", "camera.answer_mapping"],
  mode: "live",
  onConnection(connected) {
    connectionEl.textContent = connected
      ? "Verbonden met MacBook"
      : "Verbinding verbroken — opnieuw verbinden…";
    connectionEl.dataset.connected = String(connected);
    if (!connected) setCollecting(false);
  },
  onError(message) {
    connectionEl.textContent = message;
    connectionEl.dataset.connected = "false";
  },
  onMessage(message) {
    if (message.type === "session.start") {
      sessionId = message.payload.sessionId;
      activeQuestionIndex = null;
      activeQuestion = null;
      pendingAnswerId = null;
      setCollecting(false);
      sessionEl.textContent = "Sessie gestart — wachten op de vraag";
    } else if (message.type === "question.current") {
      if (sessionId && sessionId !== message.payload.sessionId) return;
      sessionId = message.payload.sessionId;
      activeQuestionIndex = message.payload.questionIndex;
      activeQuestion = {
        id: message.payload.questionId,
        count: message.payload.questionCount,
        left: message.payload.leftOption,
        right: message.payload.rightOption,
      };
      pendingAnswerId = null;
      lastStateKey = "";
      tracker?.nextStatement();
      setCollecting(false);
      sessionEl.textContent =
        `Vraag ${message.payload.questionIndex} van ${message.payload.questionCount} — wacht op het display`;
    } else if (message.type === "session.state") {
      if (message.payload.sessionId !== sessionId) return;
      const canTrack =
        message.payload.phase === "collecting"
        && message.payload.questionIndex === activeQuestionIndex;
      setCollecting(canTrack);
      if (canTrack) {
        sessionEl.textContent =
          `Vraag ${activeQuestionIndex} van ${activeQuestion?.count ?? "?"} — kies links of rechts en blijf staan`;
      } else if (message.payload.phase === "completed") {
        sessionEl.textContent = "Sessie afgerond";
      } else if (message.payload.message) {
        sessionEl.textContent = message.payload.message;
      } else if (message.payload.phase !== "starting") {
        sessionEl.textContent = "Camera wacht op de volgende vraag";
      }
    } else if (message.type === "session.answer_ack") {
      if (message.payload.answerId !== pendingAnswerId) return;
      pendingAnswerId = null;
      if (message.payload.status === "accepted") {
        statusEl.textContent = "Antwoord ontvangen — volgende vraag komt eraan";
      } else {
        statusEl.textContent = `Antwoord geweigerd: ${message.payload.reason ?? "onbekende reden"}`;
        tracker?.nextStatement();
      }
    } else if (message.type === "relay.error") {
      connectionEl.textContent = message.payload.message;
      connectionEl.dataset.connected = "false";
    }
  },
});

function setCollecting(value: boolean) {
  collecting = value;
  if (!trackerReady || !tracker) return;
  if (collecting && !calibrating) tracker.start();
  else tracker.stop();
}

function sendCameraState(payload:
  | { state: "empty" }
  | { state: "tooMany"; count: number }
  | { state: "tracking"; dwell: number },
) {
  if (!collecting) return;
  const now = performance.now();
  const key = JSON.stringify(payload);
  if (payload.state === "tracking" && now - lastStateSentAt < 100) return;
  if (payload.state !== "tracking" && key === lastStateKey) return;
  if (device.send("camera.state", payload)) {
    lastStateKey = key;
    lastStateSentAt = now;
  }
}

// Teken de lijn en de huidige positie bovenop de video.
function draw() {
  const r = video.getBoundingClientRect();
  canvas.width = r.width;
  canvas.height = r.height;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (video.videoWidth) {
    const s = Math.min(r.width / video.videoWidth, r.height / video.videoHeight);
    const w = video.videoWidth * s, h = video.videoHeight * s;
    const ox = (r.width - w) / 2, oy = (r.height - h) / 2;
    const px = (p: Pt) => [ox + p.x * w, oy + p.y * h] as const;
    if (calibrating) drawCalibrationPoints(calibrationPoints.map(px));
    else if (line) drawLine(px(line.lineA), px(line.lineB));
  }
  requestAnimationFrame(draw);
}

function drawCalibrationPoints(points: (readonly [number, number])[]) {
  ctx.fillStyle = "#f87171";
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 2;
  for (const [x, y] of points) {
    ctx.beginPath();
    ctx.arc(x, y, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
}

function drawLine([ax, ay]: readonly [number, number], [bx, by]: readonly [number, number]) {
  ctx.strokeStyle = "#facc15";
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
  // Dead-zone (midden) aanduiden: daar telt geen keuze.
  const at = (t: number) => [ax + (bx - ax) * t, ay + (by - ay) * t] as const;
  const [dx1, dy1] = at(LEFT_MAX_T), [dx2, dy2] = at(RIGHT_MIN_T);
  ctx.strokeStyle = "#ef4444";
  ctx.lineWidth = 6;
  ctx.beginPath(); ctx.moveTo(dx1, dy1); ctx.lineTo(dx2, dy2); ctx.stroke();
  if (lastT !== null) {
    ctx.fillStyle = "#4ade80";
    ctx.beginPath();
    ctx.arc(ax + (bx - ax) * lastT, ay + (by - ay) * lastT, 10, 0, Math.PI * 2);
    ctx.fill();
  }
}

function onState(s: TrackerState) {
  switch (s.kind) {
    case "empty":
      lastT = null; barEl.style.width = "0";
      statusEl.textContent = "Niemand op de lijn";
      sendCameraState({ state: "empty" });
      break;
    case "tooMany":
      lastT = null; barEl.style.width = "0";
      statusEl.textContent = `Te veel personen (${s.count})`;
      sendCameraState({ state: "tooMany", count: s.count });
      break;
    case "tracking":
      lastT = s.t; barEl.style.width = `${s.dwell * 100}%`;
      statusEl.textContent = describePosition(s.t);
      sendCameraState({ state: "tracking", dwell: s.dwell });
      break;
    case "locked":
      lastT = s.t; barEl.style.width = "100%";
      sendCameraState({ state: "tracking", dwell: 1 });
      break;
  }
}

function describePosition(t: number) {
  const side = sideForPosition(t);
  const option = side === "left" ? activeQuestion?.left : side === "right" ? activeQuestion?.right : null;
  if (!side) return `Midden (t = ${t.toFixed(2)}) — stap naar links of rechts`;
  return `${side === "left" ? "Links" : "Rechts"}${option ? `: ${option}` : ""} (t = ${t.toFixed(2)})`;
}

/** Na stilstand: zet de positie om naar links/rechts en stuur het antwoord. */
function sendLockedAnswer(t: number) {
  const side = sideForPosition(t);
  if (!side || !collecting || !sessionId || !activeQuestion || activeQuestionIndex === null) {
    tracker?.nextStatement();
    return;
  }
  const answerId = createUuid();
  const sent = device.send("camera.answer_locked", {
    sessionId,
    questionId: activeQuestion.id,
    questionIndex: activeQuestionIndex,
    side,
    answerId,
  });
  if (!sent) {
    statusEl.textContent = "Antwoord niet verstuurd (geen verbinding) — blijf staan om opnieuw te proberen";
    tracker?.nextStatement();
    return;
  }
  pendingAnswerId = answerId;
  const option = side === "left" ? activeQuestion.left : activeQuestion.right;
  statusEl.textContent = `Antwoord vastgelegd: ${side === "left" ? "links" : "rechts"} — ${option}`;
}

const DEFAULT_LINE = { lineA: { x: 0.1, y: 0.9 }, lineB: { x: 0.9, y: 0.9 } };
const calibrationEl = document.getElementById("calibration")!;
const lineTracker = new LineTracker(video, {
  ...DEFAULT_LINE,
  onState,
  // Dead-zone in het midden: daar loopt de stilstandsteller niet op.
  lockable: (t) => sideForPosition(t) !== null,
  onLock: sendLockedAnswer,
  onError(message) {
    statusEl.textContent = `${message} — herlaad de pagina of herstart de camera-Pi.`;
  },
});
tracker = lineTracker;

function showCalibration(saved: boolean) {
  calibrationEl.textContent = saved
    ? "Kalibratie: opgeslagen lijn"
    : "Kalibratie: standaardlijn — klik 'Opnieuw kalibreren' en daarna links en rechts op de vloerlijn";
  calibrationEl.dataset.saved = String(saved);
}

const recalButton = document.getElementById("recal") as HTMLButtonElement;
const CALIBRATION_HINT = "Kalibreren: klik op het LINKER-uiteinde van de vloerlijn (Esc = annuleren)";

async function calibrate() {
  if (calibrating) return;
  calibrating = true;
  calibrationPoints = [];
  calibrationAbort = new AbortController();
  recalButton.textContent = "Annuleren";
  lineTracker.stop();
  lastT = null;
  barEl.style.width = "0";
  statusEl.textContent = "Tracking gepauzeerd tijdens kalibratie";
  calibrationEl.textContent = CALIBRATION_HINT;
  calibrationEl.dataset.saved = "pending";
  try {
    line = await calibrateByClicks(video, {
      signal: calibrationAbort.signal,
      onPoint(points) {
        calibrationPoints = [...points];
        if (points.length === 1) {
          calibrationEl.textContent =
            "Punt 1 gezet — klik nu op het RECHTER-uiteinde van de vloerlijn (Esc = annuleren)";
        }
      },
    });
    lineTracker.setLine(line.lineA, line.lineB);
    showCalibration(true);
    statusEl.textContent = trackerReady
      ? "Kalibratie opgeslagen"
      : "Kalibratie opgeslagen — model laden…";
  } catch {
    // Geannuleerd: de vorige (opgeslagen of standaard)lijn blijft actief.
    showCalibration(Boolean(loadCalibration()));
    statusEl.textContent = "Kalibratie geannuleerd — vorige lijn blijft actief";
  } finally {
    calibrating = false;
    calibrationPoints = [];
    calibrationAbort = null;
    recalButton.textContent = "Opnieuw kalibreren";
    setCollecting(collecting);
  }
}

/**
 * Kalibratie op afstand (vanaf de MacBook via ./expo/calibrate.sh en de lokale
 * DevTools-poort van de Pi). Alleen bereikbaar via de SSH-tunnel; er gaat geen
 * beeld naar de coordinator. `snapshot` geeft één JPEG van het huidige
 * camerabeeld terug voor de kalibratiepagina; niets wordt bewaard.
 */
declare global {
  interface Window {
    schervenCalibration?: {
      snapshot(maxWidth?: number): { image: string; line: { lineA: Pt; lineB: Pt } | null; saved: boolean } | null;
      set(lineA: Pt, lineB: Pt): void;
    };
  }
}
const validPoint = (p: Pt) => Number.isFinite(p?.x) && Number.isFinite(p?.y)
  && p.x >= 0 && p.x <= 1 && p.y >= 0 && p.y <= 1;
window.schervenCalibration = {
  snapshot(maxWidth = 960) {
    if (!video.videoWidth) return null;
    const scale = Math.min(1, maxWidth / video.videoWidth);
    const snap = document.createElement("canvas");
    snap.width = Math.round(video.videoWidth * scale);
    snap.height = Math.round(video.videoHeight * scale);
    snap.getContext("2d")!.drawImage(video, 0, 0, snap.width, snap.height);
    return { image: snap.toDataURL("image/jpeg", 0.75), line, saved: Boolean(loadCalibration()) };
  },
  set(lineA, lineB) {
    if (!validPoint(lineA) || !validPoint(lineB)) throw new RangeError("Ongeldige kalibratiepunten.");
    const [a, b] = lineA.x <= lineB.x ? [lineA, lineB] : [lineB, lineA];
    if (calibrating) calibrationAbort?.abort();
    line = { lineA: a, lineB: b };
    lineTracker.setLine(a, b);
    showCalibration(true);
    statusEl.textContent = "Kalibratie ontvangen van de MacBook";
  },
};

recalButton.addEventListener("click", () => {
  if (calibrating) calibrationAbort?.abort();
  else void calibrate();
});
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && calibrating) calibrationAbort?.abort();
});

requestAnimationFrame(draw);
window.addEventListener("beforeunload", () => {
  device.close();
  lineTracker.destroy();
});

try {
  await lineTracker.startCamera();
  // Niet blokkeren op kalibratie: de camera-Pi draait vaak zonder scherm.
  // Zonder opgeslagen lijn gebruikt de tracker de standaardlijn en blijft
  // herkalibreren mogelijk via de knop (bv. via VNC of een tijdelijk scherm).
  const saved = loadCalibration();
  line = saved ?? DEFAULT_LINE;
  if (saved) lineTracker.setLine(saved.lineA, saved.lineB);
  showCalibration(Boolean(saved));
  statusEl.textContent = "Model laden…";
  await lineTracker.init();
  trackerReady = true;
  if (collecting && !calibrating) lineTracker.start();
  else if (!calibrating) statusEl.textContent = "Camera gereed — wacht op een actieve vraag";
} catch (error) {
  statusEl.textContent = `Camera kon niet worden gestart: ${errorMessage(error)}`;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
