import { describe, expect, test } from "bun:test";
import {
  CLAUDE_MODEL,
  createClaudeSummaryAdapter,
  createDefaultSummaryAdapter,
  createValueTallySummaryAdapter,
  withFallback,
  type AnswerInput,
} from "../summary";

const answers: AnswerInput[] = [
  { questionId: "a", question: "Vraag A", selectedOption: "Meer groen", value: "Natuur" },
  { questionId: "b", question: "Vraag B", selectedOption: "Meer rust", value: "Rust" },
  { questionId: "c", question: "Vraag C", selectedOption: "Tot rust komen", value: "Rust" },
  { questionId: "d", question: "Vraag D", selectedOption: "Met de fiets", value: "Duurzaamheid" },
  { questionId: "e", question: "Vraag E", selectedOption: "Een gezonde planeet", value: "Natuur" },
];

function claudeReply(text: string, stopReason = "end_turn") {
  return Response.json({
    stop_reason: stopReason,
    content: [{ type: "text", text }],
  });
}

describe("waardetelling (offline reserve)", () => {
  test("kiest de vaakst gekozen waarde; bij gelijkspel de eerst gekozen", async () => {
    // Natuur (2, eerst) en Rust (2) staan gelijk: Natuur wint.
    expect(await createValueTallySummaryAdapter().summarize(answers)).toBe("NATUUR");
    const moreRest = answers.map((answer, index) => (
      index === 3 ? { ...answer, value: "Rust" } : answer
    ));
    expect(await createValueTallySummaryAdapter().summarize(moreRest)).toBe("RUST");
  });

  test("weigert een onvolledige sessie", async () => {
    await expect(createValueTallySummaryAdapter().summarize(answers.slice(0, 4))).rejects.toThrow("precies 5");
  });
});

describe("Claude-samenvatter", () => {
  test("stuurt alleen tekstantwoorden met de sleutel in de header en normaliseert het woord", async () => {
    let request: { url: string; init: RequestInit } | null = null;
    const fetcher = (async (url: string, init: RequestInit) => {
      request = { url, init };
      return claudeReply(JSON.stringify({ woord: "Verbondenheid." }));
    }) as unknown as typeof fetch;
    const word = await createClaudeSummaryAdapter({ apiKey: "test-key", fetcher }).summarize(answers);
    expect(word).toBe("VERBONDENHEID");
    expect(request!.url).toBe("https://api.anthropic.com/v1/messages");
    const headers = request!.init.headers as Record<string, string>;
    expect(headers["x-api-key"]).toBe("test-key");
    const body = JSON.parse(String(request!.init.body));
    expect(body.model).toBe(CLAUDE_MODEL);
    expect(JSON.stringify(body)).not.toContain("test-key");
    expect(body.messages[0].content).toContain("Meer groen");
    expect(body.messages[0].content).toContain("Natuur");
  });

  test("weigert meerdere woorden, fouten en geweigerde antwoorden", async () => {
    const make = (response: Response) => createClaudeSummaryAdapter({
      apiKey: "k",
      fetcher: (async () => response) as unknown as typeof fetch,
    });
    await expect(make(claudeReply(JSON.stringify({ woord: "Meer groen" }))).summarize(answers))
      .rejects.toThrow("één woord");
    await expect(make(new Response("nee", { status: 529 })).summarize(answers)).rejects.toThrow("529");
    await expect(make(claudeReply("{}", "refusal")).summarize(answers)).rejects.toThrow("refusal");
  });

  test("valt terug op de waardetelling als Claude onbereikbaar is", async () => {
    const offline = createClaudeSummaryAdapter({
      apiKey: "k",
      fetcher: (async () => { throw new TypeError("fetch failed"); }) as unknown as typeof fetch,
    });
    const logs: string[] = [];
    const adapter = withFallback(offline, createValueTallySummaryAdapter(), (message) => logs.push(message));
    expect(await adapter.summarize(answers)).toBe("NATUUR");
    expect(logs[0]).toContain("lokale waardetelling");
  });

  test("zonder API-sleutel wordt alleen de waardetelling gebruikt", async () => {
    const originalWarn = console.warn;
    console.warn = () => {};
    try {
      expect(await createDefaultSummaryAdapter({}).summarize(answers)).toBe("NATUUR");
    } finally {
      console.warn = originalWarn;
    }
  });
});
