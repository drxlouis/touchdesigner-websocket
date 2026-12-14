import operatorPage from "./operator.html";
import cameraPage from "./camera.html";
import displayPage from "./display.html";
import type { Server, ServerWebSocket } from "bun";
import { timingSafeEqual } from "node:crypto";
import {
  createMessage,
  isRecord,
  SESSION_QUESTION_COUNT,
  validateMessage,
  type DeviceRole,
  type MessagePayloadMap,
  type MessageType,
  type ProtocolMessage,
  type WordEvent,
} from "../shared/protocol";
import { WordArchive } from "./archive";
import { SessionCoordinator } from "./coordinator";
import { createDefaultSummaryAdapter, type SummaryAdapter } from "./summary";
import type { PoolQuestion } from "./questions";

type ClientRole = "camera" | "question_display" | "visual";
interface SocketData {
  role: ClientRole | null;
  device: string | null;
  seq: number;
  lastClientSeq: number;
}

export interface MacbookServerOptions {
  hostname?: string;
  port?: number;
  databasePath?: string;
  authToken?: string;
  summaryAdapter?: SummaryAdapter;
}

export function createMacbookServer(options: MacbookServerOptions = {}) {
  const hostname = options.hostname ?? process.env.SCHERVEN_HOST ?? "127.0.0.1";
  const configuredAuthToken = options.authToken ?? process.env.SCHERVEN_WS_AUTH;
  const authToken = configuredAuthToken?.trim() || undefined;
  if (isWildcardHostname(hostname)) {
    throw new Error("Bind de coordinator aan het specifieke LAN-IP van de MacBook, niet aan een wildcard-adres.");
  }
  if (authToken && authToken.length < 32) {
    throw new Error("SCHERVEN_WS_AUTH moet minimaal 32 tekens lang zijn.");
  }
  if (!isLoopbackHostname(hostname) && !authToken) {
    throw new Error("Voor een LAN-binding is SCHERVEN_WS_AUTH verplicht.");
  }

  const archive = new WordArchive(options.databasePath);
  const clients = new Set<ServerWebSocket<SocketData>>();
  const lastSeen = new Map<ClientRole, number>();
  let latestCameraState: MessagePayloadMap["camera.state"] | null = null;
  const pendingSyncs = new Map<string, {
    socket: ServerWebSocket<SocketData>;
    events: WordEvent[];
  }>();
  let server!: Server<SocketData>;

  const send = <T extends MessageType>(
    socket: ServerWebSocket<SocketData>,
    type: T,
    payload: MessagePayloadMap[T],
  ) => {
    socket.data.seq += 1;
    socket.send(JSON.stringify(createMessage(type, "mac-coordinator", socket.data.seq, payload)));
  };

  const publish = <T extends MessageType>(
    roles: readonly DeviceRole[],
    type: T,
    payload: MessagePayloadMap[T],
  ) => {
    // Camerastatus geldt alleen tijdens een actieve vraag; daarna niet blijven tonen.
    if (
      type === "question.current"
      || (type === "session.state" && (payload as MessagePayloadMap["session.state"]).phase !== "collecting")
    ) {
      latestCameraState = null;
    }
    for (const socket of clients) {
      if (socket.data.role && roles.includes(socket.data.role)) send(socket, type, payload);
    }
  };

  const coordinator = new SessionCoordinator({
    archive,
    summaryAdapter: options.summaryAdapter ?? createDefaultSummaryAdapter(),
    publish,
  });

  const onCompletionError = (error: unknown) => {
    coordinator.completionFailed(error);
  };
  const deliveryRetryTimer = setInterval(() => coordinator.retryVisualDelivery(), 5_000);

  const sendArchive = (socket: ServerWebSocket<SocketData>) => {
    const syncId = crypto.randomUUID();
    const events = archive.list();
    pendingSyncs.set(syncId, { socket, events });
    send(socket, "visual.archive_sync", { syncId, events });
  };

  const respondWithSession = (socket: ServerWebSocket<SocketData>) => {
    const status = coordinator.getStatus();
    if (!status.sessionId || status.phase === "idle") return;
    const question = coordinator.getCurrentQuestion();
    send(socket, "session.start", { sessionId: status.sessionId, questionCount: SESSION_QUESTION_COUNT });
    if (question && ["starting", "collecting"].includes(status.phase)) {
      send(socket, "question.current", {
        sessionId: status.sessionId,
        questionId: question.id,
        questionIndex: status.questionIndex ?? 1,
        questionCount: SESSION_QUESTION_COUNT,
        text: question.text,
        leftOption: question.leftOption,
        rightOption: question.rightOption,
      });
    }
    send(socket, "session.state", {
      sessionId: status.sessionId,
      phase: status.phase,
      questionIndex: ["starting", "collecting"].includes(status.phase)
        ? status.questionIndex
        : null,
      answeredCount: status.answeredCount,
      ...(status.message ? { message: status.message } : {}),
    });
  };

  const handleMessage = async (socket: ServerWebSocket<SocketData>, raw: string | Buffer) => {
    if (typeof raw !== "string") {
      send(socket, "relay.error", { code: "TEXT_ONLY", message: "Alleen tekstberichten zijn toegestaan." });
      return;
    }

    let message: ProtocolMessage;
    try {
      message = validateMessage(JSON.parse(raw) as unknown);
    } catch (error) {
      send(socket, "relay.error", {
        code: "INVALID_MESSAGE",
        message: error instanceof Error ? error.message : "Bericht is ongeldig.",
      });
      return;
    }

    if (message.seq <= socket.data.lastClientSeq) {
      send(socket, "relay.error", {
        code: "STALE_SEQUENCE",
        message: "Berichtnummer moet per verbinding oplopen.",
        sourceType: message.type,
      });
      return;
    }
    socket.data.lastClientSeq = message.seq;

    if (message.type === "device.hello") {
      if (socket.data.role !== null) {
        send(socket, "relay.error", { code: "DUPLICATE_HELLO", message: "Deze verbinding is al aangemeld." });
        return;
      }
      if (!isClientRole(message.payload.role)) {
        send(socket, "relay.error", { code: "INVALID_ROLE", message: "Deze device-rol mag niet verbinden." });
        socket.close(1008, "Invalid role");
        return;
      }
      socket.data.role = message.payload.role;
      socket.data.device = message.device;
      lastSeen.set(message.payload.role, Date.now());
      if (message.payload.role === "visual") sendArchive(socket);
      else respondWithSession(socket);
      return;
    }

    if (socket.data.role === null || message.device !== socket.data.device) {
      send(socket, "relay.error", { code: "NOT_REGISTERED", message: "Meld het device eerst aan." });
      return;
    }

    lastSeen.set(socket.data.role, Date.now());
    switch (message.type) {
      case "device.heartbeat":
        return;
      case "camera.state":
        if (socket.data.role !== "camera") return rejectDirection(socket, message);
        latestCameraState = message.payload;
        publish(["question_display"], "camera.state", message.payload);
        return;
      case "camera.answer_locked": {
        if (socket.data.role !== "camera") return rejectDirection(socket, message);
        const result = coordinator.acceptAnswer(message.payload);
        send(socket, "session.answer_ack", result.ack);
        if (result.completion) void result.completion.catch(onCompletionError);
        return;
      }
      case "question.display_state":
        if (socket.data.role !== "question_display") return rejectDirection(socket, message);
        coordinator.questionDisplayed(message.payload);
        return;
      case "visual.ack":
        if (socket.data.role !== "visual") return rejectDirection(socket, message);
        coordinator.wordDelivered(
          message.payload.wordEventId,
          message.payload.status === "accepted",
          message.payload.reason,
        );
        return;
      case "visual.archive_ack": {
        if (socket.data.role !== "visual") return rejectDirection(socket, message);
        const sync = pendingSyncs.get(message.payload.syncId);
        if (!sync || sync.socket !== socket) {
          send(socket, "relay.error", { code: "UNKNOWN_SYNC", message: "Onbekende archiefsynchronisatie." });
          return;
        }
        pendingSyncs.delete(message.payload.syncId);
        if (message.payload.status === "accepted") {
          coordinator.archiveSynchronized(sync.events.map((event) => event.wordEventId));
        } else {
          coordinator.archiveSyncFailed(message.payload.reason);
        }
        return;
      }
      case "visual.state":
        if (socket.data.role !== "visual") return rejectDirection(socket, message);
        if (message.payload.state === "offline") {
          send(socket, "relay.error", {
            code: "INVALID_STATE",
            message: "De relay bepaalt de offline-status via heartbeat.",
            sourceType: message.type,
          });
        }
        return;
      default:
        rejectDirection(socket, message);
    }
  };

  server = Bun.serve<SocketData>({
    hostname,
    port: options.port ?? Number(process.env.SCHERVEN_PORT ?? 4310),
    maxRequestBodySize: 64 * 1024,
    routes: {
      "/": operatorPage,
      "/mock/camera": cameraPage,
      "/mock/display": displayPage,
    },
    fetch(request, currentServer) {
      const url = new URL(request.url);
      if (url.pathname === "/ws") {
        if (authToken && !hasMatchingToken(url.searchParams.get("token"), authToken)) {
          return json({ error: "Ongeldige of ontbrekende coordinator-token." }, 401);
        }
        if (currentServer.upgrade(request, {
          data: { role: null, device: null, seq: 0, lastClientSeq: 0 },
        })) {
          return undefined;
        }
        return new Response("WebSocket-upgrade vereist.", { status: 426 });
      }
      const statusCorsHeaders = url.pathname === "/api/status"
        ? getLocalBrowserCorsHeaders(request)
        : undefined;
      if (url.pathname === "/api/status" && request.method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: statusCorsHeaders,
        });
      }
      if (
        authToken
        && url.pathname.startsWith("/api/")
        && !hasBearerToken(request.headers.get("authorization"), authToken)
      ) {
        return json(
          { error: "Ongeldige of ontbrekende coordinator-token." },
          401,
          statusCorsHeaders,
        );
      }
      if (url.pathname === "/health" && request.method === "GET") {
        return json({ status: "ok", protocol: "scherven.v1" });
      }
      if (url.pathname === "/api/questions" && request.method === "GET") {
        return json(coordinator.getQuestions());
      }
      if (url.pathname === "/api/questions" && request.method === "PUT") {
        return handleQuestionsUpdate(request, coordinator);
      }
      if (url.pathname === "/api/session/start" && request.method === "POST") {
        if (!isOnline("camera") || !isOnline("question_display")) {
          return json({ error: "Verbind eerst de camera en het vragendisplay." }, 409);
        }
        try {
          return json({ sessionId: coordinator.startSession() }, 201);
        } catch (error) {
          return json({ error: errorMessage(error) }, 409);
        }
      }
      if (url.pathname === "/api/session/abort" && request.method === "POST") {
        try {
          return json({ sessionId: coordinator.abortSession(), status: "paused" });
        } catch (error) {
          return json({ error: errorMessage(error) }, 409);
        }
      }
      if (url.pathname === "/api/session/retry" && request.method === "POST") {
        return coordinator.retryCompletion()
          .then(() => json({ status: "retrying" }, 202))
          .catch((error: unknown) => json({ error: errorMessage(error) }, 409));
      }
      if (url.pathname === "/api/status" && request.method === "GET") {
        const roles: ClientRole[] = ["camera", "question_display", "visual"];
        return json(
          {
            session: coordinator.getStatus(),
            online: Object.fromEntries(roles.map((role) => [role, isOnline(role)])),
            cameraState: isOnline("camera") ? latestCameraState : null,
            archiveCount: archive.count(),
          },
          200,
          statusCorsHeaders,
        );
      }
      if (url.pathname === "/api/archive" && request.method === "GET") {
        return json(archive.list());
      }
      return new Response("Niet gevonden", { status: 404 });
    },
    websocket: {
      open(socket) {
        clients.add(socket);
      },
      message(socket, message) {
        void handleMessage(socket, message).catch((error: unknown) => {
          console.error("Fout bij verwerken van een protocolbericht.", error);
          send(socket, "relay.error", {
            code: "MESSAGE_PROCESSING_FAILED",
            message: "Bericht kon niet worden verwerkt.",
          });
        });
      },
      close(socket) {
        clients.delete(socket);
        for (const [syncId, sync] of pendingSyncs) {
          if (sync.socket === socket) pendingSyncs.delete(syncId);
        }
        if (socket.data.role && ![...clients].some((client) => client.data.role === socket.data.role)) {
          lastSeen.delete(socket.data.role);
          if (socket.data.role === "camera") latestCameraState = null;
        }
      },
    },
  });

  function isOnline(role: ClientRole) {
    const seen = lastSeen.get(role);
    return seen !== undefined
      && Date.now() - seen < 15_000
      && [...clients].some((socket) => socket.data.role === role);
  }

  function rejectDirection(socket: ServerWebSocket<SocketData>, message: ProtocolMessage) {
    send(socket, "relay.error", {
      code: "INVALID_DIRECTION",
      message: `Bericht ${message.type} is niet toegestaan voor deze rol.`,
      sourceType: message.type,
    });
  }

  return {
    server,
    archive,
    coordinator,
    stop() {
      clearInterval(deliveryRetryTimer);
      server.stop(true);
      archive.close();
    },
  };
}

