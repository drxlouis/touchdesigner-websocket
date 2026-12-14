import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { SESSION_QUESTION_COUNT, type DeviceRole, type MessageType } from "../../shared/protocol";
import type { AnswerInput } from "../summary";
import { DEFAULT_QUESTION_POOL } from "../questions";
import { WordArchive } from "../archive";
import { SessionCoordinator, type PublishMessage } from "../coordinator";

const archives: WordArchive[] = [];

afterEach(() => {
  for (const archive of archives.splice(0)) archive.close();
});

function makeCoordinator(
  summarize: (answers: readonly AnswerInput[]) => Promise<string> = async () => "SAMEN",
) {
  const archive = new WordArchive(":memory:");
  archives.push(archive);
  const sent: { roles: readonly DeviceRole[]; type: MessageType; payload: unknown }[] = [];
  const publish: PublishMessage = (roles, type, payload) => {
    sent.push({ roles, type, payload });
  };
  const coordinator = new SessionCoordinator({
    archive,
    summaryAdapter: { summarize },
    publish,
  });
  return { archive, coordinator, sent };
}

describe("SessionCoordinator", () => {
  test("collects exactly five answers and archives one word before delivery", async () => {
    const { archive, coordinator, sent } = makeCoordinator();
    const sessionId = coordinator.startSession();
    for (let index = 0; index < SESSION_QUESTION_COUNT; index += 1) {
      const question = coordinator.getCurrentQuestion()!;
      coordinator.questionDisplayed({
        sessionId,
        questionId: question.id,
        state: "displaying",
      });
      const result = coordinator.acceptAnswer({
        sessionId,
        questionId: question.id,
        questionIndex: index + 1,
        side: index % 2 === 0 ? "left" : "right",
        answerId: `7f89d489-2fa2-4c48-b219-82fed13229d${index}`,
      });
      expect(result.ack.status).toBe("accepted");
      if (result.completion) await result.completion;
    }

    expect(coordinator.getStatus()).toMatchObject({ phase: "delivering", answeredCount: SESSION_QUESTION_COUNT });
    expect(archive.list()).toHaveLength(1);
    expect(archive.list()[0]?.word).toBe("SAMEN");
    const wordMessage = sent.find((message) => message.type === "visual.word_add");
    expect(wordMessage).toBeDefined();
    const wordEventId = (wordMessage!.payload as { wordEventId: string }).wordEventId;
    coordinator.wordDelivered(wordEventId, true);
    expect(coordinator.getStatus().phase).toBe("completed");
  });

  test("rejects answers for a stale question and acknowledges duplicate delivery", () => {
    const { coordinator } = makeCoordinator();
    const sessionId = coordinator.startSession();
    const firstQuestion = coordinator.getCurrentQuestion()!;
    coordinator.questionDisplayed({
      sessionId,
      questionId: firstQuestion.id,
      state: "displaying",
    });
    const answer = {
      sessionId,
      questionId: firstQuestion.id,
      questionIndex: 1,
      side: "left" as const,
      answerId: "bb039fd9-24f2-4b53-a381-4e953218ed36",
    };
    expect(coordinator.acceptAnswer(answer).ack.status).toBe("accepted");
    expect(coordinator.acceptAnswer(answer).ack.status).toBe("accepted");
    expect(coordinator.acceptAnswer({
      ...answer,
      answerId: "e10a0e37-2b9a-4b6a-9c39-c33d3613a2aa",
    }).ack.status).toBe("rejected");
    expect(coordinator.getStatus().answeredCount).toBe(1);
  });

  test("retries visual delivery with the same archived event", async () => {
    const { coordinator, sent } = makeCoordinator();
    const sessionId = coordinator.startSession();
    for (let index = 0; index < SESSION_QUESTION_COUNT; index += 1) {
      const question = coordinator.getCurrentQuestion()!;
      coordinator.questionDisplayed({ sessionId, questionId: question.id, state: "displaying" });
      const result = coordinator.acceptAnswer({
        sessionId,
        questionId: question.id,
        questionIndex: index + 1,
        side: "left",
        answerId: `bb039fd9-24f2-4b53-a381-4e953218ed3${index}`,
      });
      if (result.completion) await result.completion;
    }

    coordinator.retryVisualDelivery();
    const wordMessages = sent.filter((message) => message.type === "visual.word_add");
    expect(wordMessages).toHaveLength(2);
    expect(wordMessages[1]?.payload).toEqual(wordMessages[0]?.payload);
  });

  test("reuses the pending event id when completion is retried", async () => {
    let attempts = 0;
    const errorSpy = spyOn(console, "error").mockImplementation(() => {});
    const { archive, coordinator, sent } = makeCoordinator(async () => {
      attempts += 1;
      if (attempts === 1) throw new Error("mock failure");
      return "SAMEN";
    });
    const sessionId = coordinator.startSession();

    try {
      for (let index = 0; index < SESSION_QUESTION_COUNT; index += 1) {
        const question = coordinator.getCurrentQuestion()!;
        coordinator.questionDisplayed({ sessionId, questionId: question.id, state: "displaying" });
        const result = coordinator.acceptAnswer({
          sessionId,
          questionId: question.id,
          questionIndex: index + 1,
          side: "right",
          answerId: `bb039fd9-24f2-4b53-a381-4e953218ed3${index}`,
        });
        if (result.completion) await expect(result.completion).rejects.toThrow("mock failure");
      }

      expect(coordinator.getStatus().phase).toBe("error");
      await coordinator.retryCompletion();
      expect(coordinator.getStatus().phase).toBe("delivering");
      expect(archive.count()).toBe(1);
      expect(sent.filter((message) => message.type === "visual.word_add")).toHaveLength(1);
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe("SessionCoordinator.abortSession", () => {
  test("stops a stuck session so a new one can start", () => {
    const { coordinator, sent } = makeCoordinator();
    const first = coordinator.startSession();
    const question = coordinator.getCurrentQuestion()!;
    coordinator.questionDisplayed({ sessionId: first, questionId: question.id, state: "displaying" });
    expect(() => coordinator.startSession()).toThrow();

    expect(coordinator.abortSession()).toBe(first);
    expect(coordinator.getStatus()).toMatchObject({ phase: "paused", sessionId: first });
    const lastState = sent.filter((message) => message.type === "session.state").at(-1);
    expect(lastState?.payload).toMatchObject({ sessionId: first, phase: "paused", questionIndex: null });

    const late = coordinator.acceptAnswer({
      sessionId: first,
      questionId: question.id,
      questionIndex: 1,
      side: "left",
      answerId: "3b8f5d0c-8d5c-4d8e-9c1b-2f7f2f9a1c01",
    });
    expect(late.ack.status).toBe("rejected");

    const second = coordinator.startSession();
    expect(second).not.toBe(first);
    expect(coordinator.getStatus()).toMatchObject({ phase: "starting", questionIndex: 1 });
  });

  test("refuses to abort without a session or while a word is processed", async () => {
    const { coordinator } = makeCoordinator(() => new Promise(() => {}));
    expect(() => coordinator.abortSession()).toThrow();
    const sessionId = coordinator.startSession();
    for (let index = 0; index < SESSION_QUESTION_COUNT; index += 1) {
      const question = coordinator.getCurrentQuestion()!;
      coordinator.questionDisplayed({ sessionId, questionId: question.id, state: "displaying" });
      coordinator.acceptAnswer({
        sessionId,
        questionId: question.id,
        questionIndex: index + 1,
        side: "left",
        answerId: `4c1d2e3f-5a6b-4c7d-8e9f-0a1b2c3d4e5${index}`,
      });
    }
    expect(coordinator.getStatus().phase).toBe("summarizing");
    expect(() => coordinator.abortSession()).toThrow("wordt al verwerkt");
  });
});

describe("vragenpool", () => {
  test("elke sessie krijgt vijf verschillende vragen uit de pool van twintig", () => {
    const { coordinator } = makeCoordinator();
    expect(coordinator.getQuestions()).toHaveLength(20);
    const poolIds = new Set(DEFAULT_QUESTION_POOL.map((question) => question.id));
    const sessionId = coordinator.startSession();
    const seen: string[] = [];
    for (let index = 0; index < SESSION_QUESTION_COUNT; index += 1) {
      const question = coordinator.getCurrentQuestion()!;
      expect(poolIds.has(question.id)).toBe(true);
      seen.push(question.id);
      coordinator.questionDisplayed({ sessionId, questionId: question.id, state: "displaying" });
      coordinator.acceptAnswer({
        sessionId,
        questionId: question.id,
        questionIndex: index + 1,
        side: "left",
        answerId: `5d1d2e3f-5a6b-4c7d-8e9f-0a1b2c3d4e5${index}`,
      });
    }
    expect(new Set(seen).size).toBe(SESSION_QUESTION_COUNT);
  });

  test("geeft de gekozen optie en haar waarde door aan de samenvatter", async () => {
    let received: readonly AnswerInput[] = [];
    const { coordinator } = makeCoordinator(async (answers) => {
      received = answers;
      return "RUST";
    });
    const sessionId = coordinator.startSession();
    const expected: { option: string; value: string }[] = [];
    for (let index = 0; index < SESSION_QUESTION_COUNT; index += 1) {
      const question = coordinator.getCurrentQuestion()!;
      const side = index % 2 === 0 ? "left" : "right";
      expected.push(side === "left"
        ? { option: question.leftOption, value: question.leftValue }
        : { option: question.rightOption, value: question.rightValue });
      coordinator.questionDisplayed({ sessionId, questionId: question.id, state: "displaying" });
      const result = coordinator.acceptAnswer({
        sessionId,
        questionId: question.id,
        questionIndex: index + 1,
        side,
        answerId: `6d1d2e3f-5a6b-4c7d-8e9f-0a1b2c3d4e5${index}`,
      });
      if (result.completion) await result.completion;
    }
    expect(received.map((answer) => ({ option: answer.selectedOption, value: answer.value })))
      .toEqual(expected);
  });

  test("weigert een pool die te klein is of waarden mist", () => {
    const { coordinator } = makeCoordinator();
    expect(() => coordinator.setQuestions(DEFAULT_QUESTION_POOL.slice(0, 4))).toThrow("tussen");
    expect(() => coordinator.setQuestions(DEFAULT_QUESTION_POOL.map((question, index) => (
      index === 0 ? { ...question, leftValue: "twee woorden" } : question
    )))).toThrow("waardewoord");
    coordinator.setQuestions(DEFAULT_QUESTION_POOL.slice(0, 6));
    expect(coordinator.getQuestions()).toHaveLength(6);
  });
});
