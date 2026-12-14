import { describe, expect, test } from "bun:test";
import { calibrateByClicks, projectOnLine, resolveMediapipeAssets, sideForPosition } from "./main";

describe("resolveMediapipeAssets", () => {
  test("uses the local Pi server when wasm and model are available", async () => {
    const requested: string[] = [];
    const assets = await resolveMediapipeAssets("http://127.0.0.1:3001", (async (input: RequestInfo | URL) => {
      requested.push(String(input));
      return new Response(null, { status: 200 });
    }) as typeof fetch);
    expect(assets).toEqual({
      wasmUrl: "http://127.0.0.1:3001/mediapipe/wasm",
      modelUrl: "http://127.0.0.1:3001/mediapipe/models/pose_landmarker_lite.task",
      source: "local",
    });
    expect(requested).toHaveLength(2);
  });

  test("falls back to the CDN when local assets are missing or the check fails", async () => {
    const missing = await resolveMediapipeAssets("http://127.0.0.1:3001", (async () => (
      new Response(null, { status: 404 })
    )) as unknown as typeof fetch);
    expect(missing.source).toBe("cdn");
    expect(missing.wasmUrl).toStartWith("https://cdn.jsdelivr.net/");
    expect(missing.modelUrl).toStartWith("https://storage.googleapis.com/");

    const offline = await resolveMediapipeAssets("http://127.0.0.1:3001", (async () => {
      throw new TypeError("network down");
    }) as unknown as typeof fetch);
    expect(offline.source).toBe("cdn");
  });
});

describe("projectOnLine", () => {
  test("maps feet onto the calibrated line as t in 0..1", () => {
    const a = { x: 0.1, y: 0.9 };
    const b = { x: 0.9, y: 0.9 };
    expect(projectOnLine({ x: 0.5, y: 0.9 }, a, b).t).toBeCloseTo(0.5);
    expect(projectOnLine({ x: 0.1, y: 0.95 }, a, b)).toMatchObject({ t: 0, dist: expect.closeTo(0.05) });
    const outside = projectOnLine({ x: 1.0, y: 0.9 }, a, b);
    expect(outside.t).toBe(1);
    expect(outside.raw).toBeGreaterThan(1);
  });
});

describe("calibrateByClicks", () => {
  function fakeVideo() {
    const target = new EventTarget();
    (globalThis as any).getComputedStyle ??= () => ({ objectFit: "contain" });
    return Object.assign(target, {
      videoWidth: 100,
      videoHeight: 100,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 100, height: 100 }),
    }) as unknown as HTMLVideoElement;
  }
  const click = (video: HTMLVideoElement, x: number, y: number) =>
    video.dispatchEvent(Object.assign(new Event("click"), { clientX: x, clientY: y }));

  test("meldt elk punt en sorteert links/rechts", async () => {
    const video = fakeVideo();
    const seen: number[] = [];
    const result = calibrateByClicks(video, { onPoint: (p) => seen.push(p.length) });
    click(video, 80, 90);
    click(video, 500, 500); // naast het beeld: genegeerd
    click(video, 20, 90);
    expect(seen).toEqual([1, 2]);
    expect(await result).toEqual({ lineA: { x: 0.2, y: 0.9 }, lineB: { x: 0.8, y: 0.9 } });
  });

  test("annuleren verwerpt en negeert latere klikken", async () => {
    const video = fakeVideo();
    const abort = new AbortController();
    const seen: number[] = [];
    const result = calibrateByClicks(video, { signal: abort.signal, onPoint: (p) => seen.push(p.length) });
    click(video, 10, 10);
    abort.abort();
    click(video, 90, 10);
    await expect(result).rejects.toThrow("geannuleerd");
    expect(seen).toEqual([1]);
  });
});

describe("sideForPosition (links/rechts met dead-zone)", () => {
  test("links onder 0.4, rechts boven 0.6, ertussen geen keuze", () => {
    expect(sideForPosition(0)).toBe("left");
    expect(sideForPosition(0.39)).toBe("left");
    expect(sideForPosition(0.4)).toBeNull();
    expect(sideForPosition(0.5)).toBeNull();
    expect(sideForPosition(0.6)).toBeNull();
    expect(sideForPosition(0.61)).toBe("right");
    expect(sideForPosition(1)).toBe("right");
    expect(sideForPosition(Number.NaN)).toBeNull();
  });
});
