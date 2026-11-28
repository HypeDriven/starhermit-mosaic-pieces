// Sound, as the browser build's audio.js: the authored one-shots
// (sfx/<name>.opus, sfx/manifest.json) per logical event, and the quiet
// ambience of three slow detuned sines (110, 165.2 and 220.7 Hz) that starts
// with the first round and keeps going.
//
// The browser build's four buses become the runtime's (Options › Audio owns
// the volumes, the mute and the voice limit): effects → "effects", the menu
// click and back cues → "interface", the ambience plays on "music" (the
// runtime has no ambience bus); the old default bus levels (effects 85 %,
// ambience 40 %) are folded into each sound's gain. The drone is rendered
// once offline at start into a seamless ten-second loop (every partial
// completes whole cycles in it): a live synthesis graph makes clip loads fail on
// the engine's web runtime. The synthesized blips the browser
// build played while a sample decoded are not ported, so a sample still
// loading is silent. Every clip loads at once in onStart; the drone waits for
// the mixer (natively at once, in a browser after the first press). A hidden window holds the
// ambience (audio.js suspended its context on visibilitychange).
import { context, createClip, loadClip, OfflineAudioContext, play as playClip, type AudioClip, type Bus, type Sound } from "starhermit:audio";

const LEVEL = { effects: 0.85, ambience: 0.4 };
/** audio.js SFX: event → sample. */
const SFX: Record<string, string> = {
  select: "piece-select", pickup: "piece-pickup", place: "piece-place", snap: "piece-snap", rotate: "piece-rotate",
  invalid: "invalid-move", hint: "hint-reveal", undo: "undo-move", complete: "round-complete", fail: "round-fail",
  tick: "timer-tick", ui: "ui-click", back: "menu-back", roundstart: "round-start", achieve: "achievement-unlock",
};
const INTERFACE = new Set(["ui", "back"]);

const clips = new Map<string, AudioClip>();
let suspended = false;

/** Loads every clip at once (onStart); a cue whose clip is still loading is skipped. */
export function loadSfx(): void {
  for (const name of new Set(Object.values(SFX))) {
    loadClip(`sfx/${name}.opus`).then((c) => { clips.set(name, c); }, (e: unknown) => console.warn(`sfx ${name}: ${String(e)}`));
  }
}
/** A hidden window holds the ambience. */
export function setSuspended(on: boolean): void { suspended = on; }

/** audio.js playEvent(): an event's sample (once loaded). */
export function playEvent(name: string): void {
  const file = SFX[name];
  if (!file || suspended) return;
  const clip = clips.get(file);
  if (!clip) return;
  const bus: Bus = INTERFACE.has(name) ? "interface" : "effects";
  try { playClip(clip, { bus, gain: LEVEL.effects }); }
  catch { /* the mixer is full this frame: skip it */ }
}

// -- the ambience: three sines rendered into one ten-second loop --------------------------------------
const RATE = 22050;
const DRONE: [number, number][] = [[110, 0.05], [165.2, 0.035], [220.7, 0.02]];
let droneClip: AudioClip | null = null;
let ambienceOn = false;
let ambienceSound: Sound | null = null;
/** audio.js startAmbience: on the first round, then for good. */
export function startAmbience(): void { ambienceOn = true; }
async function renderDrone(): Promise<AudioClip> {
  const off = new OfflineAudioContext(1, 10 * RATE, RATE);
  for (const [f, level] of DRONE) {
    const osc = off.createOscillator();
    osc.frequency.value = f;
    const g = off.createGain();
    g.gain.value = level;
    osc.connect(g).connect(off.destination);
    osc.start();
  }
  const r = await off.startRendering();
  return createClip([r.getChannelData(0)], RATE);
}

/** Each frame, once the mixer runs and the drone is rendered: the ambience on or off. */
let __bedsStarted = false;
function startBeds(): void {
  if (__bedsStarted) return;
  __bedsStarted = true;
  void (async () => {
    renderDrone().then((c) => { droneClip = c; }, (e: unknown) => console.warn(`audio: ${String(e)}`));
  })();
}

export function update(): void {
  startBeds();
  if (context.state !== "running" || !droneClip) return;
  try {
    const on = ambienceOn && !suspended;
    if (on && !ambienceSound) ambienceSound = playClip(droneClip, { bus: "music", gain: LEVEL.ambience, loop: true });
    else if (!on && ambienceSound) { ambienceSound.stop(); ambienceSound = null; }
  } catch (e) { console.warn(`audio: ${String(e)}`); }
}
