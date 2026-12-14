import "./styles.css";
import { connectBrowserDevice } from "../shared/browser-client";
import type { ProtocolMessage } from "../shared/protocol";

const connection = getElement("#connection");
const question = getElement("#question");
const progress = getElement("#progress");
const status = getElement("#status");
let currentQuestion: Extract<ProtocolMessage, { type: "question.current" }>["payload"] | null = null;
let sessionId: string | null = null;

const device = connectBrowserDevice({
  role: "question_display",
  device: "question-display-mock",
  capabilities: ["question.display", "question.mock"],
  mode: "mock",
  onConnection(connected) {
    connection.textContent = connected ? "Verbonden met MacBook" : "Verbinding verbroken — opnieuw verbinden…";
    connection.dataset.connected = String(connected);
  },
  onError(message) {
    status.textContent = message;
  },
  onMessage(message) {
    if (message.type === "session.start") {
      sessionId = message.payload.sessionId;
      status.textContent = "Sessie gestart.";
    } else if (message.type === "question.current") {
      currentQuestion = message.payload;
      sessionId = message.payload.sessionId;
      question.textContent = message.payload.text;
      progress.textContent = `Vraag ${message.payload.questionIndex} van ${message.payload.questionCount}`;
      getElement("#left-option").textContent = message.payload.leftOption;
      getElement("#right-option").textContent = message.payload.rightOption;
      status.textContent = "Vraag wordt getoond.";
      device.send("question.display_state", {
        sessionId,
        questionId: currentQuestion.questionId,
        state: "displaying",
      });
    } else if (message.type === "camera.state") {
      if (message.payload.state === "empty") status.textContent = "Wacht tot iemand op de lijn staat.";
      else if (message.payload.state === "tooMany") status.textContent = "Eén bezoeker tegelijk, graag.";
      else status.textContent = "Keuze wordt gevolgd…";
    } else if (message.type === "session.state") {
      if (message.payload.sessionId !== sessionId) return;
      if (message.payload.phase === "collecting") status.textContent = "Kies links of rechts.";
      else if (message.payload.phase === "summarizing") status.textContent = "De antwoorden worden samengevat tot één waarde.";
      else if (message.payload.phase === "completed") status.textContent = "Bedankt voor je bijdrage.";
      else if (message.payload.message) status.textContent = message.payload.message;
    }
  },
});

window.addEventListener("beforeunload", () => device.close());

function getElement<T extends Element = HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Ontbrekend vragendisplay-element: ${selector}`);
  return element;
}
