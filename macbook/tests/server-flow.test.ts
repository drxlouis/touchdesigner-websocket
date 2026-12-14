import { afterEach, describe, expect, test } from "bun:test";
import {
  createMessage,
  SESSION_QUESTION_COUNT,
  validateMessage,
  type DeviceRole,
  type MessagePayloadMap,
  type MessageType,
  type ProtocolMessage,
} from "../../shared/protocol";
import { createMacbookServer } from "../server";
import { createMockSummaryAdapter } from "../summary";

class MockClient {
  private sequence = 0;
  private readonly messages: ProtocolMessage[] = [];
  private readonly waiters: {
    predicate: (message: ProtocolMessage) => boolean;
    resolve: (message: ProtocolMessage) => void;
    reject: (error: Error) => void;
    timeout: ReturnType<typeof setTimeout>;
  }[] = [];

  constructor(private readonly socket: WebSocket, private readonly device: string) {
    socket.addEventListener("message", (event) => {
      const message = validateMessage(JSON.parse(String(event.data)) as unknown);
      const waiterIndex = this.waiters.findIndex((waiter) => waiter.predicate(message));
      if (waiterIndex === -1) {
        this.messages.push(message);
        return;
      }
      const waiter = this.waiters.splice(waiterIndex, 1)[0]!;
      clearTimeout(waiter.timeout);
      waiter.resolve(message);
    });
  }

  static async connect(url: string, role: DeviceRole, device: string) {
    const socket = new WebSocket(url);
    const client = new MockClient(socket, device);
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener("open", () => resolve(), { once: true });
      socket.addEventListener("error", () => reject(new Error("WebSocket connection failed.")), { once: true });
    });
    client.send("device.hello", {
      role,
      name: device,
      capabilities: ["test.mock"],
      startedAt: Date.now(),
    });
    return client;
  }

  send<T extends MessageType>(type: T, payload: MessagePayloadMap[T]) {
    this.sequence += 1;
    this.socket.send(JSON.stringify(createMessage(type, this.device, this.sequence, payload)));
  }

  next<T extends MessageType>(
    type: T,
    predicate: (message: Extract<ProtocolMessage, { type: T }>) => boolean = () => true,
  ): Promise<Extract<ProtocolMessage, { type: T }>> {
    const matches = (message: ProtocolMessage): message is Extract<ProtocolMessage, { type: T }> =>
      message.type === type && predicate(message as Extract<ProtocolMessage, { type: T }>);
    const messageIndex = this.messages.findIndex(matches);
    if (messageIndex !== -1) {
      return Promise.resolve(this.messages.splice(messageIndex, 1)[0] as Extract<ProtocolMessage, { type: T }>);
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        predicate: matches,
        resolve: resolve as (message: ProtocolMessage) => void,
        reject,
        timeout: setTimeout(() => {
          const index = this.waiters.indexOf(waiter);
          if (index !== -1) this.waiters.splice(index, 1);
          reject(new Error(`Timed out waiting for ${type}.`));
        }, 4_000),
      };
      this.waiters.push(waiter);
    });
  }

  close() {
    this.socket.close();
    for (const waiter of this.waiters.splice(0)) {
      clearTimeout(waiter.timeout);
      waiter.reject(new Error("Mock client closed."));
    }
  }
}

