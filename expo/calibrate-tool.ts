/**
 * Kalibratie zonder VNC. Draait op de MacBook (alleen 127.0.0.1) en praat via
 * een SSH-tunnel met de lokale DevTools-poort van Chromium op de camera-Pi.
 * Toont één stilstaand camerabeeld per keer; klikken gebeurt lokaal, alleen de
 * twee punten gaan naar de Pi. Beelden worden niet bewaard of gelogd.
 *
 *   bun expo/calibrate-tool.ts <cdp-poort> <ui-poort>
 */
const CDP_PORT = Number(process.argv[2] ?? 9333);
const UI_PORT = Number(process.argv[3] ?? 4321);

type Pt = { x: number; y: number };

async function cameraPage() {
  const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json`)).json() as {
    type: string;
    url: string;
    webSocketDebuggerUrl: string;
  }[];
  const page = targets.find((target) => target.type === "page" && target.url.includes(":3001"));
  if (!page) throw new Error("Camerapagina niet gevonden op de Pi (draait ./expo/start.sh?).");
  return page.webSocketDebuggerUrl;
}

/** Eén expressie uitvoeren in de camerapagina en de waarde teruggeven. */
async function evaluate<T>(expression: string): Promise<T> {
  const socket = new WebSocket(await cameraPage());
  try {
    await new Promise<void>((resolve, reject) => {
      socket.onopen = () => resolve();
      socket.onerror = () => reject(new Error("Geen verbinding met de camerapagina."));
    });
    const reply = await new Promise<{ result?: { result?: { value?: T }; exceptionDetails?: { exception?: { description?: string } } } }>(
      (resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("De camerapagina antwoordt niet.")), 10_000);
        socket.onmessage = (event) => {
          const message = JSON.parse(String(event.data));
          if (message.id !== 1) return;
          clearTimeout(timer);
          resolve(message);
        };
        socket.send(JSON.stringify({
          id: 1,
          method: "Runtime.evaluate",
          params: { expression, returnByValue: true, awaitPromise: true },
        }));
      },
    );
    const exception = reply.result?.exceptionDetails?.exception?.description;
    if (exception) throw new Error(exception.split("\n")[0]);
    return reply.result?.result?.value as T;
  } finally {
    socket.close();
  }
}

const isPoint = (p: unknown): p is Pt => typeof p === "object" && p !== null
  && Number.isFinite((p as Pt).x) && Number.isFinite((p as Pt).y)
  && (p as Pt).x >= 0 && (p as Pt).x <= 1 && (p as Pt).y >= 0 && (p as Pt).y <= 1;

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: UI_PORT,
  async fetch(request) {
    const url = new URL(request.url);
    try {
      if (url.pathname === "/") return new Response(PAGE, { headers: { "content-type": "text/html; charset=utf-8" } });
      if (url.pathname === "/snapshot") {
        const snap = await evaluate("window.schervenCalibration ? window.schervenCalibration.snapshot(960) : 'missing'");
        if (snap === "missing") throw new Error("De camera-app op de Pi is te oud; start ./expo/start.sh opnieuw.");
        if (!snap) throw new Error("Nog geen camerabeeld (webcam start nog).");
        return Response.json(snap, { headers: { "cache-control": "no-store" } });
      }
      if (url.pathname === "/save" && request.method === "POST") {
        const body = await request.json() as { lineA?: unknown; lineB?: unknown };
        if (!isPoint(body.lineA) || !isPoint(body.lineB)) return Response.json({ error: "Ongeldige punten." }, { status: 400 });
        await evaluate(`window.schervenCalibration.set(${JSON.stringify(body.lineA)}, ${JSON.stringify(body.lineB)})`);
        return Response.json({ ok: true });
      }
      return new Response("Niet gevonden", { status: 404 });
    } catch (error) {
      return Response.json({ error: error instanceof Error ? error.message : String(error) }, { status: 502 });
    }
  },
});
console.log(`Kalibratiepagina: http://127.0.0.1:${server.port}/`);

const PAGE = /* html */ `<!doctype html>
<html lang="nl"><head><meta charset="utf-8"><title>Camera kalibreren — Scherven van Morgen</title>
<style>
  body { margin: 0; background: #111; color: #eee; font: 15px/1.45 system-ui, sans-serif; }
  main { max-width: 1000px; margin: 0 auto; padding: 18px; }
  h1 { font-size: 20px; margin: 0 0 6px; }
  #wrap { position: relative; margin: 12px 0; cursor: crosshair; background: #000; line-height: 0; }
  #wrap img { width: 100%; display: block; user-select: none; -webkit-user-drag: none; }
  #wrap canvas { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
  .bar { display: flex; gap: 10px; align-items: center; flex-wrap: wrap; }
  button { padding: 9px 14px; border-radius: 8px; border: 1px solid #555; background: #222; color: #eee; font: inherit; cursor: pointer; }
  button.primary { background: #facc15; color: #111; border-color: #facc15; font-weight: 600; }
  button:disabled { opacity: .4; cursor: default; }
  #msg { color: #facc15; font-weight: 600; }
  #err { color: #fca5a5; }
  .legend span { margin-right: 14px; }
</style></head><body><main>
<h1>Camera kalibreren</h1>
<p>Klik op het <b>LINKER</b>- en daarna het <b>RECHTER</b>-uiteinde van de vloerlijn (gezien vanuit de camera).
Controleer de lijn en klik <b>Opslaan op de Pi</b>.</p>
<div class="bar">
  <button id="refresh">Nieuw camerabeeld</button>
  <label><input type="checkbox" id="live"> elke 2 s vernieuwen</label>
  <button id="reset">Punten wissen</button>
  <button id="save" class="primary" disabled>Opslaan op de Pi</button>
  <span id="msg"></span> <span id="err"></span>
</div>
<div id="wrap"><img id="img" alt="Camerabeeld"><canvas id="overlay"></canvas></div>
<p class="legend"><span style="color:#facc15">━ huidige / nieuwe lijn</span><span style="color:#ef4444">━ midden (dead-zone, telt niet)</span><span style="color:#f87171">● gekozen punten</span></p>
</main>
<script>
const img = document.getElementById("img"), canvas = document.getElementById("overlay"), ctx = canvas.getContext("2d");
const msg = document.getElementById("msg"), err = document.getElementById("err"), saveBtn = document.getElementById("save");
let current = null, points = [], timer = null;
const LEFT = 0.4, RIGHT = 0.6;
function draw() {
  const r = img.getBoundingClientRect();
  canvas.width = r.width; canvas.height = r.height;
  ctx.clearRect(0, 0, r.width, r.height);
  const P = (p) => [p.x * r.width, p.y * r.height];
  const line = points.length === 2 ? { lineA: points[0], lineB: points[1] } : (points.length ? null : current);
  if (line) {
    const [ax, ay] = P(line.lineA), [bx, by] = P(line.lineB);
    ctx.lineWidth = 4; ctx.strokeStyle = "#facc15";
    ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
    const at = (t) => [ax + (bx - ax) * t, ay + (by - ay) * t];
    const [x1, y1] = at(LEFT), [x2, y2] = at(RIGHT);
    ctx.lineWidth = 8; ctx.strokeStyle = "#ef4444";
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
  }
  for (const p of points) {
    const [x, y] = P(p);
    ctx.fillStyle = "#f87171"; ctx.strokeStyle = "#fff"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(x, y, 9, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
}
async function refresh() {
  err.textContent = "";
  try {
    const res = await fetch("/snapshot", { cache: "no-store" });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    img.src = data.image; current = data.line;
    if (!points.length) msg.textContent = data.saved ? "Huidige lijn: opgeslagen kalibratie." : "Huidige lijn: standaardlijn (nog niet gekalibreerd).";
    img.onload = draw;
  } catch (e) { err.textContent = "Fout: " + e.message; }
}
document.getElementById("wrap").addEventListener("click", (e) => {
  const r = img.getBoundingClientRect();
  const p = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
  if (p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1) return;
  if (points.length === 2) points = [];
  points.push(p);
  msg.textContent = points.length === 1 ? "Punt 1 gezet — klik nu het RECHTER-uiteinde." : "Twee punten gezet — klik 'Opslaan op de Pi'.";
  saveBtn.disabled = points.length !== 2;
  draw();
});
document.getElementById("reset").onclick = () => { points = []; saveBtn.disabled = true; msg.textContent = ""; draw(); };
document.getElementById("refresh").onclick = refresh;
document.getElementById("live").onchange = (e) => { clearInterval(timer); if (e.target.checked) timer = setInterval(refresh, 2000); };
saveBtn.onclick = async () => {
  err.textContent = ""; saveBtn.disabled = true;
  try {
    const res = await fetch("/save", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ lineA: points[0], lineB: points[1] }) });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    points = []; msg.textContent = "✔ Opgeslagen op de Pi. De camera gebruikt nu deze lijn.";
    await refresh();
  } catch (e) { err.textContent = "Opslaan mislukt: " + e.message; saveBtn.disabled = false; }
};
window.addEventListener("resize", draw);
refresh();
</script></body></html>`;
