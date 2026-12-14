import "./styles.css";
import { connectBrowserDevice } from "../shared/browser-client";
import type { ProtocolMessage } from "../shared/protocol";
import { createUuid } from "../shared/uuid";

const question = getElement("#question");
const progress = getElement("#progress");
const phase = getElement("#phase");
const connection = getElement("#connection");
const error = getElement("#error");
const leftButton = getElement<HTMLButtonElement>("#left");
const rightButton = getElement<HTMLButtonElement>("#right");

let current: Extract<ProtocolMessage, { type: "question.current" }>["payload"] | null = null;
let sessionId: string | null = null;
let collecting = false;

const device = connectBrowserDevice({
  role: "camera",
  device: "camera-mock",
  capabilities: ["camera.mock", "camera.answer"],
  mode: "mock",
  onConnection(connected) {
    connection.textContent = connected ? "Verbonden met MacBook" : "Verbinding verbroken — opnieuw verbinden…";
    connection.dataset.connected = String(connected);
  },
  onError(message) {
    error.textContent = message;
  },
  onMessage(message) {
    if (message.type === "session.start") {
      sessionId = message.payload.sessionId;
      collecting = false;
    } else if (message.type === "question.current") {
      current = message.payload;
      sessionId = message.payload.sessionId;
      question.textContent = message.payload.text;
      progress.textContent = `Vraag ${message.payload.questionIndex} van ${message.payload.questionCount}`;
      getElement("#left-option").textContent = message.payload.leftOption;
      getElement("#right-option").textContent = message.payload.rightOption;
      const sent = device.send("camera.state", { state: "tracking", dwell: 0 });
      if (!sent) error.textContent = "Vraag ontvangen, maar verbinding is niet beschikbaar.";
      updateChoices();
    } else if (message.type === "session.state") {
      if (message.payload.sessionId !== sessionId) return;
      collecting = message.payload.phase === "collecting";
      phase.textContent = phaseLabel(message.payload.phase);
      updateChoices();
    } else if (message.type === "session.answer_ack") {
      if (message.payload.status === "accepted") {
        phase.textContent = "Keuze bevestigd.";
      } else {
        error.textContent = message.payload.reason ?? "Keuze afgewezen.";
      }
    } else if (message.type === "relay.error") {
      error.textContent = message.payload.message;
    }
  },
});

leftButton.addEventListener("click", () => choose("left"));
rightButton.addEventListener("click", () => choose("right"));
getElement("#empty").addEventListener("click", () => {
  device.send("camera.state", { state: "empty" });
  phase.textContent = "Niemand op de lijn";
});
getElement("#too-many").addEventListener("click", () => {
  device.send("camera.state", { state: "tooMany", count: 2 });
  phase.textContent = "Meerdere personen — keuze gepauzeerd";
});
window.addEventListener("beforeunload", () => device.close());

function choose(side: "left" | "right") {
  if (!current || !sessionId || !collecting) return;
  const sent = device.send("camera.answer_locked", {
    sessionId,
    questionId: current.questionId,
    questionIndex: current.questionIndex,
    side,
    answerId: createUuid(),
  });
  if (!sent) {
    error.textContent = "Keuze niet verzonden: verbinding met MacBook ontbreekt.";
    return;
  }
  collecting = false;
  phase.textContent = "Keuze wordt bevestigd…";
  updateChoices();
}

function updateChoices() {
  leftButton.disabled = !collecting;
  rightButton.disabled = !collecting;
}

function phaseLabel(value: string) {
  return value === "collecting" ? "Kies links of rechts."
    : value === "starting" ? "Volgende vraag wordt klaargezet…"
      : value === "summarizing" ? "Vier antwoorden ontvangen."
        : value === "delivering" ? "Woord wordt naar de visual gestuurd…"
          : value === "completed" ? "Sessie afgerond."
            : value;
}

function getElement<T extends Element = HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Ontbrekend camerasimulatie-element: ${selector}`);
  return element;
}
