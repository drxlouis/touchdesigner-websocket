export const PROTOCOL_VERSION = "scherven.v1";
/** Aantal take-a-side-vragen per bezoekerssessie (gekozen uit de vragenpool). */
export const SESSION_QUESTION_COUNT = 5;
export type SessionQuestionCount = typeof SESSION_QUESTION_COUNT;

export type DeviceRole = "camera" | "question_display" | "visual" | "mac_coordinator" | "mock";
export type CameraState = "empty" | "tooMany" | "tracking";
export type SessionPhase =
  | "starting"
  | "collecting"
  | "summarizing"
  | "delivering"
  | "completed"
  | "paused"
  | "error";
export type Side = "left" | "right";

export interface Question {
  id: string;
  text: string;
  leftOption: string;
  rightOption: string;
}

export interface WordEvent {
  wordEventId: string;
  word: string;
}

export interface MessagePayloadMap {
  "device.hello": {
    role: DeviceRole;
    name: string;
    capabilities: string[];
    startedAt: number;
  };
  "device.heartbeat": {
    status: "ok" | "degraded" | "starting";
    uptimeMs: number;
    mode: "live" | "mock" | "replay";
  };
  "camera.state":
    | { state: "empty" }
    | { state: "tooMany"; count: number }
    | { state: "tracking"; dwell: number };
  "session.start": { sessionId: string; questionCount: SessionQuestionCount };
  "question.current": {
    sessionId: string;
    questionId: string;
    questionIndex: number;
    questionCount: SessionQuestionCount;
    text: string;
    leftOption: string;
    rightOption: string;
  };
  "camera.answer_locked": {
    sessionId: string;
    questionId: string;
    questionIndex: number;
    side: Side;
    answerId: string;
  };
  "session.answer_ack": {
    sessionId: string;
    questionId: string;
    answerId: string;
    status: "accepted" | "rejected";
    reason?: string;
  };
  "session.state": {
    sessionId: string;
    phase: SessionPhase;
    questionIndex: number | null;
    answeredCount: number;
    message?: string;
  };
  "question.display_state": {
    sessionId: string;
    questionId: string;
    state: "ready" | "displaying" | "error";
    message?: string;
  };
  "visual.word_add": {
    sessionId: string;
    wordEventId: string;
    word: string;
  };
  "visual.ack": {
    wordEventId: string;
    status: "accepted" | "rejected";
    reason?: string;
  };
  "visual.archive_sync": { syncId: string; events: WordEvent[] };
  "visual.archive_ack": {
    syncId: string;
    status: "accepted" | "rejected";
    wordCount: number;
    reason?: string;
  };
  "visual.state": {
    state: "booting" | "idle" | "rest_mode" | "ready" | "processing" | "degraded" | "offline";
    activeSessionId: string | null;
    displayedWordCount: number;
  };
  "system.mode": { mode: "live" | "idle" | "calibration" | "mock" | "maintenance"; reason?: string };
  "relay.error": {
    code: string;
    message: string;
    sourceType?: string;
  };
}

export type MessageType = keyof MessagePayloadMap;

export interface ProtocolEnvelope<T extends MessageType> {
  protocol: typeof PROTOCOL_VERSION;
  type: T;
  device: string;
  seq: number;
  ts: number;
  payload: MessagePayloadMap[T];
}

export type ProtocolMessage = {
  [T in MessageType]: {
    protocol: typeof PROTOCOL_VERSION;
    type: T;
    device: string;
    seq: number;
    ts: number;
    payload: MessagePayloadMap[T];
  };
}[MessageType];

const MESSAGE_TYPES = new Set<string>([
  "device.hello",
  "device.heartbeat",
  "camera.state",
  "session.start",
  "question.current",
  "camera.answer_locked",
  "session.answer_ack",
  "session.state",
  "question.display_state",
  "visual.word_add",
  "visual.ack",
  "visual.archive_sync",
  "visual.archive_ack",
  "visual.state",
  "system.mode",
  "relay.error",
]);

