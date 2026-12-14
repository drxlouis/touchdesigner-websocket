import {
  createMessage,
  validateMessage,
  type DeviceRole,
  type MessagePayloadMap,
  type MessageType,
  type ProtocolMessage,
} from "./protocol";

const AUTH_STORAGE_KEY = "scherven.coordinator.auth.v1";
const WEBSOCKET_STORAGE_KEY = "scherven.coordinator.ws.v1";

export interface BrowserDeviceOptions {
  role: Exclude<DeviceRole, "mac_coordinator">;
  device: string;
  capabilities: string[];
  mode: "live" | "mock" | "replay";
  onMessage: (message: ProtocolMessage) => void;
  onConnection: (connected: boolean) => void;
  onError: (message: string) => void;
}

export type CoordinatorCheck =
  | { ok: true }
  | {
    ok: false;
    reason: "unauthorized" | "unreachable" | "http" | "invalid_url";
    message: string;
  };

let pageAuthToken: string | null | undefined;

export function getPageAuthToken() {
  if (pageAuthToken !== undefined) return pageAuthToken;
  const pageUrl = new URL(location.href);
  const queryToken = pageUrl.searchParams.get("auth");
  pageAuthToken = queryToken || readStoredValue(AUTH_STORAGE_KEY);
  if (queryToken) {
    storeValue(AUTH_STORAGE_KEY, queryToken);
    pageUrl.searchParams.delete("auth");
    history.replaceState(history.state, "", `${pageUrl.pathname}${pageUrl.search}${pageUrl.hash}`);
  }
  return pageAuthToken;
}

export async function checkCoordinator(
  webSocketUrl: string,
  token: string | null,
  fetcher: typeof fetch = fetch,
): Promise<CoordinatorCheck> {
  let endpoint: URL;
  try {
    endpoint = new URL(webSocketUrl);
    if (endpoint.protocol !== "ws:" && endpoint.protocol !== "wss:") {
      return {
        ok: false,
        reason: "invalid_url",
        message: "Coordinator-URL moet met ws:// of wss:// beginnen.",
      };
    }
  } catch {
    return {
      ok: false,
      reason: "invalid_url",
      message: "Coordinator-URL is ongeldig. Controleer het ingestelde MacBook-adres.",
    };
  }

  const coordinatorAddress = endpoint.host;
  endpoint.protocol = endpoint.protocol === "wss:" ? "https:" : "http:";
  endpoint.pathname = "/api/status";
  endpoint.search = "";
  endpoint.hash = "";

  const headers = new Headers();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 4_000);

  try {
    const response = await fetcher(endpoint, {
      headers,
      signal: controller.signal,
    });
    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        reason: "unauthorized",
        message: `MacBook ${coordinatorAddress} is bereikbaar, maar de coordinator-token ontbreekt of klopt niet. Open de client met de huidige token.`,
      };
    }
    if (!response.ok) {
      return {
        ok: false,
        reason: "http",
        message: `MacBook ${coordinatorAddress} antwoordt met HTTP ${response.status} op /api/status.`,
      };
    }
    return { ok: true };
  } catch {
    return {
      ok: false,
      reason: "unreachable",
      message: `MacBook ${coordinatorAddress} is niet bereikbaar. Controleer of de coordinator draait en of MacBook en Pi op hetzelfde IoT-netwerk zitten.`,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export function connectBrowserDevice(options: BrowserDeviceOptions) {
  let socket: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let sequence = 0;
  let retryMs = 500;
  const startedAt = Date.now();
  const token = getPageAuthToken();
  const url = getWebSocketUrl(token);

  function send<T extends MessageType>(type: T, payload: MessagePayloadMap[T]) {
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    sequence += 1;
    socket.send(JSON.stringify(createMessage(type, options.device, sequence, payload)));
    return true;
  }

  function scheduleReconnect() {
    if (stopped || reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect();
    }, retryMs);
    retryMs = Math.min(retryMs * 2, 10_000);
  }

  async function connect() {
    if (stopped) return;
    const check = await checkCoordinator(url, token);
    if (stopped) return;
    if (!check.ok) {
      options.onConnection(false);
      options.onError(check.message);
      scheduleReconnect();
      return;
    }

    let nextSocket: WebSocket;
    try {
      nextSocket = new WebSocket(url);
    } catch (error) {
      options.onConnection(false);
      options.onError(`WebSocket naar ${new URL(url).host} kon niet starten: ${errorMessage(error)}`);
      scheduleReconnect();
      return;
    }
    socket = nextSocket;
    nextSocket.addEventListener("open", () => {
      retryMs = 500;
      sequence = 0;
      send("device.hello", {
        role: options.role,
        name: options.device,
        capabilities: options.capabilities,
        startedAt,
      });
      options.onConnection(true);
    });
    nextSocket.addEventListener("message", (event) => {
      if (typeof event.data !== "string") {
        options.onError("De server stuurde een niet-tekstbericht.");
        return;
      }
      try {
        options.onMessage(validateMessage(JSON.parse(event.data) as unknown));
      } catch (error) {
        options.onError(`Ongeldig serverbericht: ${errorMessage(error)}`);
      }
    });
    nextSocket.addEventListener("error", () => {
      options.onError(`De coordinator is bereikbaar, maar de WebSocket op ${new URL(url).host} faalde.`);
    });
    nextSocket.addEventListener("close", () => {
      if (socket === nextSocket) socket = null;
      if (stopped) return;
      options.onConnection(false);
      scheduleReconnect();
    });
  }

  void connect();
  const heartbeat = setInterval(() => {
    if (socket?.readyState === WebSocket.OPEN) {
      send("device.heartbeat", {
        status: "ok",
        uptimeMs: Date.now() - startedAt,
        mode: options.mode,
      });
    }
  }, 5_000);

  return {
    send,
    close() {
      stopped = true;
      clearInterval(heartbeat);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      socket?.close();
    },
  };
}

function getWebSocketUrl(token: string | null) {
  const configured = new URLSearchParams(location.search).get("ws");
  const stored = configured ? null : readStoredValue(WEBSOCKET_STORAGE_KEY);
  const url = new URL(configured
    ?? stored
    ?? `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.hostname}:4310/ws`);
  url.searchParams.delete("token");
  if (configured) storeValue(WEBSOCKET_STORAGE_KEY, url.toString());
  if (token) url.searchParams.set("token", token);
  return url.toString();
}

function readStoredValue(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    console.warn("Coordinator-instellingen konden niet lokaal worden gelezen.");
    return null;
  }
}

function storeValue(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    console.warn("Coordinator-instellingen konden niet lokaal worden bewaard.");
  }
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
