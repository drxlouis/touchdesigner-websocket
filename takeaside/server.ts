import index from "./index.html";
import { join, normalize } from "node:path";

// MediaPipe-assets worden lokaal geserveerd, zodat de camera ook werkt op een
// IoT-netwerk zonder (of met gefilterd) internet. app.ts valt terug op de CDN
// als deze bestanden ontbreken.
const WASM_DIR = join(import.meta.dir, "node_modules/@mediapipe/tasks-vision/wasm");
const MODEL_DIR = join(import.meta.dir, "models");

const server = Bun.serve({
  hostname: process.env.HOST ?? "127.0.0.1",
  port: Number(process.env.PORT ?? 3001),
  routes: {
    "/": index,
    "/mediapipe/wasm/:file": (request) => serveFrom(WASM_DIR, request.params.file),
    "/mediapipe/models/:file": (request) => serveFrom(MODEL_DIR, request.params.file),
  },
  development: process.env.NODE_ENV === "production"
    ? false
    : { hmr: true, console: true },
});

async function serveFrom(directory: string, name: string) {
  // Alleen platte bestandsnamen; geen paden buiten de assetmap.
  if (!/^[\w.-]+$/.test(name)) return new Response("Niet gevonden", { status: 404 });
  const path = normalize(join(directory, name));
  if (!path.startsWith(directory)) return new Response("Niet gevonden", { status: 404 });
  const file = Bun.file(path);
  if (!(await file.exists())) return new Response("Niet gevonden", { status: 404 });
  const type = name.endsWith(".wasm")
    ? "application/wasm"
    : name.endsWith(".js")
      ? "text/javascript"
      : "application/octet-stream";
  return new Response(file, {
    headers: { "content-type": type, "cache-control": "public, max-age=86400" },
  });
}

console.log(`takeaside: ${server.url}`);