export function createMessage<T extends MessageType>(
  type: T,
  device: string,
  seq: number,
  payload: MessagePayloadMap[T],
  ts = Date.now(),
): ProtocolEnvelope<T> {
  return { protocol: PROTOCOL_VERSION, type, device, seq, ts, payload };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isUuid(value: unknown): value is string {
  return typeof value === "string"
    && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

export function validateMessage(value: unknown): ProtocolMessage {
  if (!isRecord(value)) throw new TypeError("Bericht moet een JSON-object zijn.");
  if (value.protocol !== PROTOCOL_VERSION) throw new TypeError("Onbekende protocolversie.");
  if (typeof value.type !== "string" || !MESSAGE_TYPES.has(value.type)) {
    throw new TypeError("Onbekend berichttype.");
  }
  if (typeof value.device !== "string" || value.device.length === 0 || value.device.length > 80) {
    throw new TypeError("Ongeldig device-veld.");
  }
  if (!Number.isSafeInteger(value.seq) || (value.seq as number) < 1) {
    throw new TypeError("Ongeldig sequence-nummer.");
  }
  if (!Number.isSafeInteger(value.ts) || (value.ts as number) < 0) {
    throw new TypeError("Ongeldige timestamp.");
  }
  if (!isRecord(value.payload)) throw new TypeError("Payload moet een JSON-object zijn.");

  const payload = value.payload;
  switch (value.type) {
    case "device.hello":
      if (
        !["camera", "question_display", "visual", "mac_coordinator", "mock"].includes(String(payload.role))
        || !isString(payload.name, 1, 80)
        || !Array.isArray(payload.capabilities)
        || !payload.capabilities.every((entry) => isString(entry, 1, 80))
        || new Set(payload.capabilities).size !== payload.capabilities.length
        || !isNonNegativeInteger(payload.startedAt)
      ) throw new TypeError("Ongeldige device.hello payload.");
      break;
    case "device.heartbeat":
      if (
        !["ok", "degraded", "starting"].includes(String(payload.status))
        || !isNonNegativeInteger(payload.uptimeMs)
        || !["live", "mock", "replay"].includes(String(payload.mode))
      ) throw new TypeError("Ongeldige heartbeat-payload.");
      break;
    case "camera.state":
      if (payload.state === "empty") break;
      if (payload.state === "tooMany" && isInteger(payload.count) && payload.count >= 2) break;
      if (payload.state === "tracking" && isUnitInterval(payload.dwell)) break;
      throw new TypeError("Ongeldige camera.state payload.");
    case "session.start":
      if (!isUuid(payload.sessionId) || payload.questionCount !== SESSION_QUESTION_COUNT) {
        throw new TypeError("Ongeldige session.start payload.");
      }
      break;
    case "question.current":
      if (
        !isUuid(payload.sessionId)
        || !isString(payload.questionId, 1, 80)
        || !isInteger(payload.questionIndex)
        || payload.questionIndex < 1
        || payload.questionIndex > SESSION_QUESTION_COUNT
        || payload.questionCount !== SESSION_QUESTION_COUNT
        || !isString(payload.text, 1, 500)
        || !isString(payload.leftOption, 1, 200)
        || !isString(payload.rightOption, 1, 200)
      ) throw new TypeError("Ongeldige question.current payload.");
      break;
    case "camera.answer_locked":
      if (
        !isUuid(payload.sessionId)
        || !isString(payload.questionId, 1, 80)
        || !isInteger(payload.questionIndex)
        || payload.questionIndex < 1
        || payload.questionIndex > SESSION_QUESTION_COUNT
        || !["left", "right"].includes(String(payload.side))
        || !isUuid(payload.answerId)
      ) throw new TypeError("Ongeldige camera.answer_locked payload.");
      break;
    case "session.answer_ack":
      if (
        !isUuid(payload.sessionId)
        || !isString(payload.questionId, 1, 80)
        || !isUuid(payload.answerId)
        || !["accepted", "rejected"].includes(String(payload.status))
        || (payload.reason !== undefined && !isString(payload.reason, 1, 120))
      ) throw new TypeError("Ongeldige session.answer_ack payload.");
      break;
    case "session.state":
      if (
        !isUuid(payload.sessionId)
        || !["starting", "collecting", "summarizing", "delivering", "completed", "paused", "error"].includes(String(payload.phase))
        || (payload.questionIndex !== null
          && (!isInteger(payload.questionIndex) || payload.questionIndex < 1 || payload.questionIndex > SESSION_QUESTION_COUNT))
        || !isInteger(payload.answeredCount)
        || payload.answeredCount < 0
        || payload.answeredCount > SESSION_QUESTION_COUNT
        || (payload.message !== undefined && !isString(payload.message, 1, 300))
      ) throw new TypeError("Ongeldige session.state payload.");
      break;
    case "question.display_state":
      if (
        !isUuid(payload.sessionId)
        || !isString(payload.questionId, 1, 80)
        || !["ready", "displaying", "error"].includes(String(payload.state))
        || (payload.message !== undefined && !isString(payload.message, 1, 300))
      ) throw new TypeError("Ongeldige question.display_state payload.");
      break;
    case "visual.word_add":
      if (
        !isUuid(payload.sessionId)
        || !isUuid(payload.wordEventId)
        || !isString(payload.word, 1, 20)
        || /\s/u.test(payload.word)
      ) throw new TypeError("Ongeldige visual.word_add payload.");
      break;
    case "visual.ack":
      if (
        !isUuid(payload.wordEventId)
        || !["accepted", "rejected"].includes(String(payload.status))
        || (payload.reason !== undefined && !isString(payload.reason, 1, 120))
      ) throw new TypeError("Ongeldige visual.ack payload.");
      break;
    case "visual.archive_sync":
      if (
        !isUuid(payload.syncId)
        || !Array.isArray(payload.events)
        || !payload.events.every(isWordEvent)
      ) throw new TypeError("Ongeldige visual.archive_sync payload.");
      break;
    case "visual.archive_ack":
      if (
        !isUuid(payload.syncId)
        || !["accepted", "rejected"].includes(String(payload.status))
        || !isNonNegativeInteger(payload.wordCount)
        || (payload.reason !== undefined && !isString(payload.reason, 1, 120))
      ) throw new TypeError("Ongeldige visual.archive_ack payload.");
      break;
    case "visual.state":
      if (
        !["booting", "idle", "rest_mode", "ready", "processing", "degraded", "offline"].includes(String(payload.state))
        || (payload.activeSessionId !== null && !isUuid(payload.activeSessionId))
        || !isNonNegativeInteger(payload.displayedWordCount)
      ) throw new TypeError("Ongeldige visual.state payload.");
      break;
    case "system.mode":
      if (
        !["live", "idle", "calibration", "mock", "maintenance"].includes(String(payload.mode))
        || (payload.reason !== undefined && !isString(payload.reason, 1, 120))
      ) throw new TypeError("Ongeldige system.mode payload.");
      break;
    case "relay.error":
      if (
        !isString(payload.code, 1, 80)
        || !isString(payload.message, 1, 300)
        || (payload.sourceType !== undefined && !isString(payload.sourceType, 1, 80))
      ) throw new TypeError("Ongeldige relay.error payload.");
      break;
  }

  return value as ProtocolMessage;
}

function isWordEvent(value: unknown): value is WordEvent {
  return isRecord(value)
    && isUuid(value.wordEventId)
    && isString(value.word, 1, 20)
    && !/\s/u.test(value.word);
}

function isString(value: unknown, minLength: number, maxLength: number): value is string {
  return typeof value === "string" && value.length >= minLength && value.length <= maxLength;
}

function isInteger(value: unknown): value is number {
  return Number.isSafeInteger(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return isInteger(value) && value >= 0;
}

function isUnitInterval(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}
