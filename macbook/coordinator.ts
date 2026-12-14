import {
  SESSION_QUESTION_COUNT,
  type DeviceRole,
  type MessagePayloadMap,
  type MessageType,
  type Side,
  type WordEvent,
} from "../shared/protocol";
import { normalizeSingleWord } from "../shared/words";
import { WordArchive } from "./archive";
import type { SummaryAdapter, AnswerInput } from "./summary";
import {
  DEFAULT_QUESTION_POOL,
  normalizeQuestionPool,
  pickSessionQuestions,
  type PoolQuestion,
} from "./questions";

interface AcceptedAnswer extends AnswerInput {
  sessionId: string;
  answerId: string;
  questionIndex: number;
  side: Side;
}

interface ActiveSession {
  sessionId: string;
  phase: "starting" | "collecting" | "summarizing" | "delivering" | "completed" | "paused" | "error";
  questionIndex: number;
  /** De vragen van deze sessie, willekeurig gekozen uit de pool. */
  questions: PoolQuestion[];
  answers: AcceptedAnswer[];
  pendingWordEvent: WordEvent | null;
  message?: string;
}

export interface SessionStatus {
  sessionId: string | null;
  phase: ActiveSession["phase"] | "idle";
  questionIndex: number | null;
  answeredCount: number;
  message?: string;
}

export type PublishMessage = <T extends MessageType>(
  roles: readonly DeviceRole[],
  type: T,
  payload: MessagePayloadMap[T],
) => void;

export class SessionCoordinator {
  private readonly archive: WordArchive;
  private readonly summaryAdapter: SummaryAdapter;
  private readonly publish: PublishMessage;
  private pool = DEFAULT_QUESTION_POOL.map((question) => ({ ...question }));
  private readonly random: () => number;
  private session: ActiveSession | null = null;
  private readonly acceptedAnswers = new Map<string, AcceptedAnswer>();

  constructor(options: {
    archive: WordArchive;
    summaryAdapter: SummaryAdapter;
    publish: PublishMessage;
    /** Optioneel voor tests: deterministische vraagkeuze. */
    random?: () => number;
  }) {
    this.random = options.random ?? (() => {
      const buffer = new Uint32Array(1);
      crypto.getRandomValues(buffer);
      return buffer[0]! / 2 ** 32;
    });
    this.archive = options.archive;
    this.summaryAdapter = options.summaryAdapter;
    this.publish = options.publish;
  }

  /** De volledige vragenpool. */
  getQuestions(): PoolQuestion[] {
    return this.pool.map((question) => ({ ...question }));
  }

  /** De actieve vraag van de lopende sessie, of null. */
  getCurrentQuestion(): PoolQuestion | null {
    const session = this.session;
    if (!session) return null;
    const question = session.questions[session.questionIndex - 1];
    return question ? { ...question } : null;
  }

  setQuestions(questions: readonly PoolQuestion[]) {
    if (this.session && !["completed", "error", "paused"].includes(this.session.phase)) {
      throw new Error("Vragen kunnen niet worden aangepast tijdens een actieve sessie.");
    }
    this.pool = normalizeQuestionPool(questions);
  }

  startSession(): string {
    if (this.session && !["completed", "error", "paused"].includes(this.session.phase)) {
      throw new Error("Er loopt al een sessie.");
    }
    const sessionId = crypto.randomUUID();
    this.acceptedAnswers.clear();
    this.session = {
      sessionId,
      phase: "starting",
      questionIndex: 1,
      questions: pickSessionQuestions(this.pool, SESSION_QUESTION_COUNT, this.random),
      answers: [],
      pendingWordEvent: null,
    };
    this.publish(["camera", "question_display"], "session.start", {
      sessionId,
      questionCount: SESSION_QUESTION_COUNT,
    });
    this.publishCurrentQuestion();
    this.publishState();
    return sessionId;
  }

  questionDisplayed(payload: MessagePayloadMap["question.display_state"]) {
    const session = this.requireCurrentQuestion(payload.sessionId, payload.questionId);
    if (payload.state === "error") {
      session.phase = "paused";
      session.message = payload.message ?? "Het vragendisplay kan de vraag niet tonen.";
      this.publishState();
      return;
    }
    if (payload.state !== "displaying" || session.phase !== "starting") return;
    session.phase = "collecting";
    session.message = undefined;
    this.publish(["camera", "question_display"], "session.state", this.statePayload());
  }

