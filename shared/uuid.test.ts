import { describe, expect, test } from "bun:test";
import { createUuid } from "./uuid";

describe("createUuid", () => {
  test("uses native randomUUID when available", () => {
    const expected = "a41b1d6e-1293-43c0-947a-6fd5b6d41312";

    expect(createUuid({
      randomUUID: () => expected,
      getRandomValues: () => {
        throw new Error("getRandomValues should not be used");
      },
    })).toBe(expected);
  });

  test("creates a UUIDv4 with getRandomValues when randomUUID is unavailable", () => {
    expect(createUuid({
      getRandomValues: (bytes) => {
        bytes.fill(0);
        return bytes;
      },
    })).toBe("00000000-0000-4000-8000-000000000000");
  });
});
