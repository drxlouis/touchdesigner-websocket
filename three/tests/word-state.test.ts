import { beforeEach, describe, expect, test } from "bun:test";
import {
  createLayout,
  evaluatePoint,
  getCellColumns,
  getLikelyLines,
  getWordShape,
  measureCells,
  sampleEnvelope,
  planWarpedText,
  updateLayout,
} from "../src/layout";
import {
  addWordEvents,
  addWord,
  normalizeShardWord,
  publishWindowWords,
  readWindowWords,
  replaceWithArchive,
} from "../src/word-state";
import { ARRIVAL_TIMING, arrivalDuration, landTime } from "../src/glass/arrival";

const storedValues = new Map<string, string>();
const storage = {
  get length() {
    return storedValues.size;
  },
  clear() {
    storedValues.clear();
  },
  getItem(key: string) {
    return storedValues.get(key) ?? null;
  },
  key(index: number) {
    return [...storedValues.keys()][index] ?? null;
  },
  removeItem(key: string) {
    storedValues.delete(key);
  },
  setItem(key: string, value: string) {
    storedValues.set(key, value);
  },
} satisfies Storage;

beforeEach(() => {
  storedValues.clear();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: storage,
  });
});

describe("addWord", () => {
  test("normalizes and appends the sample teacher terms", () => {
    publishWindowWords(["CODE", "DESIGN", "VRAAG", "DROOM"]);

    const words = [
      addWord("meer ruimte"),
      addWord("blijf vragen"),
      addWord("durf falen"),
      addWord("samen doen"),
    ].at(-1);

    expect(words).toEqual([
      "CODE",
      "DESIGN",
      "VRAAG",
      "DROOM",
      "MEER RUIMTE",
      "BLIJF VRAGEN",
      "DURF FALEN",
      "SAMEN DOEN",
    ]);
  });

  test("accepts 20 characters and rejects longer or empty terms", () => {
    publishWindowWords(["START"]);

    expect(addWord("12345678901234567890").at(-1)).toBe("12345678901234567890");
    expect(() => addWord("123456789012345678901")).toThrow("maximaal 20");
    expect(() => addWord("   ")).toThrow("Typ eerst een woord.");
    expect(readWindowWords()).toHaveLength(2);
  });

  test("allows duplicate terms and grows beyond the previous word limit", () => {
    let words = publishWindowWords(["CODE", "DESIGN", "VRAAG", "DROOM"]);
    for (let index = 0; index < 35; index++) {
      words = addWord(index === 0 ? "CODE" : `WOORD ${index}`);
    }

    expect(words).toHaveLength(39);
    expect(addWord("LAATSTE")).toHaveLength(40);
  });

  test("adds archive events idempotently and rejects an event that changes", () => {
    const event = { wordEventId: "7f89d489-2fa2-4c48-b219-82fed13229da", word: "SAMEN" };

    expect(addWordEvents([event])).toMatchObject({ addedCount: 1 });
    expect(addWordEvents([event])).toMatchObject({ addedCount: 0 });
    expect(readWindowWords().at(-1)).toBe("SAMEN");
    expect(() => addWordEvents([{ ...event, word: "ANDERS" }])).toThrow("changed its word");
  });

  test("restores every archived word without a 24-word cap", () => {
    const events = Array.from({ length: 40 }, (_, index) => ({
      wordEventId: crypto.randomUUID(),
      word: `WOORD${index}`,
    }));

    expect(addWordEvents(events).addedCount).toBe(40);
    expect(readWindowWords().slice(-40)).toEqual(events.map((event) => event.word));
    expect(addWordEvents(events).addedCount).toBe(0);
  });
});

