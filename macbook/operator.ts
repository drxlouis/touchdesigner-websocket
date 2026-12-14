import "./styles.css";
import { getPageAuthToken } from "../shared/browser-client";
import { describeCameraState } from "../pi-display/camera-status";
import { SESSION_QUESTION_COUNT, type MessagePayloadMap } from "../shared/protocol";

interface Question {
  id: string;
  text: string;
  leftOption: string;
  rightOption: string;
  leftValue: string;
  rightValue: string;
}

interface Status {
  session: {
    sessionId: string | null;
    phase: string;
    questionIndex: number | null;
    answeredCount: number;
    message?: string;
  };
  online: Record<string, boolean>;
  cameraState: MessagePayloadMap["camera.state"] | null;
  archiveCount: number;
}

const questionContainer = getElement<HTMLDivElement>("#questions");
const questionForm = getElement<HTMLFormElement>("#questions-form");
const questionStatus = getElement<HTMLParagraphElement>("#questions-status");
const startButton = getElement<HTMLButtonElement>("#start-session");
const retryButton = getElement<HTMLButtonElement>("#retry-session");
const abortButton = getElement<HTMLButtonElement>("#abort-session");
const cameraStateElement = getElement<HTMLParagraphElement>("#camera-state");
const cameraProgress = getElement<HTMLDivElement>("#camera-progress");
const cameraProgressFill = getElement<HTMLDivElement>("#camera-progress-fill");
const cameraProgressLabel = getElement<HTMLParagraphElement>("#camera-progress-label");
const authToken = getPageAuthToken();

for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href^="/mock/"]')) {
  if (!authToken) break;
  const url = new URL(link.href);
  url.searchParams.set("auth", authToken);
  link.href = url.toString();
}

startButton.addEventListener("click", async () => {
  startButton.disabled = true;
  try {
    await postJson("/api/session/start", {});
  } catch (error) {
    setStatus(errorMessage(error));
  } finally {
    await refreshStatus();
  }
});

retryButton.addEventListener("click", async () => {
  retryButton.disabled = true;
  try {
    await postJson("/api/session/retry", {});
  } catch (error) {
    setStatus(errorMessage(error));
  } finally {
    await refreshStatus();
  }
});

abortButton.addEventListener("click", async () => {
  abortButton.disabled = true;
  try {
    await postJson("/api/session/abort", {});
  } catch (error) {
    setStatus(errorMessage(error));
  } finally {
    abortButton.disabled = false;
    await refreshStatus();
  }
});

questionForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const questions = readQuestions();
  if (!questions) return;
  try {
    await putJson("/api/questions", questions);
    questionStatus.textContent = `De vragenpool (${questions.length} vragen) is opgeslagen.`;
  } catch (error) {
    questionStatus.textContent = errorMessage(error);
  }
});

void loadQuestions().catch((error: unknown) => {
  questionStatus.textContent = errorMessage(error);
});
void refreshStatus();
setInterval(() => void refreshStatus(), 1_500);

async function loadQuestions() {
  const response = await authorizedFetch("/api/questions");
  if (!response.ok) throw new Error(await apiErrorMessage(response));
  const questions = await response.json() as Question[];
  questionContainer.replaceChildren(...questions.map(renderQuestion));
}

function renderQuestion(question: Question, index: number) {
  const fieldset = document.createElement("fieldset");
  fieldset.className = "question-card";
  fieldset.dataset.questionId = question.id;
  fieldset.innerHTML = `
    <legend>Vraag ${index + 1}</legend>
    <label>Stelling<textarea name="text" maxlength="500" required></textarea></label>
    <div class="option-grid">
      <label>Links<input name="leftOption" maxlength="200" required /></label>
      <label>Rechts<input name="rightOption" maxlength="200" required /></label>
      <label>Waarde links<input name="leftValue" maxlength="20" pattern="\\S+" required /></label>
      <label>Waarde rechts<input name="rightValue" maxlength="20" pattern="\\S+" required /></label>
    </div>
  `;
  fieldset.querySelector<HTMLTextAreaElement>('[name="text"]')!.value = question.text;
  fieldset.querySelector<HTMLInputElement>('[name="leftOption"]')!.value = question.leftOption;
  fieldset.querySelector<HTMLInputElement>('[name="rightOption"]')!.value = question.rightOption;
  fieldset.querySelector<HTMLInputElement>('[name="leftValue"]')!.value = question.leftValue;
  fieldset.querySelector<HTMLInputElement>('[name="rightValue"]')!.value = question.rightValue;
  return fieldset;
}

