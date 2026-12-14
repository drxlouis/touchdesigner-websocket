import { describe, expect, test } from "bun:test";
import { createMessage, SESSION_QUESTION_COUNT, validateMessage } from "./protocol";

describe("shared protocol", () => {
  test("accepts a valid locked answer", () => {
    const message = createMessage("camera.answer_locked", "camera-mock", 1, {
      sessionId: "7f89d489-2fa2-4c48-b219-82fed13229da",
      questionId: "place-keep-01",
      questionIndex: 1,
      side: "left",
      answerId: "bb039fd9-24f2-4b53-a381-4e953218ed36",
    }, 1_800_000_000_000);

    expect(validateMessage(message)).toEqual(message);
  });

  test("rejects malformed or unsupported messages", () => {
    const base = createMessage("session.start", "mac-coordinator", 1, {
      sessionId: "7f89d489-2fa2-4c48-b219-82fed13229da",
      questionCount: SESSION_QUESTION_COUNT,
    });

    expect(() => validateMessage({ ...base, protocol: "scherven.v2" })).toThrow("protocolversie");
    expect(() => validateMessage({
      ...base,
      payload: { sessionId: base.payload.sessionId, questionCount: 4 },
    })).toThrow("session.start");
    expect(() => validateMessage({ ...base, seq: 0 })).toThrow("sequence");
  });

  test("validates archive events and one-word payloads", () => {
    const sync = createMessage("visual.archive_sync", "mac-coordinator", 1, {
      syncId: "7f89d489-2fa2-4c48-b219-82fed13229da",
      events: [{
        wordEventId: "bb039fd9-24f2-4b53-a381-4e953218ed36",
        word: "SAMEN",
      }],
    });
    expect(validateMessage(sync)).toEqual(sync);
    expect(() => validateMessage({
      ...sync,
      payload: { ...sync.payload, events: [{ ...sync.payload.events[0], word: "MEER RUIMTE" }] },
    })).toThrow("archive_sync");
  });
});
