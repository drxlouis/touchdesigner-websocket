import { isUuid, type WordEvent } from "../../shared/protocol";
import {
  MAX_WORD_LENGTH,
  normalizeInputShardWord,
  normalizeShardWord,
  normalizeSingleWord,
} from "../../shared/words";

/**
 * Het raam start leeg: alleen woorden van bezoekers (uit het SQLite-archief op
 * de MacBook) komen erin. Zonder woorden toont het raam alleen glas.
 */
export const INITIAL_WORDS: readonly string[] = [];

const STORAGE_KEY = "stained-glass-words";
const CHANNEL_NAME = "stained-glass-window";
const channel = typeof BroadcastChannel === "undefined"
  ? null
  : new BroadcastChannel(CHANNEL_NAME);

export { MAX_WORD_LENGTH, normalizeShardWord };

interface StoredWindow {
  words: string[];
  eventWords: Record<string, string>;
}

export function normalizeWords(words: readonly string[]) {
  return words.map(normalizeShardWord).filter(Boolean);
}

function parseStoredWindow(value: unknown): StoredWindow {
  if (Array.isArray(value)) {
    return { words: parseWords(value), eventWords: {} };
  }

  if (
    typeof value !== "object"
    || value === null
    || !("words" in value)
    || !("eventWords" in value)
    || !Array.isArray(value.words)
    || !value.words.every((word): word is string => typeof word === "string")
    || typeof value.eventWords !== "object"
    || value.eventWords === null
    || Array.isArray(value.eventWords)
  ) {
    throw new TypeError("The saved window state is invalid.");
  }

  const eventWords: Record<string, string> = {};
  for (const [eventId, word] of Object.entries(value.eventWords)) {
    if (isUuid(eventId) && typeof word === "string") {
      eventWords[eventId] = normalizeShardWord(word);
    }
  }
  return { words: normalizeWords(value.words), eventWords };
}

function parseWords(value: unknown) {
  if (!Array.isArray(value) || !value.every((word): word is string => typeof word === "string")) {
    throw new TypeError("The saved window words are invalid.");
  }

  return normalizeWords(value);
}

function readStoredWindow(): StoredWindow {
  let storedValue: string | null = null;
  try {
    storedValue = localStorage.getItem(STORAGE_KEY);
  } catch (error) {
    console.warn("Could not read the saved window words.", error);
  }
  if (storedValue === null) return { words: [...INITIAL_WORDS], eventWords: {} };

  try {
    return parseStoredWindow(JSON.parse(storedValue) as unknown);
  } catch (error) {
    console.warn("The saved window words were invalid; using the defaults.", error);
    return { words: [...INITIAL_WORDS], eventWords: {} };
  }
}

function saveStoredWindow(state: StoredWindow) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  channel?.postMessage(state.words);
}

export function readWindowWords() {
  return readStoredWindow().words;
}

export function publishWindowWords(words: readonly string[]) {
  const normalized = normalizeWords(words);
  const current = readStoredWindow();
  const retainedEvents = Object.fromEntries(
    Object.entries(current.eventWords).filter(([, word]) => normalized.includes(word)),
  );
  saveStoredWindow({ words: normalized, eventWords: retainedEvents });
  return normalized;
}

export function addWord(word: string) {
  const normalizedWord = normalizeInputShardWord(word);
  if (!normalizedWord) {
    throw new RangeError("Typ eerst een woord.");
  }

  const state = readStoredWindow();
  const words = normalizeWords([...state.words, normalizedWord]);
  saveStoredWindow({ ...state, words });
  return words;
}

export function addWordEvents(events: readonly WordEvent[]) {
  const state = readStoredWindow();
  let addedCount = 0;

  for (const event of events) {
    if (!isUuid(event.wordEventId)) {
      throw new TypeError("The archive event ID is invalid.");
    }
    const word = normalizeSingleWord(event.word);
    const existingWord = state.eventWords[event.wordEventId];
    if (existingWord !== undefined) {
      if (existingWord !== word) {
        throw new Error(`The archive event ${event.wordEventId} changed its word.`);
      }
      continue;
    }
    state.words.push(word);
    state.eventWords[event.wordEventId] = word;
    addedCount += 1;
  }

  if (addedCount > 0) saveStoredWindow(state);
  return { words: state.words, addedCount };
}

/**
 * Maak het raam gelijk aan het archief van de MacBook (de duurzame bron).
 * Woorden die niet in het archief staan (demo- of testwoorden, of woorden die
 * alleen lokaal in de editor zijn toegevoegd) verdwijnen. Geeft terug hoeveel
 * archiefwoorden nieuw waren voor dit raam.
 */
export function replaceWithArchive(events: readonly WordEvent[]) {
  const previous = readStoredWindow();
  const eventWords: Record<string, string> = {};
  const words: string[] = [];
  let addedCount = 0;
  for (const event of events) {
    if (!isUuid(event.wordEventId)) {
      throw new TypeError("The archive event ID is invalid.");
    }
    const word = normalizeSingleWord(event.word);
    if (eventWords[event.wordEventId] !== undefined) continue;
    eventWords[event.wordEventId] = word;
    words.push(word);
    if (previous.eventWords[event.wordEventId] === undefined) addedCount += 1;
  }
  const changed = words.length !== previous.words.length
    || words.some((word, index) => previous.words[index] !== word);
  if (changed) saveStoredWindow({ words, eventWords });
  return { words, addedCount, changed };
}

export function subscribeToWindowWords(onChange: (words: string[]) => void) {
  const handleUpdate = (value: unknown) => {
    if (Array.isArray(value)) {
      onChange(parseWords(value));
      return;
    }
    onChange(parseStoredWindow(value).words);
  };
  const handleStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY && event.newValue !== null) {
      handleUpdate(JSON.parse(event.newValue) as unknown);
    }
  };
  const handleMessage = (event: MessageEvent<unknown>) => handleUpdate(event.data);

  if (channel) {
    channel.addEventListener("message", handleMessage);
  } else {
    window.addEventListener("storage", handleStorage);
  }

  return () => {
    if (channel) {
      channel.removeEventListener("message", handleMessage);
    } else {
      window.removeEventListener("storage", handleStorage);
    }
  };
}
