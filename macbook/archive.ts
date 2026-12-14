import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { Database } from "bun:sqlite";
import { isUuid, type WordEvent } from "../shared/protocol";
import { normalizeSingleWord } from "../shared/words";

const DEFAULT_DATABASE_PATH = resolve(import.meta.dir, "data/words.sqlite");

export class WordArchive {
  private readonly database: Database;
  private readonly findStatement;
  private readonly insertStatement;
  private readonly listStatement;
  private readonly countStatement;

  constructor(filePath = resolve(process.env.SCHERVEN_DB_PATH ?? DEFAULT_DATABASE_PATH)) {
    if (filePath !== ":memory:") mkdirSync(dirname(filePath), { recursive: true });
    this.database = new Database(filePath);
    this.database.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS word_events (
        word_event_id TEXT PRIMARY KEY,
        word TEXT NOT NULL
      );
    `);
    this.findStatement = this.database.query<{ word: string }, [string]>(
      "SELECT word FROM word_events WHERE word_event_id = ?",
    );
    this.insertStatement = this.database.query(
      "INSERT INTO word_events (word_event_id, word) VALUES (?, ?)",
    );
    this.listStatement = this.database.query<WordEvent, []>(
      "SELECT word_event_id AS wordEventId, word FROM word_events ORDER BY rowid",
    );
    this.countStatement = this.database.query<{ count: number }, []>(
      "SELECT COUNT(*) AS count FROM word_events",
    );
  }

  add(event: WordEvent): boolean {
    if (!isUuid(event.wordEventId)) throw new TypeError("Ongeldig woord-event-id.");
    const word = normalizeSingleWord(event.word);
    const existing = this.findStatement.get(event.wordEventId);
    if (existing) {
      if (existing.word !== word) {
        throw new Error(`Woord-event ${event.wordEventId} is al met een ander woord opgeslagen.`);
      }
      return false;
    }

    this.insertStatement.run(event.wordEventId, word);
    return true;
  }

  list(): WordEvent[] {
    return this.listStatement.all();
  }

  count(): number {
    return this.countStatement.get()?.count ?? 0;
  }

  close() {
    this.database.close();
  }
}