  acceptAnswer(payload: MessagePayloadMap["camera.answer_locked"]): {
    ack: MessagePayloadMap["session.answer_ack"];
    completion?: Promise<void>;
  } {
    const session = this.session;
    const ack = (
      status: "accepted" | "rejected",
      reason?: string,
    ): MessagePayloadMap["session.answer_ack"] => ({
      sessionId: payload.sessionId,
      questionId: payload.questionId,
      answerId: payload.answerId,
      status,
      ...(reason ? { reason } : {}),
    });
    const previous = this.acceptedAnswers.get(payload.answerId);
    if (previous) {
      return {
        ack: previous.sessionId === payload.sessionId
          && previous.questionId === payload.questionId
          && previous.questionIndex === payload.questionIndex
          && previous.side === payload.side
          ? ack("accepted")
          : ack("rejected", "answerId is al gebruikt voor een ander antwoord."),
      };
    }
    if (!session || session.sessionId !== payload.sessionId) {
      return { ack: ack("rejected", "Er is geen actieve sessie met dit id.") };
    }
    if (session.phase !== "collecting" || session.questionIndex !== payload.questionIndex) {
      return { ack: ack("rejected", "Deze vraag accepteert momenteel geen antwoord.") };
    }
    const question = session.questions[session.questionIndex - 1];
    if (!question || question.id !== payload.questionId) {
      return { ack: ack("rejected", "Het antwoord hoort niet bij de actieve vraag.") };
    }
    if (session.answers.some((answer) => answer.questionIndex === payload.questionIndex)) {
      return { ack: ack("rejected", "Voor deze vraag is al een antwoord vastgelegd.") };
    }

    const answer: AcceptedAnswer = {
      sessionId: payload.sessionId,
      answerId: payload.answerId,
      questionId: question.id,
      questionIndex: payload.questionIndex,
      question: question.text,
      side: payload.side,
      selectedOption: payload.side === "left" ? question.leftOption : question.rightOption,
      value: payload.side === "left" ? question.leftValue : question.rightValue,
    };
    session.answers.push(answer);
    this.acceptedAnswers.set(answer.answerId, answer);

    if (session.answers.length === SESSION_QUESTION_COUNT) {
      session.phase = "summarizing";
      this.publishState();
      return { ack: ack("accepted"), completion: this.completeSession(session) };
    }

    session.questionIndex += 1;
    session.phase = "starting";
    this.publishCurrentQuestion();
    this.publishState();
    return { ack: ack("accepted") };
  }

  /**
   * Operator-actie: stop de lopende sessie zodat een nieuwe kan starten.
   * Alleen toegestaan zolang er nog geen woord wordt bepaald of afgeleverd,
   * zodat een gearchiveerd woord nooit half wordt afgebroken.
   */
  abortSession(): string {
    const session = this.session;
    if (!session || session.phase === "completed") {
      throw new Error("Er is geen lopende sessie om te stoppen.");
    }
    if (session.phase === "summarizing" || session.phase === "delivering") {
      throw new Error("Het woord wordt al verwerkt; wacht tot de verwerking klaar is.");
    }
    if (session.phase === "error" && session.answers.length === SESSION_QUESTION_COUNT) {
      throw new Error("Deze sessie heeft alle antwoorden; gebruik eerst 'opnieuw proberen'.");
    }
    session.phase = "paused";
    session.message = "Sessie gestopt door de operator.";
    this.publishState();
    return session.sessionId;
  }

  async retryCompletion(): Promise<void> {
    if (!this.session || this.session.phase !== "error" || this.session.answers.length !== SESSION_QUESTION_COUNT) {
      throw new Error("Er is geen mislukte samenvatting om opnieuw uit te voeren.");
    }
    this.session.phase = "summarizing";
    this.session.message = undefined;
    this.publishState();
    await this.completeSession(this.session);
  }

  completionFailed(error: unknown) {
    if (!this.session || this.session.phase !== "summarizing") return;
    this.session.phase = "error";
    this.session.message = "De samenvatting of archivering is mislukt. Probeer opnieuw.";
    console.error("Sessie-afronding is mislukt.", error);
    this.publishState();
  }

