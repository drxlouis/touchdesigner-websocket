/**
 * Tweakpane controls for the whole pipeline. Changes are grouped by what they
 * invalidate: geometry (worker), lead field (GPU), palette, or view only.
 */
import { Pane } from "tweakpane";
import { DEFAULT_FONT, FONTS } from "./fonts";

export type ViewMode = "flat" | "types" | "pieces" | "distance";

export type GlassConfig = {
  font: string;
  shape: "rect" | "circle";
  warp: number;
  importance: string;
  emphasis: number;
  newestBoost: number;
  shuffle: boolean;
  seed: number;
  letterSpacing: number;
  wordSpacing: number;
  rowSpacing: number;
  preferredStretch: number;
  leadWidth: number;
  borderWidth: number;
  gapLeads: number;
  cellSize: number;
  lloydIterations: number;
  minAngle: number;
  shardsMin: number;
  shardsMax: number;
  thinLeads: number;
  outerCame: number;
  solder: number;
  resolution: number;
  letterStyle: "opal" | "jewel";
  paletteSeed: number;
  view: ViewMode;
};

export const DEFAULT_CONFIG: GlassConfig = {
  font: DEFAULT_FONT,
  shape: "rect",
  warp: 1,
  importance: "KUNST:1.5, CODE:1.3",
  emphasis: 0.6,
  newestBoost: 1.25,
  shuffle: true,
  seed: 7,
  letterSpacing: 0.09,
  wordSpacing: 0.3,
  rowSpacing: 0.1,
  preferredStretch: 1.2,
  leadWidth: 0.0075,
  borderWidth: 0.034,
  gapLeads: 1.5,
  cellSize: 0.075,
  lloydIterations: 4,
  minAngle: 32,
  shardsMin: 2,
  shardsMax: 4,
  thinLeads: 2.2,
  outerCame: 1.8,
  solder: 0.3,
  resolution: 2048,
  letterStyle: "opal",
  paletteSeed: 3,
  view: "flat",
};

const STORAGE_KEY = "stained-glass-config-v1";

export function loadConfig(): GlassConfig {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) return { ...DEFAULT_CONFIG, ...(JSON.parse(stored) as Partial<GlassConfig>) };
  } catch (error) {
    console.warn("Ignoring the saved glass settings.", error);
  }
  return { ...DEFAULT_CONFIG };
}

function saveConfig(config: GlassConfig) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
  } catch {
    // Settings are a convenience; private mode simply does not remember them.
  }
}

export type GuiHandlers = {
  /** Text layout or piece geometry changed: recompute in the worker. */
  geometry: () => void;
  /** Only the rasterised lead field changed. */
  field: () => void;
  palette: () => void;
  view: () => void;
  exportPieces: () => void;
};

export type GlassGui = {
  pane: Pane;
  toggle: () => void;
  setStats: (text: string) => void;
};

export function createGui(config: GlassConfig, handlers: GuiHandlers): GlassGui {
  const container = document.createElement("div");
  container.className = "glass-gui";
  document.body.appendChild(container);
  const pane = new Pane({ title: "Glas-in-lood (C)", container, expanded: true });
  const status = { stats: "…" };

  type Folder = ReturnType<Pane["addFolder"]>;
  const bind = <K extends keyof GlassConfig>(
    folder: Folder,
    key: K,
    kind: keyof GuiHandlers,
    params: Record<string, unknown> = {},
  ) => {
    folder.addBinding(config, key, params).on("change", () => {
      saveConfig(config);
      handlers[kind]();
    });
  };

  const view = pane.addFolder({ title: "View" });
  bind(view, "view", "view", {
    options: { "Flat colours": "flat", "Piece types": "types", "Every piece": "pieces", "Distance field": "distance" },
  });
  bind(view, "letterStyle", "palette", { label: "letters", options: { "Opal cream": "opal", "Jewel per word": "jewel" } });
  bind(view, "paletteSeed", "palette", { label: "colours", min: 0, max: 99, step: 1 });

  const text = pane.addFolder({ title: "Text layout" });
  bind(text, "font", "geometry", { options: Object.fromEntries(Object.keys(FONTS).map((name) => [name, name])) });
  bind(text, "shape", "geometry", { options: { Rectangle: "rect", Circle: "circle" } });
  bind(text, "warp", "geometry", { min: 0, max: 1, step: 0.05, label: "circle warp" });
  bind(text, "importance", "geometry", { label: "important" });
  bind(text, "emphasis", "geometry", { min: 0, max: 1.5, step: 0.05 });
  bind(text, "newestBoost", "geometry", { min: 1, max: 2, step: 0.05, label: "newest boost" });
  bind(text, "preferredStretch", "geometry", { min: 0.8, max: 2, step: 0.05, label: "h/v stretch" });
  bind(text, "letterSpacing", "geometry", { min: 0, max: 0.3, step: 0.01, label: "letter space" });
  bind(text, "wordSpacing", "geometry", { min: 0.1, max: 0.8, step: 0.01, label: "word space" });
  bind(text, "rowSpacing", "geometry", { min: 0, max: 0.3, step: 0.01, label: "row space" });
  bind(text, "shuffle", "geometry");
  bind(text, "seed", "geometry", { min: 0, max: 999, step: 1 });

  const lead = pane.addFolder({ title: "Lead network" });
  bind(lead, "leadWidth", "geometry", { min: 0.003, max: 0.016, step: 0.0005, label: "came width" });
  bind(lead, "gapLeads", "geometry", { min: 1, max: 4, step: 0.1, label: "min gap (×came)" });
  bind(lead, "borderWidth", "geometry", { min: 0, max: 0.08, step: 0.002, label: "border" });
  bind(lead, "cellSize", "geometry", { min: 0.03, max: 0.2, step: 0.005, label: "piece size" });
  bind(lead, "lloydIterations", "geometry", { min: 0, max: 10, step: 1, label: "Lloyd" });
  bind(lead, "minAngle", "geometry", { min: 10, max: 60, step: 1, label: "min angle°" });
  bind(lead, "thinLeads", "geometry", { min: 1, max: 5, step: 0.1, label: "fill gaps <" });
  bind(lead, "shardsMin", "geometry", { min: 1, max: 4, step: 1, label: "shards min" });
  bind(lead, "shardsMax", "geometry", { min: 1, max: 6, step: 1, label: "shards max" });
  bind(lead, "outerCame", "field", { min: 1, max: 4, step: 0.1, label: "outer came" });
  bind(lead, "solder", "field", { min: 0, max: 1, step: 0.05, label: "solder" });
  bind(lead, "resolution", "field", { options: { "1024": 1024, "2048": 2048, "3072": 3072, "4096": 4096 } });

  pane.addBinding(status, "stats", { readonly: true, multiline: true, rows: 5, label: "" });
  pane.addButton({ title: "Export pieces (JSON)" }).on("click", handlers.exportPieces);
  pane.addButton({ title: "Reset settings" }).on("click", () => {
    Object.assign(config, DEFAULT_CONFIG);
    saveConfig(config);
    pane.refresh();
    handlers.palette();
    handlers.geometry();
  });

  return {
    pane,
    toggle: () => {
      pane.hidden = !pane.hidden;
    },
    setStats: (value: string) => {
      status.stats = value;
      pane.refresh();
    },
  };
}
