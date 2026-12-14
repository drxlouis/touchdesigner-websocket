import { connectBrowserDevice } from "../shared/browser-client";
import type { ProtocolMessage } from "../shared/protocol";
import { describeCameraState } from "./camera-status";

const connection = getElement("#connection");
const question = getElement("#question");
const progress = getElement("#progress");
const status = getElement("#status");
const cameraState = getElement("#camera-state");
const cameraProgress = getElement("#camera-progress");
const cameraProgressFill = getElement("#camera-progress-fill");
const cameraProgressLabel = getElement("#camera-progress-label");
const leftOption = getElement("#left-option");
const rightOption = getElement("#right-option");
let currentQuestion: Extract<ProtocolMessage, { type: "question.current" }>["payload"] | null = null;
let sessionId: string | null = null;

const device = connectBrowserDevice({
  role: "question_display",
  device: "question-display-pi-b",
  capabilities: ["question.display"],
  mode: "live",
  onConnection(connected) {
    connection.textContent = connected
      ? "Verbonden met MacBook"
      : "Verbinding verbroken — opnieuw verbinden…";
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
      if (sessionId && sessionId !== message.payload.sessionId) return;
      currentQuestion = message.payload;
      sessionId = message.payload.sessionId;
      question.textContent = message.payload.text;
      progress.textContent = `Vraag ${message.payload.questionIndex} van ${message.payload.questionCount}`;
      leftOption.textContent = message.payload.leftOption;
      rightOption.textContent = message.payload.rightOption;
      status.textContent = "Vraag wordt getoond.";
      resetCameraStatus();
      device.send("question.display_state", {
        sessionId,
        questionId: currentQuestion.questionId,
        state: "displaying",
      });
    } else if (message.type === "camera.state") {
      const cameraStatus = describeCameraState(message.payload);
      cameraState.textContent = cameraStatus.message;
      setCameraProgress(cameraStatus.progress);
    } else if (message.type === "session.state") {
      if (message.payload.sessionId !== sessionId) return;
      if (message.payload.phase !== "collecting") resetCameraStatus();
      if (message.payload.phase === "collecting") {
        status.textContent = "Ga links of rechts op de lijn staan en blijf 5 seconden stil.";
      } else if (message.payload.phase === "summarizing") {
        status.textContent = "Jouw antwoorden worden samengevat tot één waarde…";
      } else if (message.payload.phase === "completed") {
        status.textContent = "Bedankt voor je bijdrage.";
      } else if (message.payload.message) {
        status.textContent = message.payload.message;
      }
    } else if (message.type === "relay.error") {
      status.textContent = message.payload.message;
    }
  },
});

window.addEventListener("beforeunload", () => device.close());

function getElement<T extends Element = HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Ontbrekend vragendisplay-element: ${selector}`);
  return element;
}

function resetCameraStatus() {
  cameraState.textContent = "Camera wacht op een actieve vraag.";
  setCameraProgress(0);
}

function setCameraProgress(value: number) {
  const progress = Math.max(0, Math.min(100, value));
  cameraProgressFill.setAttribute("style", `width: ${progress}%`);
  cameraProgress.setAttribute("aria-valuenow", String(progress));
  cameraProgressLabel.textContent = `Stilstand: ${progress}%`;
}
