import { afterAll, expect, test } from "bun:test";

// Start de echte appserver op een vrije poort en controleer de MediaPipe-routes.
const port = 3900 + Math.floor(Math.random() * 90);
const proc = Bun.spawn(["bun", `${import.meta.dir}/server.ts`], {
  env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), NODE_ENV: "production" },
  stdout: "ignore",
  stderr: "ignore",
});
afterAll(() => proc.kill());

async function waitForServer() {
  for (let i = 0; i < 100; i += 1) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return;
    } catch { /* nog niet klaar */ }
    await Bun.sleep(100);
  }
  throw new Error("takeaside-server start niet");
}

test("serves MediaPipe wasm locally and blocks path traversal", async () => {
  await waitForServer();
  const wasm = await fetch(`http://127.0.0.1:${port}/mediapipe/wasm/vision_wasm_internal.wasm`, { method: "HEAD" });
  expect(wasm.status).toBe(200);
  expect(wasm.headers.get("content-type")).toBe("application/wasm");
  expect((await fetch(`http://127.0.0.1:${port}/mediapipe/wasm/..%2Fpackage.json`)).status).toBe(404);
  expect((await fetch(`http://127.0.0.1:${port}/mediapipe/models/nope.task`)).status).toBe(404);
  const model = await fetch(`http://127.0.0.1:${port}/mediapipe/models/pose_landmarker_lite.task`, { method: "HEAD" });
  // Het model is lokaal gedownload (zie README); ontbreekt het, dan valt de app terug op de CDN.
  expect([200, 404]).toContain(model.status);
});
