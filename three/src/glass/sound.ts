/**
 * Kleine glasgeluiden, volledig gesynthetiseerd met WebAudio (geen
 * geluidsbestanden). Browsers laten geluid pas toe na een klik of toets; tot
 * dan toont de pagina een kleine knop "Geluid aan".
 */

// Pentatonische toonladder (A-groot) in een hoog, glazig register.
const SCALE = [1760, 1975.53, 2217.46, 2637.02, 2959.96, 3520];
const MASTER_VOLUME = 0.5;

let context: AudioContext | null = null;
let master: GainNode | null = null;
let muted = false;
const listeners = new Set<(state: SoundState) => void>();

export type SoundState = "on" | "locked" | "muted" | "unsupported";

function ensureContext() {
  if (context) return context;
  const AudioContextClass = window.AudioContext
    ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioContextClass) return null;
  context = new AudioContextClass();
  master = context.createGain();
  master.gain.value = MASTER_VOLUME;
  master.connect(context.destination);
  context.addEventListener("statechange", notify);
  return context;
}

export function getSoundState(): SoundState {
  const ctx = ensureContext();
  if (!ctx) return "unsupported";
  if (muted) return "muted";
  return ctx.state === "running" ? "on" : "locked";
}

function notify() {
  const state = getSoundState();
  for (const listener of listeners) listener(state);
}

export function onSoundState(listener: (state: SoundState) => void) {
  listeners.add(listener);
  listener(getSoundState());
  return () => listeners.delete(listener);
}

/** Moet vanuit een klik of toets worden aangeroepen (autoplay-beleid van browsers). */
export async function unlockSound() {
  const ctx = ensureContext();
  if (!ctx) return;
  if (ctx.state !== "running") await ctx.resume().catch(() => {});
  notify();
}

export function toggleMute() {
  muted = !muted;
  notify();
}

function canPlay() {
  return !muted && context?.state === "running" && master !== null;
}

/** Eén zacht "tik" van glas dat op zijn plek valt, `delay` seconden vanaf nu. */
export function playTink(delay: number, step: number, volume = 1) {
  if (!canPlay()) return;
  const ctx = context!;
  const start = ctx.currentTime + Math.max(0, delay);
  const base = SCALE[((step % SCALE.length) + SCALE.length) % SCALE.length]!;
  // Glas klinkt inharmonisch: grondtoon + boventonen op ~2.76× en ~5.4×.
  const partials: [number, number, number][] = [
    [1, 0.5, 0.55],
    [2.76, 0.22, 0.28],
    [5.4, 0.08, 0.14],
  ];
  for (const [ratio, gainValue, decay] of partials) {
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = base * ratio;
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(0.05 * gainValue * volume, start + 0.004);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + decay);
    oscillator.connect(gain).connect(master!);
    oscillator.start(start);
    oscillator.stop(start + decay + 0.05);
  }
}

/** Zachte, warme aanzwelling wanneer een nieuw woord aankomt. */
export function playArrival() {
  if (!canPlay()) return;
  const ctx = context!;
  const start = ctx.currentTime;
  for (const [frequency, level] of [[440, 0.03], [659.25, 0.02], [880, 0.012]] as const) {
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(level, start + 0.6);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 2.4);
    oscillator.connect(gain).connect(master!);
    oscillator.start(start);
    oscillator.stop(start + 2.5);
  }
}