describe("normalizeShardWord", () => {
  test("trims, collapses spaces and uppercases", () => {
    expect(normalizeShardWord("  samen \n  doen\t")).toBe("SAMEN DOEN");
    expect(normalizeShardWord("")).toBe("");
  });

  test("never exceeds 20 characters and cuts at a space when possible", () => {
    expect(normalizeShardWord("12345678901234567890")).toBe("12345678901234567890");
    expect(normalizeShardWord("leren door te durven falen")).toBe("LEREN DOOR TE DURVEN");
    expect(normalizeShardWord("onderwijsvernieuwingstraject")).toBe("ONDERWIJSVERNIEUWING");
    for (const input of ["a b c d e f g h i j k l m", "x".repeat(40), "één twee drie vier vijf"]) {
      expect(Array.from(normalizeShardWord(input)).length).toBeLessThanOrEqual(20);
    }
  });

  test("repairs overlong saved words instead of breaking the window", () => {
    localStorage.setItem("stained-glass-words", JSON.stringify(["een veel te lange zin voor glas"]));
    expect(readWindowWords()).toEqual(["EEN VEEL TE LANGE"]);
    localStorage.setItem("stained-glass-words", "{kapot");
    // Kapotte opslag breekt het raam niet: het valt terug op leeg (het archief vult het weer).
    expect(readWindowWords()).toEqual([]);
  });
});

describe("organic layout", () => {
  const halfSize = { x: 0.718, y: 0.403 };

  test("every word keeps a shard while the window grows", () => {
    let wordsInWindow = ["CODE", "DESIGN", "VRAAG", "DROOM"];
    let layout = createLayout(wordsInWindow, halfSize);
    for (let count = 5; count <= 24; count += 3) {
      wordsInWindow = [...wordsInWindow, `WOORD ${count}`, "SAMEN", "NIEUWSGIERIGHEID"];
      layout = updateLayout(layout, wordsInWindow, halfSize);
      const cells = measureCells(layout.sites, halfSize);
      const total = cells.reduce((sum, cell) => sum + cell.area, 0);
      expect(total).toBeCloseTo(4 * halfSize.x * halfSize.y, 6);
      for (const cell of cells.slice(0, wordsInWindow.length)) {
        expect(cell.area).toBeGreaterThan(0);
      }
    }
  });

  test("keeps shard identity and is deterministic", () => {
    const before = createLayout(["CODE", "DESIGN", "VRAAG", "DROOM", "KUNST"], halfSize);
    const after = updateLayout(before, ["CODE", "DESIGN", "VRAAG", "DROOM", "KUNST", "SAMEN"], halfSize);
    expect(after.sites.filter((site) => site.kind === "word").map((site) => site.id))
      .toEqual(["w0", "w1", "w2", "w3", "w4", "w5"]);
    expect(createLayout(["A", "B"], halfSize)).toEqual(createLayout(["A", "B"], halfSize));
  });

  test("long words get longer and larger shards than short ones", () => {
    expect(getWordShape("NIEUWSGIERIGHEID").aspect).toBeGreaterThan(getWordShape("CODE").aspect);
    const layout = createLayout(["NIEUWSGIERIGHEID", "CODE", "DESIGN", "ZORG"], halfSize);
    const cells = measureCells(layout.sites, halfSize);
    expect(cells[0]!.area).toBeGreaterThan(cells[1]!.area * 1.6);
    expect(cells[1]!.area).toBeGreaterThan(Math.max(...cells.slice(4).map((cell) => cell.area)));
  });
});

describe("warped lettering", () => {
  const halfSize = { x: 0.718, y: 0.403 };
  const layout = createLayout(["INNOVATIE", "CODE", "SAMEN DOEN", "KUNST"], halfSize);

  test("letters stay inside their shard with clearance from the lead", () => {
    const site = layout.sites[0]!;
    const columns = getCellColumns(layout, 0, site.angle, 0.013);
    const plan = planWarpedText(columns, [{ aspect: 4, penalty: 0 }])!;
    expect(plan.x1).toBeGreaterThan(plan.x0);
    for (const column of columns.filter((entry) => entry.x >= plan.x0 && entry.x <= plan.x1)) {
      for (const v of [column.bottom, (column.bottom + column.top) / 2, column.top]) {
        const x = site.x + column.x * Math.cos(site.angle) - v * Math.sin(site.angle);
        const y = site.y + column.x * Math.sin(site.angle) + v * Math.cos(site.angle);
        const sample = evaluatePoint(layout.sites, halfSize, x, y);
        expect(sample.index).toBe(0);
        expect(sample.edge).toBeGreaterThan(0.008);
      }
    }
  });

  test("picks the least distorting layout and never over-stretches", () => {
    const columns = getCellColumns(layout, 0, layout.sites[0]!.angle, 0.013);
    const plan = planWarpedText(columns, [
      { aspect: 40, penalty: 0 },
      { aspect: 4, penalty: 0 },
    ])!;
    expect(plan.candidateIndex).toBe(1);
    const tall = planWarpedText(columns, [{ aspect: 0.2, penalty: 0 }])!;
    expect(tall.stretch).toBeLessThanOrEqual(3 + 1e-9);
  });
});