describe("MacBook mock server flow", () => {
  let stopServer: (() => void) | null = null;
  let clients: MockClient[] = [];

  afterEach(() => {
    for (const client of clients) client.close();
    clients = [];
    stopServer?.();
    stopServer = null;
  });

  test("serves the mock UI and completes a four-question session end to end", async () => {
    const app = createMacbookServer({
      hostname: "127.0.0.1",
      port: 0,
      databasePath: ":memory:",
      summaryAdapter: createMockSummaryAdapter(),
    });
    stopServer = app.stop;
    const baseUrl = `http://127.0.0.1:${app.server.port}`;
    const webSocketUrl = `ws://127.0.0.1:${app.server.port}/ws`;

    const operatorResponse = await fetch(baseUrl);
    expect(operatorResponse.status).toBe(200);
    const operatorHtml = await operatorResponse.text();
    expect(operatorHtml).toContain("Scherven van Morgen");
    await expectPageAssets(operatorHtml, baseUrl);
    const cameraResponse = await fetch(`${baseUrl}/mock/camera`);
    const cameraHtml = await cameraResponse.text();
    expect(cameraHtml).toContain("GEEN WEBCAM");
    await expectPageAssets(cameraHtml, baseUrl);
    const displayHtml = await (await fetch(`${baseUrl}/mock/display`)).text();
    expect(displayHtml).toContain("Vragendisplay");
    await expectPageAssets(displayHtml, baseUrl);
    expect((await fetch(`${baseUrl}/api/questions`)).status).toBe(200);
    const pool = await (await fetch(`${baseUrl}/api/questions`)).json() as {
      id: string;
      text: string;
      leftOption: string;
      rightOption: string;
      leftValue: string;
      rightValue: string;
    }[];
    expect(pool).toHaveLength(20);
    // Pool van precies vijf: de sessie gebruikt ze allemaal, in willekeurige volgorde.
    const questions = pool.slice(0, SESSION_QUESTION_COUNT);
    questions[0]!.text = "Welke verandering kies je?";
    const updateResponse = await fetch(`${baseUrl}/api/questions`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(questions),
    });
    expect(updateResponse.status).toBe(200);
    const byId = new Map(questions.map((question) => [question.id, question]));

    clients = await Promise.all([
      MockClient.connect(webSocketUrl, "camera", "camera-mock"),
      MockClient.connect(webSocketUrl, "question_display", "question-display-mock"),
      MockClient.connect(webSocketUrl, "visual", "visual-mock"),
    ]);
    const [camera, display, visual] = clients;
    const initialSync = await visual!.next("visual.archive_sync");
    visual!.send("visual.archive_ack", {
      syncId: initialSync.payload.syncId,
      status: "accepted",
      wordCount: 0,
    });
    await waitUntilOnline(baseUrl);

    const startResponse = await fetch(`${baseUrl}/api/session/start`, { method: "POST" });
    expect(startResponse.status).toBe(201);
    const { sessionId } = await startResponse.json() as { sessionId: string };

    const askedIds = new Set<string>();
    for (let index = 0; index < SESSION_QUESTION_COUNT; index += 1) {
      const cameraQuestion = await camera!.next("question.current", (message) => (
        message.payload.questionIndex === index + 1
      ));
      const question = byId.get(cameraQuestion.payload.questionId)!;
      expect(question).toBeDefined();
      expect(cameraQuestion.payload.questionCount).toBe(SESSION_QUESTION_COUNT);
      askedIds.add(question.id);
      const displayQuestion = await display!.next("question.current", (message) => (
        message.payload.questionIndex === index + 1
      ));
      expect(cameraQuestion.payload.questionId).toBe(question.id);
      expect(cameraQuestion.payload.text).toBe(question.text);
      expect(displayQuestion.payload.sessionId).toBe(sessionId);
      display!.send("question.display_state", {
        sessionId,
        questionId: question.id,
        state: "displaying",
      });
      await camera!.next("session.state", (message) => (
        message.payload.phase === "collecting"
        && message.payload.questionIndex === index + 1
      ));
      camera!.send("camera.state", { state: "tracking", dwell: 0.6 });
      expect((await display!.next("camera.state")).payload).toEqual({
        state: "tracking",
        dwell: 0.6,
      });
      const liveStatus = await (await fetch(`${baseUrl}/api/status`)).json() as {
        cameraState: { state: string; dwell?: number } | null;
      };
      expect(liveStatus.cameraState).toEqual({ state: "tracking", dwell: 0.6 });
      camera!.send("camera.answer_locked", {
        sessionId,
        questionId: question.id,
        questionIndex: index + 1,
        side: index % 2 === 0 ? "left" : "right",
        answerId: crypto.randomUUID(),
      });
      expect((await camera!.next("session.answer_ack")).payload.status).toBe("accepted");
    }

    expect(askedIds.size).toBe(SESSION_QUESTION_COUNT);
    const wordMessage = await visual!.next("visual.word_add");
    expect(wordMessage.payload.word).toBe("SAMEN");
    visual!.send("visual.ack", {
      wordEventId: wordMessage.payload.wordEventId,
      status: "accepted",
    });
    await waitUntilCompleted(baseUrl);

    expect(await (await fetch(`${baseUrl}/api/archive`)).json()).toEqual([{
      wordEventId: wordMessage.payload.wordEventId,
      word: "SAMEN",
    }]);

    // Operator kan een (vastgelopen) sessie stoppen en meteen een nieuwe starten.
    expect((await fetch(`${baseUrl}/api/session/abort`, { method: "POST" })).status).toBe(409);
    const secondStart = await fetch(`${baseUrl}/api/session/start`, { method: "POST" });
    expect(secondStart.status).toBe(201);
    const { sessionId: secondSessionId } = await secondStart.json() as { sessionId: string };
    const abortResponse = await fetch(`${baseUrl}/api/session/abort`, { method: "POST" });
    expect(abortResponse.status).toBe(200);
    const paused = await camera!.next("session.state", (message) => (
      message.payload.sessionId === secondSessionId && message.payload.phase === "paused"
    ));
    expect(paused.payload.questionIndex).toBeNull();
    expect((await fetch(`${baseUrl}/api/session/start`, { method: "POST" })).status).toBe(201);
  });

  test("requires a token for LAN binding, coordinator APIs, and WebSocket clients", async () => {
    expect(() => createMacbookServer({
      hostname: "192.168.1.20",
      port: 0,
      databasePath: ":memory:",
    })).toThrow("SCHERVEN_WS_AUTH");
    expect(() => createMacbookServer({
      hostname: "0.0.0.0",
      port: 0,
      databasePath: ":memory:",
      authToken: "test-token-for-coordinator-auth-123456",
    })).toThrow("wildcard");
    expect(() => createMacbookServer({
      hostname: "127.0.0.1",
      port: 0,
      databasePath: ":memory:",
      authToken: "too-short",
    })).toThrow("minimaal 32");

    const token = "test-token-for-coordinator-auth-123456";
    const app = createMacbookServer({
      hostname: "127.0.0.1",
      port: 0,
      databasePath: ":memory:",
      authToken: token,
    });
    stopServer = app.stop;
    const baseUrl = `http://127.0.0.1:${app.server.port}`;

    expect((await fetch(`${baseUrl}/api/status`)).status).toBe(401);
    const origin = "http://127.0.0.1:3002";
    const preflight = await fetch(`${baseUrl}/api/status`, {
      method: "OPTIONS",
      headers: {
        origin,
        "access-control-request-method": "GET",
        "access-control-request-headers": "authorization",
      },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe(origin);
    expect(preflight.headers.get("access-control-allow-headers")).toBe("Authorization");

    const unauthorizedStatus = await fetch(`${baseUrl}/api/status`, {
      headers: { origin },
    });
    expect(unauthorizedStatus.status).toBe(401);
    expect(unauthorizedStatus.headers.get("access-control-allow-origin")).toBe(origin);

    const authorizedStatus = await fetch(`${baseUrl}/api/status`, {
      headers: {
        authorization: `Bearer ${token}`,
        origin,
      },
    });
    expect(authorizedStatus.status).toBe(200);
    expect(authorizedStatus.headers.get("access-control-allow-origin")).toBe(origin);

    const untrustedOrigin = await fetch(`${baseUrl}/api/status`, {
      headers: {
        authorization: `Bearer ${token}`,
        origin: "https://example.com",
      },
    });
    expect(untrustedOrigin.headers.get("access-control-allow-origin")).toBeNull();
    expect((await fetch(`${baseUrl}/ws?token=wrong`)).status).toBe(401);

    clients = [await MockClient.connect(
      `ws://127.0.0.1:${app.server.port}/ws?token=${encodeURIComponent(token)}`,
      "question_display",
      "question-display-auth-test",
    )];
  });
});

async function waitUntilOnline(baseUrl: string) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const status = await (await fetch(`${baseUrl}/api/status`)).json() as {
      online: Record<string, boolean>;
    };
    if (status.online.camera && status.online.question_display && status.online.visual) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Mock clients did not connect.");
}

async function expectPageAssets(html: string, baseUrl: string) {
  const assetPaths = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)]
    .map((match) => match[1]!);
  expect(assetPaths.length).toBeGreaterThan(0);
  for (const path of assetPaths) {
    expect((await fetch(new URL(path, baseUrl))).status).toBe(200);
  }
}

async function waitUntilCompleted(baseUrl: string) {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const status = await (await fetch(`${baseUrl}/api/status`)).json() as {
      session: { phase: string };
    };
    if (status.session.phase === "completed") return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Session did not complete.");
}