  wordDelivered(wordEventId: string, accepted: boolean, reason?: string) {
    const session = this.session;
    if (!session?.pendingWordEvent || session.pendingWordEvent.wordEventId !== wordEventId) return;
    if (!accepted) {
      session.phase = "error";
      session.message = reason ?? "De visual heeft het woord niet kunnen opslaan.";
      this.publishState();
      return;
    }
    this.markCompleted(session);
  }

  archiveSynchronized(wordEventIds: readonly string[]) {
    const session = this.session;
    if (
      session?.phase === "delivering"
      && session.pendingWordEvent
      && wordEventIds.includes(session.pendingWordEvent.wordEventId)
    ) {
      this.markCompleted(session);
    }
  }

  archiveSyncFailed(reason?: string) {
    if (this.session?.phase !== "delivering") return;
    this.session.phase = "error";
    this.session.message = reason ?? "De visual kon het woordenarchief niet synchroniseren.";
    this.publishState();
  }

  getStatus(): SessionStatus {
    if (!this.session) {
      return { sessionId: null, phase: "idle", questionIndex: null, answeredCount: 0 };
    }
    return {
      sessionId: this.session.sessionId,
      phase: this.session.phase,
      questionIndex: this.session.questionIndex,
      answeredCount: this.session.answers.length,
      ...(this.session.message ? { message: this.session.message } : {}),
    };
  }

  private async completeSession(session: ActiveSession) {
    try {
      if (!session.pendingWordEvent) {
        const output = await this.summaryAdapter.summarize(
          session.answers.map(({
            answerId: _answerId,
            questionIndex: _index,
            side: _side,
            ...answer
          }) => answer),
        );
        session.pendingWordEvent = {
          wordEventId: crypto.randomUUID(),
          word: normalizeSingleWord(output),
        };
      }
      this.archive.add(session.pendingWordEvent);
      session.phase = "delivering";
      session.message = undefined;
      this.publishState();
      this.publish(["visual"], "visual.word_add", {
        sessionId: session.sessionId,
        ...session.pendingWordEvent,
      });
    } catch (error) {
      this.completionFailed(error);
      throw error;
    }
  }

  private markCompleted(session: ActiveSession) {
    session.phase = "completed";
    session.message = undefined;
    this.publishState();
  }

  retryVisualDelivery() {
    const session = this.session;
    if (session?.phase !== "delivering" || !session.pendingWordEvent) return;
    this.publish(["visual"], "visual.word_add", {
      sessionId: session.sessionId,
      ...session.pendingWordEvent,
    });
  }

  private requireCurrentQuestion(sessionId: string, questionId: string) {
    const session = this.session;
    const question = session ? session.questions[session.questionIndex - 1] : undefined;
    if (!session || session.sessionId !== sessionId || question?.id !== questionId) {
      throw new Error("De vraagmelding hoort niet bij de actieve sessie.");
    }
    return session;
  }

  private publishCurrentQuestion() {
    const session = this.session;
    if (!session) return;
    const question = session.questions[session.questionIndex - 1];
    if (!question) throw new Error("De actieve vraag ontbreekt.");
    const payload: MessagePayloadMap["question.current"] = {
      sessionId: session.sessionId,
      questionId: question.id,
      questionIndex: session.questionIndex,
      questionCount: SESSION_QUESTION_COUNT,
      text: question.text,
      leftOption: question.leftOption,
      rightOption: question.rightOption,
    };
    this.publish(["camera", "question_display"], "question.current", payload);
  }

  private statePayload(): MessagePayloadMap["session.state"] {
    const session = this.session;
    if (!session) throw new Error("Er is geen actieve sessie.");
    return {
      sessionId: session.sessionId,
      phase: session.phase,
      questionIndex: ["starting", "collecting"].includes(session.phase)
        ? session.questionIndex
        : null,
      answeredCount: session.answers.length,
      ...(session.message ? { message: session.message } : {}),
    };
  }

  private publishState() {
    if (!this.session) return;
    this.publish(["camera", "question_display"], "session.state", this.statePayload());
  }
}