async function handleQuestionsUpdate(request: Request, coordinator: SessionCoordinator) {
  let value: unknown;
  try {
    value = await request.json();
  } catch {
    return json({ error: "Request bevat geen geldige JSON." }, 400);
  }
  if (!Array.isArray(value) || !value.every(isQuestion)) {
    return json({ error: "Geef een lijst geldige vragen op (stelling, twee opties en twee waarden)." }, 400);
  }
  try {
    coordinator.setQuestions(value);
    return json({ questions: coordinator.getQuestions() });
  } catch (error) {
    return json({ error: errorMessage(error) }, 400);
  }
}

function isQuestion(value: unknown): value is PoolQuestion {
  return isRecord(value)
    && typeof value.id === "string"
    && typeof value.text === "string"
    && typeof value.leftOption === "string"
    && typeof value.rightOption === "string"
    && typeof value.leftValue === "string"
    && typeof value.rightValue === "string";
}

function isClientRole(value: DeviceRole): value is ClientRole {
  return value === "camera" || value === "question_display" || value === "visual";
}

function json(value: unknown, status = 200, headers?: HeadersInit) {
  return Response.json(value, { status, headers });
}

function getLocalBrowserCorsHeaders(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin || !isLocalBrowserOrigin(origin)) return undefined;
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization",
    "Access-Control-Max-Age": "300",
    "Cache-Control": "no-store",
    Vary: "Origin",
  };
}

