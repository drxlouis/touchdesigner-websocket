import type { MessagePayloadMap } from "../shared/protocol";

type CameraState = MessagePayloadMap["camera.state"];

export function describeCameraState(state: CameraState) {
  if (state.state === "empty") {
    return { message: "Wacht tot iemand op de lijn staat.", progress: 0 };
  }
  if (state.state === "tooMany") {
    return { message: "Eén bezoeker tegelijk, graag.", progress: 0 };
  }
  const progress = Math.round(state.dwell * 100);
  return {
    message: progress === 100
      ? "Stilstand herkend; antwoordverwerking blijft uit."
      : "Positie wordt gevolgd; blijf stil staan.",
    progress,
  };
}
