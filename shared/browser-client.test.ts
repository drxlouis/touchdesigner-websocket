import { describe, expect, test } from "bun:test";
import { checkCoordinator } from "./browser-client";

describe("coordinator browser preflight", () => {
  test("distinguishes a reachable coordinator with an invalid token", async () => {
    const result = await checkCoordinator(
      "ws://192.168.10.2:4310/ws?token=stale",
      "stale",
      async () => new Response(null, { status: 401 }),
    );

    expect(result).toEqual({
      ok: false,
      reason: "unauthorized",
      message: "MacBook 192.168.10.2:4310 is bereikbaar, maar de coordinator-token ontbreekt of klopt niet. Open de client met de huidige token.",
    });
  });

  test("uses the status API with a bearer token and strips the WebSocket query", async () => {
    let requestUrl: URL | null = null;
    let authorization: string | null = null;
    const result = await checkCoordinator(
      "ws://192.168.10.2:4310/ws?token=not-to-forward",
      "current-token",
      async (input, init) => {
        requestUrl = new URL(String(input));
        authorization = new Headers(init?.headers).get("authorization");
        return Response.json({ status: "ok" });
      },
    );

    expect(result).toEqual({ ok: true });
    expect(requestUrl?.toString()).toBe("http://192.168.10.2:4310/api/status");
    expect(authorization).toBe("Bearer current-token");
  });

  test("reports an unreachable coordinator without hiding the target address", async () => {
    const result = await checkCoordinator(
      "ws://scherven.local:4310/ws",
      null,
      async () => {
        throw new TypeError("fetch failed");
      },
    );

    expect(result).toEqual({
      ok: false,
      reason: "unreachable",
      message: "MacBook scherven.local:4310 is niet bereikbaar. Controleer of de coordinator draait en of MacBook en Pi op hetzelfde IoT-netwerk zitten.",
    });
  });

  test("rejects malformed or non-WebSocket URLs before making a request", async () => {
    let requested = false;
    const fetcher: typeof fetch = async () => {
      requested = true;
      return Response.json({ status: "ok" });
    };

    expect(await checkCoordinator("not a url", null, fetcher)).toMatchObject({
      ok: false,
      reason: "invalid_url",
    });
    expect(await checkCoordinator("http://192.168.10.2:4310/ws", null, fetcher)).toMatchObject({
      ok: false,
      reason: "invalid_url",
    });
    expect(requested).toBe(false);
  });
});
