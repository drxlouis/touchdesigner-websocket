import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WordArchive } from "../archive";

describe("WordArchive", () => {
  test("persists one normalized word per idempotent event", () => {
    const archive = new WordArchive(":memory:");
    const event = {
      wordEventId: "7f89d489-2fa2-4c48-b219-82fed13229da",
      word: "samen",
    };
    try {
      expect(archive.add(event)).toBe(true);
      expect(archive.add({ ...event, word: "SAMEN" })).toBe(false);
      expect(archive.list()).toEqual([{ wordEventId: event.wordEventId, word: "SAMEN" }]);
      expect(archive.count()).toBe(1);
      expect(() => archive.add({ ...event, word: "ANDERS" })).toThrow("ander woord");
      expect(() => archive.add({ ...event, word: "MEER RUIMTE" })).toThrow("precies één woord");
    } finally {
      archive.close();
    }
  });

  test("keeps the archive after the database is reopened", () => {
    const directory = mkdtempSync(join(tmpdir(), "scherven-archive-"));
    const filePath = join(directory, "words.sqlite");
    const event = {
      wordEventId: "7f89d489-2fa2-4c48-b219-82fed13229da",
      word: "SAMEN",
    };
    try {
      const first = new WordArchive(filePath);
      first.add(event);
      first.close();

      const reopened = new WordArchive(filePath);
      try {
        expect(reopened.list()).toEqual([event]);
      } finally {
        reopened.close();
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