function readQuestions(): Question[] | null {
  const fieldsets = [...questionContainer.querySelectorAll<HTMLFieldSetElement>(".question-card")];
  const questions = fieldsets.map((fieldset) => ({
    id: fieldset.dataset.questionId ?? "",
    text: fieldset.querySelector<HTMLTextAreaElement>('[name="text"]')!.value.trim(),
    leftOption: fieldset.querySelector<HTMLInputElement>('[name="leftOption"]')!.value.trim(),
    rightOption: fieldset.querySelector<HTMLInputElement>('[name="rightOption"]')!.value.trim(),
    leftValue: fieldset.querySelector<HTMLInputElement>('[name="leftValue"]')!.value.trim(),
    rightValue: fieldset.querySelector<HTMLInputElement>('[name="rightValue"]')!.value.trim(),
  }));
  if (questions.length < SESSION_QUESTION_COUNT || questions.some((question) => (
    !question.id || !question.text || !question.leftOption || !question.rightOption
    || !question.leftValue || !question.rightValue
  ))) {
    questionStatus.textContent = "Vul voor elke vraag een stelling, twee opties en twee waarden in.";
    return null;
  }
  return questions;
}

async function refreshStatus() {
  try {
    const response = await authorizedFetch("/api/status");
    if (!response.ok) throw new Error(await apiErrorMessage(response));
    const status = await response.json() as Status;
    getElement("#session-phase").textContent = translatePhase(status.session.phase);
    getElement("#session-detail").textContent = describeStatus(status);
    getElement("#answer-count").textContent = `${status.session.answeredCount}/${SESSION_QUESTION_COUNT}`;
    getElement("#archive-count").textContent = String(status.archiveCount);
    renderCameraStatus(status.online.camera, status.cameraState);
    retryButton.hidden = status.session.phase !== "error" || status.session.answeredCount !== SESSION_QUESTION_COUNT;
    abortButton.hidden = !["starting", "collecting"].includes(status.session.phase)
      && !(status.session.phase === "error" && status.session.answeredCount !== SESSION_QUESTION_COUNT);
    startButton.disabled = !["idle", "completed", "error", "paused"].includes(status.session.phase)
      || !status.online.camera
      || !status.online.question_display;
  } catch (error) {
    const message = errorMessage(error);
    getElement("#session-phase").textContent = message.toLowerCase().includes("token")
      ? "Coordinator-token ongeldig"
      : "MacBook-service niet bereikbaar";
    getElement("#session-detail").textContent = message;
    startButton.disabled = true;
  }
}

function describeStatus(status: Status) {
  const connections = [
    `camera ${status.online.camera ? "online" : "offline"}`,
    `vragendisplay ${status.online.question_display ? "online" : "offline"}`,
    `visual ${status.online.visual ? "online" : "offline"}`,
  ].join(" · ");
  const active = status.session.sessionId
    ? `Vraag ${status.session.questionIndex ?? "—"} · sessie ${status.session.sessionId.slice(0, 8)}`
    : "Nog geen sessie gestart";
  return [active, connections, status.session.message].filter(Boolean).join(" · ");
}

function renderCameraStatus(
  online: boolean | undefined,
  cameraState: Status["cameraState"],
) {
  if (!online) {
    cameraStateElement.textContent = "Camera offline";
    setCameraProgress(0);
    return;
  }
  if (!cameraState) {
    cameraStateElement.textContent = "Camera online; wacht op een actieve vraag.";
    setCameraProgress(0);
    return;
  }
  const status = describeCameraState(cameraState);
  cameraStateElement.textContent = status.message;
  setCameraProgress(status.progress);
}

function setCameraProgress(value: number) {
  const progress = Math.max(0, Math.min(100, value));
  cameraProgressFill.style.width = `${progress}%`;
  cameraProgress.setAttribute("aria-valuenow", String(progress));
  cameraProgressLabel.textContent = `Stilstand: ${progress}%`;
}

function translatePhase(phase: string) {
  const labels: Record<string, string> = {
    idle: "Klaar voor een sessie",
    starting: "Vraag wordt klaargezet",
    collecting: "Wacht op de keuze",
    summarizing: "Woord wordt bepaald",
    delivering: "Woord naar de visual",
    completed: "Sessie afgerond",
    paused: "Sessie gepauzeerd",
    error: "Verwerking vraagt aandacht",
  };
  return labels[phase] ?? phase;
}

async function postJson(url: string, value: unknown) {
  const response = await authorizedFetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value),
  });
  if (!response.ok) throw new Error(await apiErrorMessage(response));
  return response.json();
}

async function putJson(url: string, value: unknown) {
  const response = await authorizedFetch(url, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value),
  });
  if (!response.ok) throw new Error(await apiErrorMessage(response));
  return response.json();
}

function authorizedFetch(url: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers);
  if (authToken) headers.set("Authorization", `Bearer ${authToken}`);
  return fetch(url, { ...init, headers });
}

async function apiErrorMessage(response: Response) {
  const body = await response.text();
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed === "object" && parsed !== null && "error" in parsed) {
      const message = parsed.error;
      if (typeof message === "string" && message) return message;
    }
  } catch {
    return body || `HTTP ${response.status}`;
  }
  return body || `HTTP ${response.status}`;
}

function setStatus(message: string) {
  getElement("#session-detail").textContent = message;
}

function getElement<T extends Element>(selector: string) {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error(`Ontbrekend bedieningselement: ${selector}`);
  return element;
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}
