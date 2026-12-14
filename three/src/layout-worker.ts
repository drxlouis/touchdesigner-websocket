/**
 * Computes the stained-glass layout and the usable glass of every word shard off the
 * main thread, so the projection keeps animating while the window re-balances.
 */
import {
  LETTER_CLEARANCE,
  createLayout,
  getCellColumns,
  updateLayout,
  type CellColumn,
  type HalfSize,
  type Layout,
} from "./layout";

export type LayoutRequest = {
  id: number;
  previous: Layout | null;
  words: string[];
  halfSize: HalfSize;
};

export type LayoutResponse =
  | { id: number; layout: Layout; columns: CellColumn[][] }
  | { id: number; error: string };

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<LayoutRequest>) => void) | null;
  postMessage: (message: LayoutResponse) => void;
};

scope.onmessage = (event) => {
  const { id, previous, words, halfSize } = event.data;
  try {
    const layout = previous
      ? updateLayout(previous, words, halfSize)
      : createLayout(words, halfSize);
    const columns = words.map((_, index) => {
      const angle = layout.sites[index]!.angle;
      const regular = getCellColumns(layout, index, angle, LETTER_CLEARANCE);
      // A very small shard may still fit its letters with a tighter margin.
      return regular.length >= 2 ? regular : getCellColumns(layout, index, angle, LETTER_CLEARANCE / 2);
    });
    scope.postMessage({ id, layout, columns });
  } catch (error) {
    scope.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
