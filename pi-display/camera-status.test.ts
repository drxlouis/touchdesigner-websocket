import { describe, expect, test } from "bun:test";
import { describeCameraState } from "./camera-status";

describe("display camera status", () => {
  test("clears the dwell bar when nobody is on the line", () => {
    expect(describeCameraState({ state: "empty" })).toEqual({
      message: "Wacht tot iemand op de lijn staat.",
      progress: 0,
    });
  });

  test("warns about multiple visitors and resets the bar", () => {
    expect(describeCameraState({ state: "tooMany", count: 2 })).toEqual({
      message: "Eén bezoeker tegelijk, graag.",
      progress: 0,
    });
  });

  test("shows the received dwell percentage", () => {
    expect(describeCameraState({ state: "tracking", dwell: 0.64 })).toEqual({
      message: "Positie wordt gevolgd; blijf stil staan.",
      progress: 64,
    });
  });

  test("keeps answers disabled after the dwell threshold", () => {
    expect(describeCameraState({ state: "tracking", dwell: 1 })).toEqual({
      message: "Stilstand herkend; antwoordverwerking blijft uit.",
      progress: 100,
    });
  });
});
