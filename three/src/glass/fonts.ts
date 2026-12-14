/**
 * Bold, rounded display fonts with chunky counters (thin strokes cannot be cut in
 * glass). WOFF files are bundled from @fontsource; any TTF/OTF/WOFF URL also works.
 */
import fredoka from "@fontsource/fredoka/files/fredoka-latin-700-normal.woff?url";
import baloo from "@fontsource/baloo-2/files/baloo-2-latin-800-normal.woff?url";
import nunito from "@fontsource/nunito/files/nunito-latin-900-normal.woff?url";
import titan from "@fontsource/titan-one/files/titan-one-latin-400-normal.woff?url";
import lilita from "@fontsource/lilita-one/files/lilita-one-latin-400-normal.woff?url";

export const FONTS: Record<string, string> = {
  "Fredoka Bold": fredoka,
  "Baloo 2 ExtraBold": baloo,
  "Nunito Black": nunito,
  "Titan One": titan,
  "Lilita One": lilita,
};

export const DEFAULT_FONT = "Fredoka Bold";

/** Resolves a registry name or a custom URL to an absolute URL (usable in a worker). */
export function resolveFontUrl(nameOrUrl: string) {
  const url = FONTS[nameOrUrl] ?? nameOrUrl;
  return new URL(url, window.location.href).href;
}
