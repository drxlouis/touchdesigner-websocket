/**
 * Runs the CPU half of the pipeline off the main thread:
 * font → text layout (layout.ts) → glass pieces and lead network (partition.ts).
 */
import { parse, type Font } from "opentype.js";
import type { PanelShape } from "./geom";
import { layoutText, type LayoutOptions } from "./layout";
import { buildPartition, type Partition, type PartitionOptions } from "./partition";

export type GeometryRequest = {
  id: number;
  words: string[];
  panel: PanelShape;
  fontUrl: string;
  layout: LayoutOptions;
  partition: PartitionOptions;
};

export type GeometryResponse =
  | { id: number; partition: Partition; rows: { words: number[]; stretch: number }[] }
  | { id: number; error: string };

const fonts = new Map<string, Promise<Font>>();

function loadFont(url: string) {
  let font = fonts.get(url);
  if (!font) {
    font = fetch(url)
      .then((response) => {
        if (!response.ok) throw new Error(`Could not load the font ${url} (${response.status}).`);
        return response.arrayBuffer();
      })
      .then((buffer) => parse(buffer));
    font.catch(() => fonts.delete(url));
    fonts.set(url, font);
  }
  return font;
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<GeometryRequest>) => void) | null;
  postMessage: (message: GeometryResponse) => void;
};

scope.onmessage = async (event) => {
  const request = event.data;
  try {
    const font = await loadFont(request.fontUrl);
    const started = performance.now();
    const text = layoutText(font, request.words, request.panel, request.layout);
    const layoutTime = performance.now() - started;
    const partition = buildPartition(request.panel, text.letters, request.partition);
    partition.stats.layoutTime = layoutTime;
    scope.postMessage({
      id: request.id,
      partition,
      rows: text.rows.map((row) => ({ words: row.words, stretch: row.stretch })),
    });
  } catch (error) {
    scope.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) });
  }
};
