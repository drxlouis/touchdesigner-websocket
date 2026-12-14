import { parse } from "opentype.js";
import { layoutText, DEFAULT_LAYOUT_OPTIONS } from "./src/glass/layout";
import { buildPartition, DEFAULT_PARTITION_OPTIONS } from "./src/glass/partition";
const shape = (process.argv[2] ?? "rect") as "rect"|"circle";
const font = parse(await Bun.file("node_modules/@fontsource/fredoka/files/fredoka-latin-700-normal.woff").arrayBuffer());
const words = ["PIXELS","INTERACT","TOEKOMST","SHADERS","KUNST","CODE","WEB3","VISION","CREATIE","LOGICA"];
const panel = shape === "rect" ? { kind: "rect" as const, halfWidth: 0.76, halfHeight: 0.445 } : { kind: "circle" as const, radius: 0.445 };
let t = performance.now();
const layout = layoutText(font, words, panel, DEFAULT_LAYOUT_OPTIONS);
console.log("layout ms", (performance.now()-t).toFixed(0), layout.rows.map(r => `${r.words.map(w=>words[w]).join(" ")} h=${(r.y1-r.y0).toFixed(3)} s=${r.stretch.toFixed(2)}`));
const part = buildPartition(panel, layout.letters, DEFAULT_PARTITION_OPTIONS);
console.log(part.stats);
const colors: Record<string,string> = { letter: "#f3ead2", background: "#2a55c0", border: "#d8962a", lead: "#c01a50" };
const b = shape==="rect" ? [0.8,0.48] : [0.48,0.48];
let svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-b[0]} ${-b[1]} ${2*b[0]} ${2*b[1]}" width="1600" height="${1600*b[1]/b[0]}"><rect x="-2" y="-2" width="4" height="4" fill="#111"/><g transform="scale(1,-1)">`;
for (const p of part.pieces) {
  const d = p.polygon.map(r => "M" + r.map(([x,y]) => `${x.toFixed(5)},${y.toFixed(5)}`).join("L") + "Z").join("");
  const fill = p.type === "background" ? `hsl(${(p.id*67)%360},55%,40%)` : colors[p.type];
  svg += `<path d="${d}" fill="${fill}" fill-rule="evenodd" stroke="${p.type==="lead"?"none":"#222"}" stroke-width="0.0075" stroke-linejoin="round"/>`;
}
for (const [x,y] of part.junctions) svg += `<circle cx="${x}" cy="${y}" r="0.004" fill="#999"/>`;
svg += `</g></svg>`;
await Bun.write(process.argv[3] ?? "/tmp/x.svg", svg);
