import { SESSION_QUESTION_COUNT } from "../shared/protocol";
import { normalizeSingleWord } from "../shared/words";

/** Eén antwoord zoals de samenvatter het krijgt: alleen tekst, nooit beelden of pose-data. */
export interface AnswerInput {
  questionId: string;
  question: string;
  selectedOption: string;
  /** Waarde waar de gekozen optie op wijst (uit de vragenpool). */
  value: string;
}

export interface SummaryAdapter {
  summarize(answers: readonly AnswerInput[]): Promise<string>;
}

function requireFullSession(answers: readonly AnswerInput[], who: string) {
  if (answers.length !== SESSION_QUESTION_COUNT) {
    throw new RangeError(`${who} verwacht precies ${SESSION_QUESTION_COUNT} antwoorden.`);
  }
}

/** Deterministische mock voor tests. */
export function createMockSummaryAdapter(): SummaryAdapter {
  return {
    async summarize(answers) {
      requireFullSession(answers, "De mock-samenvatter");
      return "SAMEN";
    },
  };
}

/**
 * Offline reserve: de vaakst gekozen waarde wint; bij gelijkspel de waarde die
 * het eerst gekozen werd. Werkt zonder internet of API-sleutel.
 */
export function createValueTallySummaryAdapter(): SummaryAdapter {
  return {
    async summarize(answers) {
      requireFullSession(answers, "De waardetelling");
      return pickMostChosenValue(answers);
    },
  };
}

export function pickMostChosenValue(answers: readonly AnswerInput[]): string {
  const counts = new Map<string, { count: number; first: number }>();
  answers.forEach((answer, index) => {
    const key = answer.value.trim();
    const entry = counts.get(key);
    if (entry) entry.count += 1;
    else counts.set(key, { count: 1, first: index });
  });
  let best: [string, { count: number; first: number }] | null = null;
  for (const entry of counts) {
    if (!best || entry[1].count > best[1].count) best = entry;
  }
  if (!best) throw new RangeError("Geen antwoorden om samen te vatten.");
  return normalizeSingleWord(best[0]);
}

export const CLAUDE_MODEL = "claude-haiku-5-5";
const CLAUDE_URL = "https://api.anthropic.com/v1/messages";
const CLAUDE_TIMEOUT_MS = 12_000;

const SYSTEM_PROMPT = `Je werkt voor "De Scherven van Morgen", een interactieve lichtinstallatie op Campus Leeuwstraat in Gent (een voormalig klooster van de zusters franciscanessen). Bezoekers van 7 tot 70 jaar kiezen bij vijf stellingen links of rechts. Uit hun keuzes leid je af welke waarde zij het belangrijkst vinden voor de toekomst van Gent, IMD of technologie.

Geef precies één Nederlands woord: een waarde als zelfstandig naamwoord (bijvoorbeeld Verbondenheid, Rust, Nieuwsgierigheid, Duurzaamheid). Het woord komt als scherf op een glasraam, dus:
- één woord, geen spaties, maximaal 20 tekens;
- positief, begrijpelijk voor kinderen en volwassenen;
- geen namen, merken of woorden die iemand kunnen kwetsen.
De waarden bij de keuzes zijn een hint; je mag een overkoepelend woord kiezen dat de vijf keuzes beter samenvat.`;

export interface ClaudeSummaryOptions {
  apiKey: string;
  fetcher?: typeof fetch;
  model?: string;
  timeoutMs?: number;
}

/**
 * Claude-samenvatter via de Messages API (fetch, geen extra dependency).
 * Stuurt alleen de vijf tekstantwoorden; nooit camerabeelden of pose-data.
 */
export function createClaudeSummaryAdapter(options: ClaudeSummaryOptions): SummaryAdapter {
  const fetcher = options.fetcher ?? fetch;
  const model = options.model ?? CLAUDE_MODEL;
  return {
    async summarize(answers) {
      requireFullSession(answers, "De Claude-samenvatter");
      const lines = answers.map((answer, index) => (
        `${index + 1}. Stelling: "${answer.question}" → keuze: "${answer.selectedOption}" (wijst op: ${answer.value})`
      ));
      const response = await fetcher(CLAUDE_URL, {
        method: "POST",
        signal: AbortSignal.timeout(options.timeoutMs ?? CLAUDE_TIMEOUT_MS),
        headers: {
          "content-type": "application/json",
          "x-api-key": options.apiKey,
          "anthropic-version": "2026-10-21",
        },
        body: JSON.stringify({
          model,
          max_tokens: 2048,
          output_config: {
            effort: "low",
            format: {
              type: "json_schema",
              schema: {
                type: "object",
                properties: { woord: { type: "string" } },
                required: ["woord"],
                additionalProperties: false,
              },
            },
          },
          system: SYSTEM_PROMPT,
          messages: [{
            role: "user",
            content: `De keuzes van deze bezoeker:\n${lines.join("\n")}\n\nWelke ene waarde past het best?`,
          }],
        }),
      });
      if (!response.ok) {
        // De foutmelding van de API (bv. "credit balance is too low") helpt bij diagnose; bevat geen sleutel.
        const detail = await response.json()
          .then((body: { error?: { message?: unknown } }) => (
            typeof body.error?.message === "string" ? `: ${body.error.message.slice(0, 160)}` : ""
          ))
          .catch(() => "");
        throw new Error(`Claude API gaf HTTP ${response.status}${detail}`);
      }
      const data = await response.json() as {
        stop_reason?: string;
        content?: { type: string; text?: string }[];
      };
      if (data.stop_reason !== "end_turn") {
        throw new Error(`Claude stopte met '${data.stop_reason ?? "onbekend"}'.`);
      }
      const text = data.content?.find((block) => block.type === "text")?.text;
      if (!text) throw new Error("Claude gaf geen tekstantwoord.");
      const word = (JSON.parse(text) as { woord?: unknown }).woord;
      if (typeof word !== "string") throw new Error("Claude gaf geen woord terug.");
      return normalizeSingleWord(word.replace(/[.!?,;:"'«»]/gu, ""));
    },
  };
}

/** Probeer eerst `primary`; lukt dat niet, dan `fallback`. Logt alleen de bron, nooit antwoorden of sleutels. */
export function withFallback(
  primary: SummaryAdapter,
  fallback: SummaryAdapter,
  log: (message: string) => void = console.warn,
): SummaryAdapter {
  return {
    async summarize(answers) {
      try {
        const word = await primary.summarize(answers);
        log("Woord bepaald door Claude.");
        return word;
      } catch (error) {
        log(`Claude niet beschikbaar (${error instanceof Error ? error.message : String(error)}); lokale waardetelling gebruikt.`);
        return fallback.summarize(answers);
      }
    },
  };
}

/** Kies de samenvatter voor productie: Claude + offline reserve als er een sleutel is, anders alleen de reserve. */
export function createDefaultSummaryAdapter(env: Record<string, string | undefined> = process.env): SummaryAdapter {
  const apiKey = env.ANTHROPIC_API_KEY?.trim();
  const tally = createValueTallySummaryAdapter();
  if (!apiKey) {
    console.warn("Geen ANTHROPIC_API_KEY: het woord wordt bepaald door de lokale waardetelling.");
    return tally;
  }
  return withFallback(createClaudeSummaryAdapter({ apiKey }), tally, console.info);
}
