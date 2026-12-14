import { SESSION_QUESTION_COUNT, type Question } from "../shared/protocol";

/**
 * Een vraag uit de pool. `leftValue`/`rightValue` zijn de waarden waar een
 * keuze op wijst; ze blijven op de MacBook (niet in protocolpayloads) en
 * voeden de AI-samenvatting en de offline reserve.
 */
export interface PoolQuestion extends Question {
  leftValue: string;
  rightValue: string;
}

export const MIN_POOL_SIZE = SESSION_QUESTION_COUNT;
export const MAX_POOL_SIZE = 60;

/**
 * Vragenpool afgeleid uit het concept "De Scherven van Morgen": de toekomst
 * van Gent, IMD en technologie, Campus Leeuwstraat (voormalig klooster van de
 * zusters franciscanessen) en ideeën als "meer groen", "zwevende fietsen" en
 * "stiltetuinen". Taal bewust eenvoudig voor 7 tot 70 jaar. Elke sessie
 * krijgt willekeurig SESSION_QUESTION_COUNT vragen uit deze pool.
 */
export const DEFAULT_QUESTION_POOL: PoolQuestion[] = [
  {
    id: "gent-morgen-01",
    text: "In het Gent van morgen wil ik vooral…",
    leftOption: "Meer groen",
    rightOption: "Meer leven op straat",
    leftValue: "Natuur",
    rightValue: "Gemeenschap",
  },
  {
    id: "techniek-doel-02",
    text: "Technologie moet ons vooral…",
    leftOption: "Het leven makkelijker maken",
    rightOption: "Laten verwonderen",
    leftValue: "Eenvoud",
    rightValue: "Verwondering",
  },
  {
    id: "klooster-03",
    text: "Dit gebouw was ooit een klooster. Wat doen we ermee?",
    leftOption: "Bewaren zoals het was",
    rightOption: "Laten meegroeien met zijn tijd",
    leftValue: "Herinnering",
    rightValue: "Vernieuwing",
  },
  {
    id: "buurt-04",
    text: "Een goede buurt is een buurt waar…",
    leftOption: "Iedereen elkaar kent",
    rightOption: "Iedereen zichzelf mag zijn",
    leftValue: "Verbondenheid",
    rightValue: "Vrijheid",
  },
  {
    id: "nodig-05",
    text: "Wat heeft de toekomst het meest nodig?",
    leftOption: "Meer rust",
    rightOption: "Meer durf",
    leftValue: "Rust",
    rightValue: "Moed",
  },
  {
    id: "leren-06",
    text: "Ik leer het liefst…",
    leftOption: "Samen met anderen",
    rightOption: "Op mijn eigen manier",
    leftValue: "Samenwerking",
    rightValue: "Zelfstandigheid",
  },
  {
    id: "vrije-avond-07",
    text: "Op een vrije avond ga ik liever…",
    leftOption: "Op ontdekking",
    rightOption: "Naar vertrouwde mensen",
    leftValue: "Avontuur",
    rightValue: "Geborgenheid",
  },
  {
    id: "robots-ai-08",
    text: "Robots en AI in ons dagelijks leven?",
    leftOption: "Graag, als ze ons helpen",
    rightOption: "Liever niet te veel",
    leftValue: "Vooruitgang",
    rightValue: "Menselijkheid",
  },
  {
    id: "stad-ruimte-09",
    text: "Een stad heeft vooral ruimte nodig om…",
    leftOption: "Te spelen",
    rightOption: "Tot rust te komen",
    leftValue: "Speelsheid",
    rightValue: "Rust",
  },
  {
    id: "gegevens-10",
    text: "Mijn gegevens online…",
    leftOption: "Deel ik als het iets oplevert",
    rightOption: "Houd ik liever voor mezelf",
    leftValue: "Openheid",
    rightValue: "Privacy",
  },
  {
    id: "kunst-ontwerp-11",
    text: "Kunst en ontwerp moeten vooral…",
    leftOption: "Mooi zijn",
    rightOption: "Iets in beweging zetten",
    leftValue: "Schoonheid",
    rightValue: "Betrokkenheid",
  },
  {
    id: "vervoer-2050-12",
    text: "In 2050 ga ik naar school of werk…",
    leftOption: "Met de fiets",
    rightOption: "Met iets dat nog niet bestaat",
    leftValue: "Duurzaamheid",
    rightValue: "Verbeelding",
  },
  {
    id: "iets-nieuws-13",
    text: "Als er iets nieuws uitkomt…",
    leftOption: "Probeer ik het meteen",
    rightOption: "Kijk ik eerst even de kat uit de boom",
    leftValue: "Nieuwsgierigheid",
    rightValue: "Voorzichtigheid",
  },
  {
    id: "goed-idee-14",
    text: "Een goed idee voor de stad komt van…",
    leftOption: "Iemand die durft",
    rightOption: "Een groep die samenwerkt",
    leftValue: "Moed",
    rightValue: "Samenwerking",
  },
  {
    id: "doorgeven-15",
    text: "Wat geven we door aan wie na ons komt?",
    leftOption: "Een gezonde planeet",
    rightOption: "Een eerlijke samenleving",
    leftValue: "Duurzaamheid",
    rightValue: "Gelijkheid",
  },
  {
    id: "gelukkig-16",
    text: "Ik word het gelukkigst van…",
    leftOption: "Iets maken",
    rightOption: "Iets beleven",
    leftValue: "Creativiteit",
    rightValue: "Verwondering",
  },
  {
    id: "gent-bekend-17",
    text: "Gent mag vooral bekend zijn om…",
    leftOption: "Zijn geschiedenis",
    rightOption: "Zijn nieuwe ideeën",
    leftValue: "Traditie",
    rightValue: "Vernieuwing",
  },
  {
    id: "schermen-18",
    text: "Schermen in de toekomst…",
    leftOption: "Overal om ons heen",
    rightOption: "Minder, en meer echt contact",
    leftValue: "Bereikbaarheid",
    rightValue: "Aandacht",
  },
  {
    id: "moeilijke-keuze-19",
    text: "Bij een moeilijke keuze luister ik naar…",
    leftOption: "Mijn hoofd",
    rightOption: "Mijn hart",
    leftValue: "Verstand",
    rightValue: "Gevoel",
  },
  {
    id: "stad-toekomst-20",
    text: "De stad van de toekomst voelt vooral…",
    leftOption: "Veilig",
    rightOption: "Verrassend",
    leftValue: "Veiligheid",
    rightValue: "Avontuur",
  },
];