function isLocalBrowserOrigin(origin: string) {
  try {
    const url = new URL(origin);
    return ["http:", "https:"].includes(url.protocol)
      && isLoopbackHostname(url.hostname)
      && ["3000", "3001", "3002"].includes(url.port);
  } catch {
    return false;
  }
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function isLoopbackHostname(hostname: string) {
  const normalized = hostname.toLowerCase();
  return normalized === "localhost" || normalized === "::1" || normalized.startsWith("127.");
}

function isWildcardHostname(hostname: string) {
  const normalized = hostname.toLowerCase();
  return normalized === "0.0.0.0" || normalized === "::" || normalized === "[::]";
}

function hasMatchingToken(candidate: string | null, expected: string) {
  if (!candidate) return false;
  const candidateBytes = Buffer.from(candidate);
  const expectedBytes = Buffer.from(expected);
  return candidateBytes.length === expectedBytes.length
    && timingSafeEqual(candidateBytes, expectedBytes);
}

function hasBearerToken(header: string | null, expected: string) {
  const match = header?.match(/^Bearer (.+)$/);
  return hasMatchingToken(match?.[1] ?? null, expected);
}

if (import.meta.main) {
  const app = createMacbookServer();
  console.log(`MacBook-coördinator actief op http://${app.server.hostname}:${app.server.port}`);
  console.log("Open / voor bediening; de hardwarevrije mockclients staan op /mock/camera en /mock/display.");
}