describe("terms up to 20 characters", () => {
  test("short and 20-character terms get similarly tall letters", () => {
    const halfSize = { x: 0.718, y: 0.403 };
    const terms = [
      "ONDERWIJSVERNIEUWING", "CODE", "BLIJF VRAGEN STELLEN", "ZORG",
      "INTERDISCIPLINAIR", "KUNST", "ONZEKERHEID OMARMEN", "SPEL", "DIALOOG",
    ];
    let layout = createLayout(terms.slice(0, 4), halfSize);
    for (let count = 5; count <= terms.length; count++) {
      layout = updateLayout(layout, terms.slice(0, count), halfSize);
    }
    const heights = terms.map((term, index) => {
      expect(Array.from(term).length).toBeLessThanOrEqual(20);
      const shape = getWordShape(term);
      const columns = getCellColumns(layout, index, layout.sites[index]!.angle, 0.013);
      const plan = planWarpedText(columns, [{ aspect: shape.textAspect, penalty: 0 }])!;
      expect(plan).not.toBeNull();
      const envelope = sampleEnvelope(columns, plan, 32);
      const height = envelope.reduce((sum, edge) => sum + edge.top - edge.bottom, 0) / 32;
      return height / getLikelyLines(term).length;
    });
    expect(Math.max(...heights) / Math.min(...heights)).toBeLessThan(1.9);
  });
});

describe("opgeschoond raam", () => {
  test("start leeg zonder demowoorden", () => {
    expect(readWindowWords()).toEqual([]);
  });

  test("het archief vervangt demo-, test- en lokale woorden", () => {
    publishWindowWords(["INNOVATIE", "WEB3"]);
    addWord("lokaal");
    const events = [
      { wordEventId: crypto.randomUUID(), word: "RUST" },
      { wordEventId: crypto.randomUUID(), word: "MOED" },
    ];
    const first = replaceWithArchive(events);
    expect(first).toMatchObject({ words: ["RUST", "MOED"], addedCount: 2, changed: true });
    expect(readWindowWords()).toEqual(["RUST", "MOED"]);

    const same = replaceWithArchive(events);
    expect(same).toMatchObject({ addedCount: 0, changed: false });

    const extra = { wordEventId: crypto.randomUUID(), word: "NATUUR" };
    expect(replaceWithArchive([...events, extra])).toMatchObject({ addedCount: 1, changed: true });
    expect(replaceWithArchive([])).toMatchObject({ words: [], changed: true });
    expect(readWindowWords()).toEqual([]);
  });
});

describe("scherf-fly-in timing", () => {
  test("letters landen van links naar rechts en binnen de totale duur", () => {
    const pieces = Array.from({ length: 30 }, (_, index) => ({ id: index + 1, letter: index % 10 }));
    for (const piece of pieces) {
      const land = landTime(piece);
      expect(land).toBeGreaterThanOrEqual(ARRIVAL_TIMING.flight + piece.letter * ARRIVAL_TIMING.letterStep);
      expect(land).toBeLessThan(
        ARRIVAL_TIMING.flight + piece.letter * ARRIVAL_TIMING.letterStep + ARRIVAL_TIMING.jitter,
      );
    }
    const duration = arrivalDuration(pieces);
    expect(duration).toBeLessThan(ARRIVAL_TIMING.flight + 10 * ARRIVAL_TIMING.letterStep + ARRIVAL_TIMING.jitter + ARRIVAL_TIMING.settle);
  });
});