/** Kies `count` verschillende vragen willekeurig uit de pool (Fisher-Yates). */
export function pickSessionQuestions(
  pool: readonly PoolQuestion[],
  count = SESSION_QUESTION_COUNT,
  random: () => number = cryptoRandom,
): PoolQuestion[] {
  if (pool.length < count) {
    throw new RangeError(`De vragenpool heeft minstens ${count} vragen nodig.`);
  }
  const copy = pool.map((question) => ({ ...question }));
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [copy[index], copy[swap]] = [copy[swap]!, copy[index]!];
  }
  return copy.slice(0, count);
}

/** Valideer en normaliseer een vragenpool (operator-API). */
export function normalizeQuestionPool(questions: readonly PoolQuestion[]): PoolQuestion[] {
  if (questions.length < MIN_POOL_SIZE || questions.length > MAX_POOL_SIZE) {
    throw new RangeError(
      `De vragenpool moet tussen ${MIN_POOL_SIZE} en ${MAX_POOL_SIZE} vragen bevatten.`,
    );
  }
  const ids = new Set<string>();
  return questions.map((question) => {
    const normalized = {
      id: question.id.trim(),
      text: question.text.trim(),
      leftOption: question.leftOption.trim(),
      rightOption: question.rightOption.trim(),
      leftValue: question.leftValue.trim(),
      rightValue: question.rightValue.trim(),
    };
    if (
      !normalized.id
      || normalized.id.length > 80
      || ids.has(normalized.id)
      || !normalized.text
      || normalized.text.length > 500
      || !normalized.leftOption
      || normalized.leftOption.length > 200
      || !normalized.rightOption
      || normalized.rightOption.length > 200
      || !isValueWord(normalized.leftValue)
      || !isValueWord(normalized.rightValue)
    ) {
      throw new RangeError(
        "Elke vraag heeft een unieke id, een stelling, twee opties en per optie één waardewoord nodig.",
      );
    }
    ids.add(normalized.id);
    return normalized;
  });
}

function isValueWord(value: string) {
  return value.length > 0 && Array.from(value).length <= 20 && !/\s/u.test(value);
}

function cryptoRandom() {
  const buffer = new Uint32Array(1);
  crypto.getRandomValues(buffer);
  return buffer[0]! / 2 ** 32;
}
